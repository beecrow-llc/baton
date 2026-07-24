import { describe, expect, test } from "bun:test";

import { generatePlist } from "./launchd";

describe("generatePlist", () => {
  test("embeds bun, cli path, and log locations", () => {
    const plist = generatePlist({
      bunPath: "/opt/bun/bin/bun",
      cliPath: "/repo/baton/bridge/src/cli.ts",
      logPath: "/Users/me/.baton/bridge.log",
    });

    expect(plist).toContain("<string>llc.beecrow.baton.bridge</string>");
    expect(plist).toContain("<string>/opt/bun/bin/bun</string>");
    expect(plist).toContain("<string>/repo/baton/bridge/src/cli.ts</string>");
    expect(plist).toContain("<string>run</string>");
    expect(plist).toContain("<string>/Users/me/.baton/bridge.log</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("<key>RunAtLoad</key>");
  });
});
