# Orbit

Orbit is a free, open-source chat app you host yourself: servers with text and voice channels, direct and group
messages, voice and video calls with screen sharing, all end-to-end encrypted. You run one Orbit server, on a small
cloud machine or a computer you control, and everyone in your group connects to it. Nothing goes through us.

It runs on **Windows**, **Mac**, **Android**, **iPhone** and in any modern **browser**.

**New here? Start with the [step-by-step guide](GUIDE.md):** what the server is, how to set one up and how everyone
connects to it.

## How it works

```
  Windows app ──┐
  Mac app ──────┤                              ┌─ accounts, messages and files (one database)
  Browser ──────┼── https://your.address ──▶ Orbit server
  Android app ──┤                              └─ LiveKit media server (voice, video, screen sharing)
  iPhone app ───┘
```

1. **Someone runs an Orbit server** (you, a friend, your company's IT) and gives it an address, like
   `https://chat.example.com`.
2. **Everyone else installs Orbit**, or just opens that address in a browser, and connects to it.
3. **Accounts live on that server.** It's invite-only: whoever runs it gives each person an invitation code.
4. **Inside, it works like the chat apps you know:** create servers (communities) with channels and roles, send
   messages, call and share your screen.

There is no central Orbit service and no account with us. Every Orbit server is separate, with its own people, rules
and privacy policy.

## Who it's for

- **Friend groups and gaming communities:** voice channels, screen sharing, "playing now", watching YouTube
  together, no ads and nobody else's rules.
- **Companies and small teams:** a private work chat on your own machine, with channels, roles and permissions,
  calls and screen sharing, encrypted direct messages, no price per seat, and your data on your own server.
- **Schools, universities, clubs and student groups:** invite-only accounts, moderation tools (word filter, reports,
  bans, a moderation log), age checks and 18+ channels.
- **Families:** one private place for chats, pictures and calls.
- **Organizations and communities that want control over their data:** non-profits, open-source projects, event
  organizers and LAN parties decide where the server is, who gets in and what it keeps.
- **Developers and students:** a complete chat app (TypeScript, React, Node.js, LiveKit/WebRTC, Electron, Android
  and iOS) to study, change and build on under the AGPL.

Orbit hasn't had an outside security review yet. If people's safety depends on your chat, read
[SECURITY.md](SECURITY.md) first.

## Download

Get the newest version from the [latest release](https://github.com/sidequests-studio/orbit/releases/latest):

| File | What it is |
|---|---|
| `Orbit Setup <version>.exe` | The Windows app. Uninstall it any time from Windows Settings → Apps → Orbit. |
| `Orbit-<version>-mac-arm64.dmg` / `-mac-x64.dmg` | The Mac app (Apple chip / Intel). |
| `Orbit-<version>-cloud-server.zip` | The server, to run Orbit online for friends on other networks. |
| `Orbit-<version>-SHA256.txt` | SHA-256 checksums of the files above. |

The Android and iPhone apps open one particular Orbit server, so whoever runs a server builds them with its
address: `node scripts/build-android.cjs https://your.server` (Android), and the Apple workflow plus
`node scripts/fill-ios-server.cjs` (iPhone). Any browser works too: open your server's address.

The Windows installer isn't code-signed yet, so Windows may say "Windows protected your PC": choose **More info →
Run anyway**. We've applied for free code signing — see [Code signing policy](#code-signing-policy).

## What Orbit does

- **Servers** with text channels, forums, announcements, voice channels, roles and colours, permissions, invites,
  moderation (word filter, reports, bans, a moderation log), events, stickers, custom emoji and no-code bots.
- **Direct and group messages** with replies, threads, reactions, polls, pins, edits with history, voice messages,
  files and pictures, GIFs, message requests from people who aren't your friends, and scheduled messages.
- **Calls**: voice and video, screen sharing, watching YouTube together, and push-to-talk.
- **End-to-end encryption** for messages, files and calls, with safety numbers and a recovery key.
- **Your account**: two-step sign-in with any authenticator app, signed-in devices, download your data, delete
  your account.
- **Desktop extras**: signed automatic updates, "playing now" from the games you run, quiet hours and focus, and
  Orbit in 11 languages.

## Run it yourself

Follow the [step-by-step guide](GUIDE.md). The exact server commands are in the
[cloud deployment guide](source/docs/cloud-deployment.md), and [source/README.md](source/README.md) covers settings,
backups and restores. The Windows app can also be its own server ("Use this computer"), but only for that PC: it's
for trying Orbit out.

## Build from source

Needs Node.js 24 and pnpm 10. From `source/`:

```
pnpm install
pnpm build                    # the server and the interface
powershell -File ops/livekit/install.ps1   # the pinned LiveKit media server (checksum-verified)
pnpm package:win              # the Windows installer in source/release/
```

Tests: `pnpm typecheck`, `pnpm lint`, `pnpm test` and `pnpm test:e2e`. Windows releases are built by
[GitHub Actions](.github/workflows/windows-release.yml) from this repository.

## Contributing

Bug reports, ideas and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately, as [SECURITY.md](SECURITY.md) explains,
not in a public issue.

## The team

Orbit is made by **Side Quests Studios**:

- [basilraw](https://github.com/basilraw)
- [Corbaudeit](https://github.com/Corbaudeit)
- [ZaidNED](https://github.com/ZaidNED)

## Code signing policy

Windows releases will carry: **Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate
by [SignPath Foundation](https://signpath.org/).** (Applied for; until it's approved the installer is unsigned.)

- **What is signed:** the Windows installer (`Orbit Setup <version>.exe`) published on this repository's
  [releases](https://github.com/sidequests-studio/orbit/releases). Only installers built from this repository by
  GitHub Actions are submitted for signing; the signing key is held by SignPath in a hardware security module.
- **Committers and reviewers:** [members of sidequests-studio](https://github.com/orgs/sidequests-studio/people).
  Pull requests from anyone else are reviewed by a member before they're merged.
- **Approvers:** [owners of sidequests-studio](https://github.com/orgs/sidequests-studio/people?query=role%3Aowner).
  Every signing request is approved by hand.
- Everyone on the team uses two-factor authentication for GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the
user or the person installing or operating it.

Orbit sends nothing to us. The apps connect only to the Orbit server you choose. Whoever runs that server decides
which optional services it uses — GIF search, push notifications to phones (Firebase Cloud Messaging or Web Push),
and link previews — and those services' own privacy policies apply. YouTube videos load from
`youtube-nocookie.com` only when you watch one.

Every Orbit server also shows its users its own **Privacy Policy**, **Terms of Service** and **Copyright and abuse**
page, at sign-up and in Settings. The person who runs the server fills in who they are and how to reach them
([step 4 of the guide](GUIDE.md#step-4--say-who-runs-it-your-policies)).

## License

Orbit is free software under the [GNU Affero General Public License v3.0](LICENSE): you may use, study, change and
share it; if you run a changed Orbit server for other people, you must offer them your changed source code.
Copyright © 2026 the Orbit authors. Orbit includes the [LiveKit](https://github.com/livekit/livekit) media server
(Apache-2.0) and other open-source libraries under their own licenses.
