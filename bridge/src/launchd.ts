import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DAEMON_LABEL = "llc.beecrow.baton.bridge";

export const PLIST_PATH = join(homedir(), "Library/LaunchAgents", `${DAEMON_LABEL}.plist`);

export const LOG_PATH = join(homedir(), ".baton/bridge.log");

export const generatePlist = ({
  bunPath,
  cliPath,
  logPath,
}: {
  bunPath: string;
  cliPath: string;
  logPath: string;
}): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${DAEMON_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${bunPath}</string>
    <string>run</string>
    <string>${cliPath}</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${dirname(bunPath)}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${logPath}</string>
  <key>StandardErrorPath</key>
  <string>${logPath}</string>
</dict>
</plist>
`;

export const installDaemon = async ({
  bunPath,
  cliPath,
}: {
  bunPath: string;
  cliPath: string;
}): Promise<void> => {
  mkdirSync(dirname(LOG_PATH), { recursive: true });
  mkdirSync(dirname(PLIST_PATH), { recursive: true });
  writeFileSync(PLIST_PATH, generatePlist({ bunPath, cliPath, logPath: LOG_PATH }));

  const uid = process.getuid?.() ?? 501;
  // Re-bootstrapping an already-loaded agent fails; boot it out first and
  // ignore the error when it was not loaded yet.
  await Bun.$`launchctl bootout gui/${uid}/${DAEMON_LABEL}`.quiet().nothrow();
  await Bun.$`launchctl bootstrap gui/${uid} ${PLIST_PATH}`.quiet();
};
