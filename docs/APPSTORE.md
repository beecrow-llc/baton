# Baton — App Store submission package

Everything needed to submit Baton to TestFlight → public App Store. The app is a
generic client to a user-provided server (pair with a URL + secret), so it is
fully reviewable if we give Apple a **demo backend + pairing code** in the
reviewer notes (the same technique Home Assistant / Tailscale use).

## 0. One manual step first (API can't do it)

Creating the App Store Connect *app record* is not available via the API
(`POST /v1/apps` → 403). Do this once in the ASC web UI:

- **Apps → +**: Platform iOS, Bundle ID `llc.beecrow.baton` (already registered),
  SKU `baton`, Primary language English (U.S.).
- **Name**: `Baton` if free; App Store names are unique, so fallbacks in order:
  `Baton — Agent Console`, `Baton Agents`, `Baton for Coding Agents`.
  (Avoid "Conductor" in the name — trademark / 5.2.1 risk.)

After the record exists, the rest (metadata, build, screenshots) can be filled
via API or the web UI.

## 1. Listing metadata (copy-paste)

**Subtitle** (30 chars): `Your coding agents, on the go`

**Promotional text** (170 chars):
> Watch your AI coding agents, read their chats, and reply from your phone. Get a
> push the moment one finishes or needs you. Open and self-hosted.

**Description**:
> Baton puts your AI coding agents in your pocket.
>
> If you run coding agents on your Mac, Baton lets you keep an eye on them from
> anywhere: see which sessions are working, which are waiting for you, read each
> agent's chat, and reply — all from your phone. When an agent finishes a turn or
> needs your input, Baton sends a push so you never have to babysit a terminal.
>
> Baton is open and self-hosted. You run a small relay (a free Cloudflare Worker)
> and a bridge on your Mac; the app pairs to it with a one-time code. Your data
> never touches anyone else's servers.
>
> FEATURES
> • Live status for every session — working, waiting, idle, or errored
> • Read any agent's chat and reply to it
> • Push notifications when an agent finishes or needs input
> • Sessions grouped by project, with pinned and hidden support
> • Markdown-rendered replies
> • Paired with a secret only your devices hold
>
> Baton works with Conductor (conductor.build). It is an independent project and
> is not affiliated with Conductor.

**Keywords** (100 chars):
`coding agent,dev tools,ai agent,session monitor,push,remote,claude,terminal,devops,self hosted`

**Support URL**: `https://baton.beecrow.llc`
**Marketing URL**: `https://baton.beecrow.llc`
**Privacy Policy URL**: `https://baton.beecrow.llc/privacy` (required by 5.1.1;
page lives at `landing/privacy.html`, also linked in-app under Settings → About)
**Category**: Primary Developer Tools · Secondary Utilities
**Price**: Free
**Age rating**: 4+

## 2. App privacy (nutrition labels)

- **Data used to track you**: none.
- **Data linked to you**: none.
- **Data not linked to you**: only the APNs device token, stored on your own
  relay to deliver push notifications. No analytics, no third-party SDKs, no
  personal data. Chat content lives only on your own relay and device.

In ASC "App Privacy", declare: *Data Not Collected* for everything except an
optional note that the push token is stored on the user's self-hosted server.

## 3. Reviewer notes (paste into App Review Information → Notes)

> Baton is a companion for a self-hosted server. It has no built-in accounts;
> you pair the app to your own relay with a code.
>
> To review the full app, use our demo relay:
>
> 1. Launch Baton → the Pairing screen appears.
> 2. Paste this pairing code:
>    `<PASTE demo pairing code — see section 4>`
> 3. Tap Pair, then Allow notifications.
> 4. You'll see a list of demo coding sessions with live statuses. Tap any
>    session to read its chat; type in the box to send a reply (the demo relay
>    accepts and echoes replies). Pull to refresh.
>
> The demo relay is seeded with sample data so no Mac setup is needed to review
> the app.

## 4. Demo backend (to build before submitting)

Deploy a second, review-only worker seeded with fake data:

- New worker `baton-demo` (same codebase as `server/`), a fixed `APP_SECRET`,
  seeded `workspaces` / `sessions` / `messages` with harmless sample content
  (e.g. "demo-repo / Fix login bug", a short chat).
- Its `/api/app/*` endpoints already serve exactly what the app needs.
- Make the demo `reply` endpoint insert an assistant echo so reviewers see a
  round-trip without a real bridge.
- Generate the pairing code: `base64({"url":"https://baton-demo.<acct>.workers.dev","secret":"<APP_SECRET>"})`
  and paste it into section 3.

## 5. Screenshots (required)

Capture on the 6.9" (iPhone 16 Pro Max / iPhone Air) and 6.5" simulators, paired
to the demo relay:

1. Session list with status badges (Pinned + a repo group)
2. A chat with a markdown reply
3. The reply box mid-send ("Sent — waiting for the agent…")
4. A push notification on the lock screen (mock or real)
5. Settings / pairing screen

`xcrun simctl io booted screenshot` after driving the app, or capture on device.

## 6. Build upload

```sh
cd ios
xcodegen generate
xcodebuild -project Baton.xcodeproj -scheme Baton \
  -configuration Release -archivePath build/Baton.xcarchive \
  -allowProvisioningUpdates archive
xcodebuild -exportArchive -archivePath build/Baton.xcarchive \
  -exportPath build/ipa -exportOptionsPlist ExportOptions.plist   # method: app-store-connect
xcrun altool --upload-app -f build/ipa/Baton.ipa -t ios \
  --apiKey <your-asc-api-key-id> --apiIssuer <your-asc-issuer-id>
```

Then: TestFlight → add yourself as an internal tester (no review needed) to
install cleanly. When ready, submit that build for App Store review with the
notes above.

## Rejection risk & mitigations

- **4.2 minimum functionality** — mitigated: the app is a full client (list,
  chat, reply, push), reviewable via the demo relay.
- **2.1 completeness** — mitigated by the demo pairing code + seeded data.
- **5.2.1 trademark** — keep "Conductor" out of the name; mention it only
  factually ("works with Conductor") in the description.
- **3.1.1 IAP** — none; the app is free and has no purchases.
