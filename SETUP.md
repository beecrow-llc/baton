# Baton — Setup Guide (step by step)

This guide assumes nothing: follow it top to bottom and you will go from zero to
getting push notifications from your Conductor agents on your iPhone.

## What you are building

Three pieces, in the order data flows:

1. **Worker** — a tiny server on Cloudflare (free tier is enough). The phone talks to it;
   the Mac talks to it. It stores a mirror of your Conductor state and sends push
   notifications.
2. **Bridge** — a small daemon on the Mac where Conductor runs. It watches Conductor's
   local database and syncs changes to the worker. It also executes replies you send
   from the phone.
3. **iOS app** — SwiftUI app on your iPhone. Shows workspaces/sessions, lets you read
   chats, reply, and receives pushes.

You need all three. Set them up in this order.

## Prerequisites

| what | why | check |
|------|-----|-------|
| [Conductor](https://conductor.build) installed and used at least once | it's what Baton monitors | `ls ~/Library/Application\ Support/com.conductor.app/conductor.db` |
| [bun](https://bun.sh) | runs the bridge, deploys the worker | `bun --version` |
| [Claude Code CLI](https://claude.com/claude-code) in PATH | executes replies | `which claude` |
| Xcode + [xcodegen](https://github.com/yonaskolb/XcodeGen) | builds the iOS app | `xcodegen --version` |
| A Cloudflare account | hosts the worker | `bunx wrangler whoami` |
| Apple Developer account | signing + push notifications | — |

## Step 1 — Deploy the worker

```sh
cd baton/server
bun install
```

Create the D1 database (Cloudflare's SQLite):

```sh
bunx wrangler d1 create baton-db
```

Copy the printed `database_id` into `wrangler.toml` (replace the existing `database_id`
value). Also replace `account_id` with your own if you are not on the BeeCrow account
(`bunx wrangler whoami` shows your account id).

Create the tables and deploy:

```sh
bun run db:migrate:remote
bun run deploy
```

The deploy prints your worker URL, e.g. `https://baton.<your-account>.workers.dev`.
Write it down — you will need it twice below.

Now set the two auth secrets (they are just long random strings):

```sh
openssl rand -hex 32 | bunx wrangler secret put BRIDGE_SECRET
openssl rand -hex 32 | bunx wrangler secret put APP_SECRET
```

**Save both values** — the bridge config needs them in the next step. If you lost them,
just generate new ones and put them again.

### Push notification secrets (APNs)

You need an APNs key from Apple (a `.p8` file). If you don't have one:
[developer.apple.com → Keys](https://developer.apple.com/account/resources/authkeys/list)
→ "+" → check **Apple Push Notifications service** → download the `.p8` file once and
note the **Key ID**. Your **Team ID** is in the top right of the developer portal.

```sh
cat /path/to/AuthKey_<KEY_ID>.p8 | bunx wrangler secret put APNS_PRIVATE_KEY
echo "<KEY_ID>"  | bunx wrangler secret put APNS_KEY_ID
echo "<TEAM_ID>" | bunx wrangler secret put APNS_TEAM_ID
```

Sanity check — this must print `{"ok":true}`:

```sh
curl https://baton.<your-account>.workers.dev/health
```

## Step 2 — Start the bridge on the Mac

Create the config file:

```sh
mkdir -p ~/.baton
cat > ~/.baton/config.json <<'EOF'
{
  "workerUrl": "https://baton.<your-account>.workers.dev",
  "bridgeSecret": "<the BRIDGE_SECRET value>",
  "appSecret": "<the APP_SECRET value>"
}
EOF
chmod 600 ~/.baton/config.json
```

Dry run first — you should see your real workspaces and sessions print out:

```sh
cd baton/bridge
bun install
bun run src/cli.ts run --dry
```

Ctrl+C, then install it as a daemon so it survives reboots:

```sh
bun run src/cli.ts install-daemon
bun run src/cli.ts status        # → "daemon: running (pid …)"
tail -f ~/.baton/bridge.log      # watch it sync
```

> **Important:** the daemon remembers the absolute path of this folder. If you move or
> re-clone the repo, run `install-daemon` again from the new location.

## Step 3 — Install the iOS app

The bundle id in `ios/project.yml` is `llc.beecrow.baton` with team `WV23295585` —
change both to your own if you are not BeeCrow (any unique bundle id works, but it must
have the Push Notifications capability registered on the portal; Xcode's automatic
signing does this for you on first build).

```sh
cd baton/ios
xcodegen generate
open Baton.xcodeproj
```

In Xcode: plug in the iPhone, select it as the run destination, press **Run** (⌘R).
First time on a device you may need to trust the developer certificate on the phone:
Settings → General → VPN & Device Management → your certificate → Trust.

Or without opening Xcode:

```sh
xcodebuild -project Baton.xcodeproj -scheme Baton \
  -destination 'platform=iOS,id=<device-udid>' \
  -allowProvisioningUpdates build
xcrun devicectl device install app --device <device-udid> \
  ~/Library/Developer/Xcode/DerivedData/Baton-*/Build/Products/Debug-iphoneos/Baton.app
```

(`xcrun xctrace list devices` shows the udid.)

## Step 4 — Pair the phone

On the Mac:

```sh
cd baton/bridge
bun run src/cli.ts pair
```

This prints a long base64 code (it contains the worker URL + app secret). Copy it —
if your Mac and iPhone share an Apple ID, Universal Clipboard lets you just paste it
on the phone.

On the iPhone: open Baton → long-press the **Pairing code** field → Paste → **Pair** →
**Allow** notifications.

That's it. The workspace list fills with your live Conductor sessions.

## Step 5 — Verify the whole loop

1. **Statuses:** start any agent in Conductor — within seconds its badge in the app
   turns `working`, and back to `idle` when it finishes.
2. **Push:** lock the phone, let an agent finish a turn — a push arrives
   ("<workspace> / <session> — finished").
3. **Reply:** open a chat, type something, send. If the agent is idle it runs right
   away; if it is busy, the bridge queues your message (up to 30 minutes) and runs it
   as soon as the agent is free — the app shows "Queued — will run when the agent is
   free". The answer appears in the app chat.

> **Good to know:** on the Mac, Conductor caches an open chat in memory. Your phone
> messages show up in Conductor's window after you switch to another session and back
> (or reopen the workspace). They are in the history immediately — the UI just refetches
> it on reopen.

## Troubleshooting

| symptom | fix |
|---------|-----|
| App shows "Error 401" | app secret doesn't match the worker — re-pair with a fresh `pair` code, or re-put `APP_SECRET` |
| Empty workspace list | bridge not running (`bun run src/cli.ts status`), or wrong `workerUrl`/`bridgeSecret` in `~/.baton/config.json` — check `~/.baton/bridge.log` |
| Bridge exits with "schema mismatch" | Conductor updated its database schema — update Baton's bridge (see `conductor-db.ts` REQUIRED_COLUMNS) |
| No pushes | notifications not allowed (Settings → Baton), or APNs secrets missing on the worker (`wrangler tail` shows the send attempts) |
| Reply failed: `timeout` | the agent stayed busy for 30+ minutes, the queued reply expired — send it again |
| Reply failed: `no_claude_session` | that session was never run by Claude (e.g. Codex) — Baton replies only work for Claude sessions |
| Reply failed: `spawn_failed` | `claude` not in the daemon's PATH — reinstall daemon (`install-daemon` embeds PATH) or check `~/.baton/bridge.log` |
| Everything broke after moving the repo | re-run `bun run src/cli.ts install-daemon` from the new path |

## Uninstall

```sh
launchctl bootout gui/$(id -u)/llc.beecrow.baton.bridge
rm ~/Library/LaunchAgents/llc.beecrow.baton.bridge.plist
trash ~/.baton
```

Delete the app from the phone; `bunx wrangler delete baton` removes the worker.
