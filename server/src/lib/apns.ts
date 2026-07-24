import { SignJWT, importPKCS8 } from "jose";

import type { Bindings } from "../types.ts";

export const APNS_TOPIC = "llc.beecrow.baton";

let cachedKey: CryptoKey | null = null;
let cachedToken: { jwt: string; createdAt: number } | null = null;

const TOKEN_TTL = 50 * 60 * 1000;

const getSigningKey = async (pem: string): Promise<CryptoKey> => {
  if (cachedKey) return cachedKey;
  const normalized = pem.replace(/\\n/g, "\n");
  cachedKey = await importPKCS8(normalized, "ES256");
  return cachedKey;
};

const getApnsToken = async (env: Bindings): Promise<string> => {
  const now = Date.now();
  if (cachedToken && now - cachedToken.createdAt < TOKEN_TTL) {
    return cachedToken.jwt;
  }

  const key = await getSigningKey(env.APNS_PRIVATE_KEY);
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: env.APNS_KEY_ID })
    .setIssuer(env.APNS_TEAM_ID)
    .setIssuedAt()
    .sign(key);

  cachedToken = { jwt, createdAt: now };
  return jwt;
};

type ApnsResult = {
  success: boolean;
  apnsId?: string | undefined;
  reason?: string | undefined;
  statusCode: number;
};

export const sendPush = async ({
  env,
  deviceToken,
  payload,
}: {
  env: Bindings;
  deviceToken: string;
  payload: Record<string, unknown>;
}): Promise<ApnsResult> => {
  const jwt = await getApnsToken(env);

  // Production tokens come from App Store / TestFlight builds; sandbox
  // tokens come from development (Xcode/sideloaded) builds. We can't tell
  // them apart, so try production first and fall back to sandbox.
  const hosts = ["api.push.apple.com", "api.sandbox.push.apple.com"];
  let last: ApnsResult = { success: false, statusCode: 0 };

  for (const host of hosts) {
    const response = await fetch(`https://${host}/3/device/${deviceToken}`, {
      method: "POST",
      headers: {
        authorization: `bearer ${jwt}`,
        "apns-topic": APNS_TOPIC,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": "0",
      },
      body: JSON.stringify(payload),
    });

    if (response.status === 200) {
      return {
        success: true,
        apnsId: response.headers.get("apns-id") ?? undefined,
        statusCode: 200,
      };
    }

    const body = (await response.json()) as { reason?: string };
    last = { success: false, reason: body.reason, statusCode: response.status };

    // Only the wrong-environment errors are worth retrying on the other host.
    if (body.reason !== "BadDeviceToken" && body.reason !== "DeviceTokenNotForTopic") {
      break;
    }
  }

  return last;
};

const INVALID_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "Unregistered",
  "ExpiredToken",
  "DeviceTokenNotForTopic",
]);

export const isTokenInvalid = (reason: string | undefined): boolean =>
  reason !== undefined && INVALID_TOKEN_REASONS.has(reason);
