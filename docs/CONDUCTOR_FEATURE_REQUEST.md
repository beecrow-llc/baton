# Feature request: a supported way to refresh a session's cached messages

Hi Conductor team — first, thank you for Conductor. Running many parallel agents
in isolated worktrees has genuinely changed how we work.

We built a small companion tool ("Baton") that mirrors Conductor's local SQLite
database (`~/Library/Application Support/com.conductor.app/conductor.db`) to a
phone, so we can monitor agents and reply to them remotely. Replies are written
back into `session_messages` in Conductor's native row shape (matching
`turn_id`, `queue_order`, `sender_id`, `model`), and Conductor picks them up.

This works — with one gap we can't close from the outside, and we'd love your
guidance or a small hook.

## The gap

Conductor's frontend appears to cache a session's message list in an
app-global store, populated the first time a session is opened, and invalidated
only by Conductor's own runtime events. External writes to `conductor.db` (or
even manual DB edits) don't show up in an already-open session.

We exhaustively tested every external trigger we could think of, and none cause
a refetch of an open session:

- Reopening/switching between session tabs
- Switching workspaces
- Window focus changes (hide via Cmd+H, then reactivate)
- `conductor://` deep links (`conductor://session/<id>`, `conductor://workspace/<id>`)
- Closing a session tab and reopening it (remount)
- The macOS menu (no reload item)

The **only** thing that forces a full refetch is a complete WebView reload via
the Web Inspector (`Cmd+Opt+I`, then `Cmd+R`). That reload is non-destructive to
running agents (they're separate processes and keep writing to the DB), which is
great — but it resets all tab state, and the inspector can't be closed
programmatically (no shortcut toggles it closed; `Cmd+W` closes the whole
window). So it isn't something we can automate cleanly.

We also tried to reach the WebView's inspector programmatically — the same reload
the Develop menu triggers, but scripted. We wrote a small client for the
`com.apple.webinspector` XPC service and sent the documented `WIR*` messages
(`WIRApplicationGetListingMessage` → `WIRSocketSetupMessage` →
`WIRSocketDataMessage` carrying `Runtime.evaluate: location.reload()`). The
connection is accepted but returns no listing: `webinspectord` gates every peer
on the private entitlement `com.apple.private.webinspector.webinspectord`
(see `RemoteInspectorXPCConnection.mm` in WebKit), which only Apple-signed
binaries carry. So there is **no** external, App-Store-safe way to drive the
refresh from outside the app — which is exactly why we're asking for a supported
hook rather than shipping a workaround.

## What would help (any one of these)

A supported way to tell Conductor "re-read messages for session X from the DB":

1. **Deep link with a refresh action** — e.g. `conductor://session/<id>?refresh=1`
   that navigates to a session and refetches it. This alone would solve it for us.
2. **A local control endpoint** on the existing sidecar HTTP server —
   e.g. `POST /sessions/:id/refresh` (or `/refresh` for the whole app).
3. **A CLI subcommand** — e.g. `conductor refresh --session <id>`.
4. **A DB change hook** — watch `conductor.db` (or its WAL) and invalidate the
   affected session's cache when rows change out-of-band.
5. **Enable `refetchOnWindowFocus`** (if you use React Query) so a real focus
   transition refetches the visible session.
6. **A Tauri event** the frontend listens for (e.g. `session:invalidate`) that a
   local helper could emit.

Any of these would unlock a whole category of companion tools — mobile clients,
automations, external editors — that write to `conductor.db` and want the UI to
stay in sync, without restarting the app or interrupting running agents.

## Why we think this is low-risk for you

- It's read-side only: "refetch from the DB you already own."
- It doesn't require exposing a write API — external tools already can (and do)
  write to the SQLite file; they just can't ask the UI to notice.
- The WebView reload already does exactly this globally and safely; a scoped,
  supported version is the whole request.

We're happy to test any prototype build, and to share how Baton writes replies
back so you can validate the row shape. Thanks for considering it!

— The Baton team
