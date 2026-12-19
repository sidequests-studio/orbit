# Orbit

Orbit is a self-hosted desktop communications app. It stores accounts, conversations, messages, settings, and uploads in a SQLite database and folder on the chosen host. The Windows desktop app includes its own local server. A separate Node server can also serve friends on other networks when deployed online behind trusted HTTPS.

The current version is in `package.json`. Since 0.70 the browser version fits a phone (one column, Back, long press for menus) and can be added to its home screen; since 0.70.2 there is an Android app too, built by `scripts/build-android.cjs`. Direct and group chats are **end-to-end encrypted** since 0.68 (messages), 0.68.1 (files, pictures and voice messages) and 0.68.3 (calls), and every server channel and voice channel since 0.68.4; since 0.68.5 the keys and the offline copy of messages are sealed on the device too. The desktop app installs **signed automatic updates** since 0.60. The installer is not code-signed, and there has been no outside security review.

See the [master-spec evidence index](docs/master-spec-checklist.md), [shared UI components](docs/ui-components.md), and [implementation status and remaining work](ROADMAP.md) for the full scope gap and [architecture](docs/architecture.md) for the current persistence boundaries.

For a real LAN or private-VPN trial with two Windows computers, use the [two-PC validation guide](docs/two-pc-validation.md).
For a free online friends pilot using an Oracle VM, DuckDNS address, Caddy HTTPS, and LiveKit Cloud, use the [cloud deployment guide](docs/cloud-deployment.md).

## Start on Windows

1. Run `release/Orbit Setup <version>.exe`. The installer is **unsigned**, so Windows may display a reputation warning. Check the file yourself before proceeding.
2. Open **Orbit** from the Start menu and choose **Use this computer** for a private server on this PC. For friends on different networks, first complete the [cloud deployment guide](docs/cloud-deployment.md), then choose **Another Orbit server** on every PC and enter that server's exact `https://` address. Only connect to a server you trust with a valid HTTPS certificate.
3. Choose **Create an account**, then create a server or start a direct message. The account belongs to the server you chose.

If upgrading an existing Orbit host, make a backup first. Version 0.5 adds a message-search index and rebuilds it from stored messages on first start; that migration needs free disk space and may delay startup for large histories.

**Before the first 0.9 startup on an existing host, stop Orbit and back up its database and uploads together.** The 0.9 database migration cleans attachment links left on previously deleted messages. Files with no remaining message, saved-media, or profile use can then be deleted from the host. See [Local backups](#local-backups) for the backup command and restore procedure.

Orbit remembers your choice. To switch servers later, use **Change server…** on the sign-in screen or in the tray icon's menu, or press **Ctrl+Shift+L** in Orbit's window. **Find nearby servers** scans `_nexus._tcp` announcements for 10 seconds; these listings are unverified, so review the filled address and click **Connect to server** separately. Remote mode does not start the local backend or media server. Each remote HTTPS origin has a separate persistent desktop browser profile; the selected server stores the account, messages, and uploads. The computer you use may also keep visited messages and downloaded files in its offline cache. Remote microphone and camera requests show a native approval prompt for each request; approve only when you are starting or joining a call.

The desktop app stores its host data under Electron's Windows user-data folder, usually `%APPDATA%\nexus-local\data`. Set `NEXUS_DATA_DIR` before launching if you want a different folder. The data folder contains `nexus.db`, `uploads/`, `logs/`, `livekit/`, and optional `backups/`. Client message caches and pending sends use IndexedDB in the desktop profile. On Windows, the saved LiveKit credentials are protected with the current account's DPAPI key and a restricted access list. The media server still needs a plaintext runtime config while running, and the database and uploads are not encrypted at rest.

## Build and test from source

Use Node.js 24.15 or newer in the 24.x line, or Node.js 26 or newer, with pnpm. From this directory:

```powershell
pnpm install
pnpm build
pnpm desktop
```

`pnpm install` downloads the Electron runtime. For development in a browser, run `pnpm dev:server` and `pnpm dev:ui` in separate terminals, then visit `http://127.0.0.1:5173`. The development server enables an exact loopback Vite origin for writes and WebSockets; normal and packaged servers do not enable this exception.

Quality checks:

```powershell
pnpm typecheck
pnpm lint
pnpm format:check
pnpm test
pnpm test:e2e
pnpm package:win
pnpm package:linux
pnpm package:source
pnpm package:cloud-server
```

Before `pnpm package:win`, install the pinned media server with `powershell -ExecutionPolicy Bypass -File ops/livekit/install.ps1`. The source archive excludes that executable; the script downloads and verifies it for a source build. `pnpm package:source` writes `Orbit-<version>-source.zip` beside this project folder and refuses to overwrite an existing archive. `pnpm package:cloud-server` builds and writes a smaller, platform-independent `Orbit-<version>-cloud-server.zip` for the online VM; that VM installs production dependencies but does not build Electron. It also refuses to overwrite an existing archive.

`pnpm package:linux` runs on a 64-bit Linux PC (or WSL on Windows) and makes `Orbit-<version>-linux-x86_64.AppImage` and `Orbit-<version>-linux-amd64.deb` in `release/`. Install its media server first with `sh ops/livekit/install.sh`. Sign each one as an update with `node scripts/sign-update-manifest.mjs` (it signs an AppImage or a .deb as that Linux package), on the PC that holds the update key; see [`docs/updates.md`](docs/updates.md).

The end-to-end tests launch Electron and a local Chrome browser. Call tests use fake camera and microphone devices; they do not validate your real hardware or actual screen/system-audio capture. Set `NEXUS_TEST_LIVEKIT_NATIVE=1` when running the native LiveKit tests and SFU browser tests after installing the pinned server binary described in [`ops/livekit/README.md`](ops/livekit/README.md).

## Host for other computers

The Windows desktop app binds only to `127.0.0.1` and uses port 3497 by default. The fixed origin lets its offline message cache and pending sends survive restarts. If port 3497 is occupied, local startup stops with a port-in-use error; close the other process or set a different fixed `NEXUS_PORT` before launching. Changing this port moves the desktop to a different browser origin, so the previous origin's offline cache will no longer appear there. The app rejects any non-loopback `NEXUS_HOST` value. To serve other computers, run the standalone Node server with trusted HTTPS as shown below. Do not expose Orbit sign-in or messages over plain HTTP on a LAN.

The 0.2 development build used a new random local port on each launch. Its cached messages and any unsent queue entries are tied to those old browser origins and are not migrated into 0.3's fixed origin. If you used 0.2 with pending sends, inspect them in that running version before upgrading.

For HTTPS hosting and an explicit data folder, use the Node server:

```powershell
$env:NEXUS_HOST = '0.0.0.0'
$env:NEXUS_PORT = '3497'
$env:NEXUS_DATA_DIR = 'D:\NexusData'
$env:NEXUS_REGISTRATION_MODE = 'invite'
$env:NEXUS_TLS_KEY = 'D:\NexusCerts\host-key.pem'
$env:NEXUS_TLS_CERT = 'D:\NexusCerts\host-cert.pem'
pnpm build
pnpm start
```

The certificate must be trusted by the connecting devices and match the hostname or IP they use. The standalone server defaults to invite-only registration when bound beyond loopback, including this direct-TLS setup. Create a single-use invitation code for your own first account and each friend; the explicit setting above makes that policy visible. Without HTTPS, browser microphone, camera, and screen capture usually cannot run from a non-localhost address. Plain HTTP on a LAN also sends credentials and messages without application-layer transport encryption. A private VPN such as Tailscale can provide a route to the host, but Orbit itself has no automatic VPN setup or universal NAT traversal. See [MDN's secure-context requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia) and [Tailscale's device connection guide](https://tailscale.com/docs/how-to/connect-to-devices).

For a host behind an HTTPS reverse proxy **on the same machine**, bind Orbit to `127.0.0.1` with no direct TLS and set `NEXUS_PUBLIC_ORIGIN` to the exact public `https://` origin. The proxy must preserve the public `Host` header, and the backend port must remain inaccessible from the internet. Orbit checks that the proxy connection comes from loopback, requires the public origin for browser writes and WebSockets, and sends Secure session cookies. See the [cloud deployment guide](docs/cloud-deployment.md) for a Caddy configuration. Registration defaults to invite-only when `NEXUS_PUBLIC_ORIGIN` is set or the server binds beyond loopback, and to open on a local host. Keep `NEXUS_REGISTRATION_MODE=invite` explicit in a public deployment and generate a separate single-use code for each account using the [invite guide](docs/registration-invites.md).

To announce a standalone HTTPS server to devices on the same local network, set `NEXUS_DISCOVERY=1` and `NEXUS_DISCOVERY_URL=https://your-trusted-hostname:3497` before `pnpm start`. You may also set `NEXUS_DISCOVERY_NAME` to a short display name. The advertised URL must be reachable and have a certificate trusted by each client. In the desktop chooser, **Find nearby servers** scans briefly for those announcements. Nearby names and addresses are unauthenticated network claims: verify the address with the host before connecting or entering an account password. A valid certificate proves control of that address, not that the server is the one you intended. Discovery is optional; it does not configure TLS, the firewall, or the VPN. Multicast discovery may not cross VPNs or routed subnets, so a manual server address remains necessary.

### Calling and the media server

The Windows desktop app starts a bundled, self-hosted LiveKit server for voice channels and conversations. It binds to loopback by default: signaling on 7880, WebRTC TCP on 7881, and WebRTC UDP on 7882. Orbit issues short-lived, room-scoped tokens only to members allowed to join the channel or conversation. Five browser clients published and received live video in the automated local test; separate two-client tests exercised the Orbit voice UI and conversation video UI with fake devices.

In a direct or group conversation, **Start voice call** or **Start video call** sends an invitation to members who are online. They see an **Accept** or **Decline** banner and hear a short ringtone when their sound preferences permit it; accepting joins the call. Invitations expire from the banner after 45 seconds. Unanswered invitations appear in **Notifications → Calls**, including after a host restart. Offline members receive a stored record labeled **Call while you were offline** when they return; they receive no ringing invitation or push notification. These records show an attempted call, even if the caller has since left. The host limits repeated invitations to the same conversation whether members are online or offline. During a call, **Camera on/off** controls video capture or publication; mute, deafen, and screen sharing have separate controls.

The standalone Node server does not start LiveKit automatically; without a separately configured secure media server, calls use a small peer-to-peer fallback. To use LiveKit Cloud or another secure LiveKit instance, set all four variables `NEXUS_LIVEKIT_HTTP_URL`, `NEXUS_LIVEKIT_WS_URL`, `NEXUS_LIVEKIT_API_KEY`, and `NEXUS_LIVEKIT_API_SECRET` in its private process environment. LiveKit Cloud provides its own media network; the app server needs no public LiveKit media ports in that setup. The remote cloud path has not been verified end to end. Follow the [cloud deployment guide](docs/cloud-deployment.md) for the recommended friends pilot or [`ops/livekit/README.md`](ops/livekit/README.md) for the pinned local binary.

### Optional self-hosted TURN relay

For calls that cannot establish a direct WebRTC path, run coturn on a machine reachable by all participants. Copy [`ops/coturn/turnserver.conf.example`](ops/coturn/turnserver.conf.example) to a private `turnserver.conf`, replace the credentials, and start coturn with that configuration. Its official [server configuration](https://github.com/coturn/coturn/blob/master/examples/etc/turnserver.conf) and [Docker instructions](https://github.com/coturn/coturn/blob/master/docker/coturn/README.md) explain installation and port mapping. Allow UDP 3478 and the configured relay port range through the relevant firewall; NAT configurations may also need port forwarding or an `external-ip` setting.

For direct calls and peer-to-peer fallback rooms, each Orbit user can then open **Settings**, scroll to **Call network settings**, and enter this in **ICE SERVERS (JSON)**, for example:

```json
[{ "urls": "turn:TURN_HOST:3478?transport=udp", "username": "nexus", "credential": "YOUR_PASSWORD" }]
```

Replace `TURN_HOST` with the reachable address. These ICE credentials are stored in that account's browser profile. Leave `[]` for direct LAN connectivity. Peer-to-peer rooms cap at four peers; larger voice channels use the bundled LiveKit server when available. LiveKit uses its own transport configuration rather than this per-client ICE list.

## Local backups

To create a database snapshot plus a copy of uploaded files:

```powershell
pnpm backup -- "D:\NexusData"
```

The snapshot is placed in `D:\NexusData\backups\<timestamp>\` with a SHA-256 manifest. Close Orbit before backing up if you need a fully consistent database-and-files snapshot. Keep another copy of backups outside the host computer.

Verify a snapshot and restore it safely into a **new** folder:

```powershell
pnpm restore -- "D:\NexusData\backups\<timestamp>" --verify-only
pnpm restore -- "D:\NexusData\backups\<timestamp>" "D:\NexusRestored"
```

The restore command checks the manifest, file hashes, and SQLite integrity. It refuses to overwrite an existing folder. Close the host before switching `NEXUS_DATA_DIR` to the restored folder; keep the original data until you have inspected the restored account and uploads.

Ordinary attachments are limited to 500 MiB each (524,288,000 bytes); profile images remain limited to 25 MiB, with default stored-upload quotas of 1 GiB per account and 4 GiB per host. These totals still apply: two 500 MiB files use almost the entire default account allowance. To cache a 500 MiB attachment offline, set **Settings → Storage on this PC → Downloaded file cache** to 512 MiB. Its default is 100 MiB; a larger file can download online without being retained in that smaller cache. Set `NEXUS_UPLOAD_ACCOUNT_QUOTA_BYTES` and `NEXUS_UPLOAD_HOST_QUOTA_BYTES` before startup to change these positive byte limits. In a message composer, open **Saved GIFs and stickers** to add and reuse your own images across conversations and devices signed into the same host account. This library holds up to 100 images per account, 10 MiB each, and counts their physical storage once toward the upload quota. Removing a saved item leaves copies already sent in messages. Deleting a message or channel removes its attachment links; Orbit reclaims a file after its last message, saved-media, and profile use is gone. If physical removal fails, the file still counts toward the quota and removal is retried when the host next starts. If you want to inspect old uploads that were never attached to a message or profile, run `node scripts/prune-orphan-uploads.mjs "D:\NexusData"`. It only reports candidates at least 90 days old. Stop Orbit before running the command with `--apply` to remove them. A queued offline upload that is cleaned this way must be uploaded again.

## Implemented now

- Local accounts, hashed passwords, expiring sessions, account switching, profiles with banners and avatars, presence, optional expiring activity text, three themes with an optional per-account accent color, and notification preferences.
- One-to-one and group DMs, including a **Hidden conversations** list that can restore a hidden DM or group after restart; servers with text and voice channels; invite management; custom roles; category defaults and per-channel view, send, and join permissions; member removal and persistent bans with an unban list; channel names/topics, channel and category ordering, cross-category channel moves, and category renaming.
- Persisted real-time messages, threads, replies, forwarding, reactions, pins, conversation search by text, author, and date, quota-limited attachment uploads up to 500 MiB with cleanup after deletion, and recipient-based Sent, Delivered, and Read receipts for DMs and groups.
- A Notifications rail with paged Recent, Unread, Mentions, and missed Calls feeds and an unread message count. Selecting a user or channel mention in the composer makes a clickable link in the delivered message and alerts the mentioned member. Opening an old message or thread reply loads a centered history window, highlights the exact row, and lets you page toward older or newer context.
- A private, account-owned library for saved GIFs and stickers. The composer can send them as image attachments, including through its offline message queue.
- The message composer and reaction picker search 3,963 bundled emoji sequences with category and skin-tone filters. The composer suggests names after `:`; use the arrow keys and Enter or Tab to insert one. The secondary channel/DM sidebar resizes by dragging its edge or using the keyboard, with its width saved per account.
- Offline text and attachment queue with idempotent retries, cached history and previously fetched media, plus an offline browser shell on trusted secure origins. In **Settings → Storage on this PC**, each account can set a downloaded-file cache limit from 0 to 512 MiB; the default is 100 MiB and a separate 200-file cap applies. Setting 0 clears that account's downloaded-file cache without deleting queued uploads or message history.
- Peer-to-peer fallback calls and a bundled local LiveKit SFU for channels and conversations, with audio/video, online conversation call invitations, camera on/off, mute/deafen, connection details, and screen sharing with system audio on supported Windows capture paths. Per-account device selection, local device tests, output volume, camera quality, screen-sharing profiles, and fullscreen remote tiles are available. SFU call details include received media rate and packet loss per remote participant when browser statistics are available. A standalone server can use LiveKit Cloud when configured.
- **End-to-end encryption** for direct and group chats: messages, polls, edits and link previews (made by the sender's app) since 0.68, and every file, picture, video and voice message since 0.68.1, are sealed on the sender's device (WebCrypto only: X25519 + HKDF, AES-256-GCM, Ed25519). The host stores sealed envelopes and locked files under random names. A recovery key (shown once) or approval from another signed-in device unlocks a new device; each chat shows a safety number, and key changes are warned about. Since 0.68.3 their **calls** are too: LiveKit frames are sealed with a key from the chat key, direct (peer-to-peer) calls prove their DTLS fingerprints with it so the host can’t sit in the middle, and everyone in a call sees the same 8-digit code. Since 0.68.4 **every server channel** is too — messages, files, forum posts and voice-channel calls — with keys held by whoever can see the channel and a new key when someone loses access. Since 0.68.5 what the app keeps on the device (account keys, chat and file keys, the offline copy of messages, queued words) is sealed with a device key — locked by Windows DPAPI through `safeStorage` in the desktop app — and link previews in encrypted chats are fetched by the desktop app itself, so the host never sees the link.
- Screen shares use AV1 or H.264 on the graphics card where it can encode them, with a 720p / 60 fps games preset; since 0.68.2 a share that WebRTC shrank during a bandwidth drop is put back to full size once the connection recovers.
- **Signed automatic updates** (0.60): the desktop app checks its server, downloads in the background and installs only an installer that matches an Ed25519-signed update file. Whoever runs the server, or an account they make a publisher, uploads new versions in **Settings → Help → App updates**.
- An **Owner page** for whoever runs the server (**Settings → Server owner**): server health and upload space, accounts (turn off, remove, one-time password reset codes), sign-up mode and invite codes, publishers, problem reports, automatic database backups, and **Clear files** (0.68.2), which frees upload space by age while keeping files in bookmarked messages and the messages themselves.
- Optional invite-only account registration with single-use expiring codes and an exact-public-origin mode for a colocated HTTPS proxy.
- Windows installer, verified local backup/restore commands, API/WebSocket/database integration tests, desktop UI tests, two-client peer-to-peer call test, and local five-client SFU smoke test with an optional media-flow soak.

## Important limits

- The Discover rail button opens the Windows nearby-server chooser, but multicast discovery across separate physical machines and networks has not been verified. The development source adds public GIF search and saved-library imports with source attribution; there is no bundled sticker catalog. The rich editor supports Markdown, controls for fenced code blocks, quotes, lists, and spoilers, code highlighting, emoji selection, user and channel mention completion, attachments, drag-and-drop, image paste, and ten local slash commands. Spoilers can hide a whole message or paired inline `||...||` spans within a paragraph; they do not span paragraphs. Message search uses a local SQLite trigram index for plain ASCII terms of at least three characters; shorter, Unicode, and punctuation queries still scan the selected conversation or channel. The Notifications rail lists recent messages, including thread replies, but it is not a full audit of edits, pins, and reactions.
- Unsent text and staged attachment drafts are saved on this device separately for each channel, DM, and thread. They survive switching conversations and restarting the app. Editing a sent message does not replace its ordinary draft. Drafts are not synced between devices and are cleared from this device when you use **Switch account**. Browser storage limits can prevent an attachment from being staged; Orbit reports that failure so you can retry.
- **Switch account** immediately hides the previous account and clears local message history, pending sends, downloaded files, drafts, and saved TURN settings. If the host is offline or a local clear fails, the sign-in screen requires a retry before another account can sign in. An offline host cannot revoke its existing session cookie until the retry reaches it. If this device refuses persistent browser storage, Orbit shows an error because the local sign-out lock may not survive an app restart. Per-account shortcut and sidebar preferences remain on the device.
- Offline history is cached for visited conversations and threads. Previously fetched attachments are kept only while within the configured cache and browser storage limits, or until a later online authorization check denies access. Deleting a host file does not erase a downloaded copy already cached on another device, and offline copies cannot be remotely revoked while a device remains disconnected. The desktop app always has its local shell. Remote browser clients can reopen a cached shell after loading it online once over trusted HTTPS; remote plain HTTP LAN pages cannot install its service worker.
- Calls and screen sharing are used on real PCs, but not every camera, microphone, speaker, firewall, or screen-capture setup has been tried. Orbit warns the caller when its active screen capture has no live audio track; an audio track being present still does not prove that another person can hear it. Browser callers on other computers need a trusted secure origin for media APIs.
- LiveKit room access is rechecked immediately after logout and periodically thereafter, but an already issued token can be reused until its 60-second expiry. SFU call details show server-provided connection quality and received rate/loss per remote participant when the browser reports them. A sender's rate and round-trip time to each remote participant cannot be measured separately through the shared SFU connection; those fields remain unavailable.
- End-to-end encryption covers direct and group chats and, since 0.68.4, every server channel and voice channel. Messages and files sent before a chat or channel got its key stay readable to anyone with access to the host data folder, and the host decides who can see a channel. Opened messages stay in the device's offline cache until you sign out (sealed with the device key since 0.68.5, which protects a copied profile, not against software running as you); the first key seen for a contact is trusted (compare safety numbers); the server decides who is in a group; apps older than 0.68 can't read encrypted chats. TURN credentials in client settings are also local plaintext. Saved Windows LiveKit credentials use current-user DPAPI, which does not protect against other software running as that user; its runtime config is plaintext while the media server runs.
- The Windows installer is not code-signed, so Windows shows an "unknown publisher" warning. Automatic updates are checked against Orbit's own Ed25519 update key (kept off the project), not a Windows certificate. Problem reports replace crash reporting; there has been no production-scale security review.
- Deleting a channel with a very large message history can hold the SQLite writer lock until its deletion transaction completes, temporarily delaying other writes.
- Run only one Orbit server process for each data folder. Upload quota reservations assume that a single process owns its database and files.

## Version 0.15 additions

See the [ordered local usage guide](docs/local-features.md) for devices/calls, the expanded editor and emoji/reaction pickers, category permissions, channel topics, bans/unbans, and offline recovery. [Branding](docs/branding.md) is now configurable. [Emoji sources and licenses](docs/emoji-data.md) are bundled. External service accounts and online deployment remain deferred.

## Additional features in 0.27

Settings now include password changes, single-use recovery codes, and desktop background preferences. Server options include an admin-only moderation log. Closing the window keeps Orbit running in the system tray by default; use **Connection → Quit** or the tray’s **Quit** to stop it. See the [ordered usage guide](docs/local-features.md) for the controls.

Orbit is not end-to-end encrypted. Current development-source progress and remaining work are tracked in [the remaining feature plan](docs/remaining-feature-plan.md). Online accounts and deployment remain deferred.

## Call recording in 0.28

Click **Record call and shared screens** during a call, choose a WebM file, and click **Stop recording** to save it. Participants receive a visible recording notice. The desktop streams to disk and finishes an active recording when you quit. Current Chrome browsers can use a direct writable-file save; browsers without that support need the desktop app. See [the usage guide](docs/local-features.md#13-call-and-shared-screen-recording).

Recordings are local video exports and are not encrypted in this release. Physical capture and actual Windows system audio remain unverified; automated recording checks use simulated sources.
