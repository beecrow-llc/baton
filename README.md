# Baton

Mobile client for [Conductor](https://conductor.build): monitor your parallel Claude Code agents
from your phone, read their chats, reply to them, and get push notifications when an agent
finishes or needs input.

**New here? Follow [SETUP.md](SETUP.md)** — a step-by-step guide from zero to a working phone.

```
┌──────────────┐   SQLite (read)    ┌──────────────┐   HTTPS    ┌──────────────┐
│  Conductor   │◄———— replies ————— │ baton bridge │ ————————►  │  CF Worker   │
│  (Mac app)   │   conductor.db     │ (Bun daemon) │  ◄———————  │  Hono + D1   │
└──────────────┘                    └──────────────┘  commands  └──────┬───────┘
                                                                       │ REST + APNs
                                                                ┌──────▼───────┐
                                                                │  Baton iOS   │
                                                                │  (SwiftUI)   │
                                                                └──────────────┘
```

## Components

- **`bridge/`** — Bun daemon on the Mac. Polls `conductor.db` (read-only, `PRAGMA data_version`
  gate), distills Claude Code stream-json envelopes into chat text, and syncs state to the
  worker. Replies are executed by inserting a user row into `session_messages` and spawning
  `claude --resume <session-id>` in the workspace worktree, mirroring output back into the DB —
  the same proven approach as [conductor_mobile](https://github.com/xudong963/conductor_mobile).
- **`server/`** — Cloudflare Worker (Hono + D1). Relay between bridge and phone: state mirror,
  chat history, command queue for replies, APNs pushes (`llc.beecrow.baton` topic).
- **`ios/`** — SwiftUI app (iOS 17+, XcodeGen). Session list with live status badges, chat with
  reply box, pairing via base64 code, push notifications.

## Setup

### Worker (once)

```sh
cd server
bun install
bunx wrangler d1 create baton-db          # put the id into wrangler.toml
bun run db:migrate:remote
bun run deploy
openssl rand -hex 32 | bunx wrangler secret put BRIDGE_SECRET
openssl rand -hex 32 | bunx wrangler secret put APP_SECRET
cat ~/.appstoreconnect/AuthKey_<KEY_ID>.p8 | bunx wrangler secret put APNS_PRIVATE_KEY
echo "<KEY_ID>" | bunx wrangler secret put APNS_KEY_ID
echo "<TEAM_ID>" | bunx wrangler secret put APNS_TEAM_ID
```

### Bridge (on the Mac running Conductor)

Create `~/.baton/config.json`:

```json
{
  "workerUrl": "https://baton.<account>.workers.dev",
  "bridgeSecret": "<BRIDGE_SECRET>",
  "appSecret": "<APP_SECRET>"
}
```

```sh
cd bridge
bun install
bun run src/cli.ts run --dry        # sanity check: prints live Conductor events
bun run src/cli.ts install-daemon   # installs + starts the launchd agent
bun run src/cli.ts status
```

The launchd plist embeds the absolute path of `src/cli.ts` — re-run `install-daemon` after
moving the repo.

### iOS app

```sh
cd ios
xcodegen generate
open Baton.xcodeproj   # build to your device (automatic signing, team WV23295585)
```

On the Mac: `bun run src/cli.ts pair` → paste the code into the app.

## Development

| component | test | typecheck | lint |
|-----------|------|-----------|------|
| bridge | `bun test` | `bun run typecheck` | `bun run lint` |
| server | `bun run test` | `bun run typecheck` | `bun run lint` |
| ios (BatonKit) | `swift test` | — | — |

## Caveats

- **Conductor schema drift** — the bridge probes every column it touches at startup
  (`PRAGMA table_info`) and fails loudly if Conductor's schema changed. Monitoring is
  read-only and survives write-path breakage.
- **Replies run outside Conductor's process manager** — the bridge spawns its own `claude`
  process and mirrors output into the DB in Conductor's native row shape. Replies to a busy
  session are queued on the bridge (up to 30 minutes) and run once the agent goes idle.
- **Conductor shows phone messages after a session reopen** — the Tauri webview caches an
  open chat in memory; switch to another session and back to refetch the history.
- **Messages retention** — the worker prunes chat history older than 30 days (daily cron).
