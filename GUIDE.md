# Orbit, step by step

This guide explains how Orbit fits together and takes you from nothing to a group that chats and calls. Each step
links to the detailed instructions in [`source/docs`](source/docs).

## The one idea: everyone connects to one server

Orbit has no central service. To use it, **someone runs an Orbit server**, and **everyone's apps connect to that
server's address**.

```
  Your group                                     The Orbit server (one machine, one address)
  ──────────                                     ───────────────────────────────────────────
  Windows, Mac, Linux ─┐                         ┌─ Orbit's server program (Node.js):
  Any browser ─────────┼── https://your.address ─┤    accounts, messages and files in one database
  Android or iPhone ───┘                         └─ LiveKit: carries voice, video and screen sharing
```

- **The server keeps the accounts, messages and files.** Chats are end-to-end encrypted by the apps, so the server
  stores them sealed and can't read them.
- **An account belongs to the server it was made on.** The same username on another Orbit server is a different
  account.
- **Two meanings of "server":** in this guide, *the Orbit server* is the machine everyone connects to. Inside the
  app, people also create *servers* (communities with channels), like in other chat apps. One Orbit server can hold
  many of them.

## What you need

| What | Why | A free way to get it |
|---|---|---|
| A computer that's always on | Runs the Orbit server | A small Linux cloud machine, such as Oracle Cloud's Always Free tier |
| An address | So everyone can find the server | A domain you own, or a free name like `yourname.duckdns.org` |
| HTTPS | So the apps can connect securely | Caddy gets and renews a certificate by itself |
| A media server for calls | Carries voice, video and screen sharing | LiveKit Cloud's free plan, or run LiveKit yourself |
| Orbit's server package | The server program | `Orbit-<version>-cloud-server.zip` from the [releases](https://github.com/sidequests-studio/orbit/releases), or build it with `pnpm package:cloud-server` |

## Step 1 — Choose where the server runs

| Where | Who can connect | Good for |
|---|---|---|
| **A cloud machine** (recommended) | Anyone with the address and an invitation | Friends, a team, a company, a school |
| **A computer on your own network**, with trusted HTTPS | People on that network or your VPN | An office or a LAN ([two-PC guide](source/docs/two-pc-validation.md)) |
| **The Windows or Linux app's built-in server** ("Use this computer") | Only you, on that PC | Trying Orbit out ([using Orbit locally](source/docs/local-features.md)) |

The desktop app's built-in server only listens on that PC, so nobody else can join it. For a group, use a cloud
machine.

## Step 2 — Set up the server

The full commands are in the [cloud deployment guide](source/docs/cloud-deployment.md). In short:

1. **Create the machine** and allow incoming TCP **80** and **443** (HTTPS). Keep SSH open only to your own IP.
2. **Give it an address:** point your domain (or DuckDNS name) at the machine's public IP address.
3. **Get call credentials:** create a LiveKit Cloud project and an API key and secret.
4. **Install Orbit:** upload `Orbit-<version>-cloud-server.zip`, install Node.js 24, and install Orbit as a service.
5. **Fill in its settings** in `/etc/nexus/nexus.env`, starting from
   [`nexus.env.example`](source/ops/cloud/nexus.env.example):
   - `NEXUS_PUBLIC_ORIGIN`: your address, like `https://chat.example.com`
   - `NEXUS_LIVEKIT_HTTP_URL`, `NEXUS_LIVEKIT_WS_URL`, `NEXUS_LIVEKIT_API_KEY`, `NEXUS_LIVEKIT_API_SECRET`: from LiveKit
   - `NEXUS_REGISTRATION_MODE=invite`: only people with an invitation code can make an account
   - `NEXUS_OWNER`: the username you'll use, so you get the owner page and the problem reports

   This file holds secrets: keep it readable only by root and the Orbit service, and never share it.
6. **Turn on HTTPS** with Caddy, using [`Caddyfile.example`](source/ops/cloud/Caddyfile.example).
7. **Check it:** `https://your.address/api/health` should answer `"ok":true`.

Running LiveKit yourself instead of LiveKit Cloud? Open the ports from your LiveKit configuration too. On networks
that block them, calls need a TURN relay ([coturn example](source/ops/coturn/turnserver.conf.example)).

## Step 3 — Make your own account

Every new account needs an invitation code, yours included. On the server, run:

```sh
sudo -u nexus node /opt/nexus/scripts/create-registration-invite.mjs /var/lib/nexus
```

It prints a single-use code. Open `https://your.address`, choose **Create an account**, enter the code, and use the
username you put in `NEXUS_OWNER`.

## Step 4 — Say who runs it (your policies)

Orbit shows everyone on your server a **Privacy Policy**, **Terms of Service** and a **Copyright and abuse** page, at
sign-up and in Settings. They're written for whoever runs the server:

1. Open **Settings → Server owner → Legal details** and fill in **who runs this server** (you, your company or your
   school) and **a contact** for questions and requests.
2. Read the three pages: [privacy](source/client/legal/privacy.md), [terms](source/client/legal/terms.md) and
   [copyright](source/client/legal/copyright.md).
3. The terms say they're governed by the laws of Jordan. If you're somewhere else, change section 12 of
   [`terms.md`](source/client/legal/terms.md) to your own country and build your own package
   (`pnpm package:cloud-server`).

These pages are a starting point, not legal advice. A company or school should have them checked for its country.

## Step 5 — Invite people

Make one code for each person (step 3's command) and send it to them privately. Codes work once and expire after
seven days; add `--hours 24` to choose 1–720 hours. Details: [registration invites](source/docs/registration-invites.md).

## Step 6 — Everyone connects

Everyone gets the same steps on every device: **pick the server, then sign in or create an account.**

| Device | How to connect |
|---|---|
| **Windows, Mac or Linux** | Install Orbit from the [releases](https://github.com/sidequests-studio/orbit/releases/latest) (Linux: the `.deb` on Ubuntu, Debian or Mint, the AppImage elsewhere). Choose **Another Orbit server** and enter `https://your.address`. |
| **Android** | Install `Orbit-<version>.apk` from the releases. Open it and type the address in **Your Orbit server**. |
| **iPhone** | Install `Orbit-<version>.ipa` with a sideloading app such as AltStore or Sideloadly. Open it and type the address in **Your Orbit server**. |
| **Any browser** (computers and phones) | Open `https://your.address`. On a phone you can add it to the home screen. |

Then choose **Sign in**, or **Create an account** with the invitation code from step 5. Someone who already has an
account on the server, made on their PC for example, picks the same server on their phone and signs in with it: it's
the same account. The address can be typed without `https://` (`chat.example.com` works).

To switch to another Orbit server later, use **Change server…** on the sign-in screen (or **Ctrl+Shift+L** in the
desktop app).

**Notifications on Android while the app is closed** go through Firebase, which only works with an app built for
your server. If you want them, build your own Android app from `source/`, with your own Firebase project's
`google-services.json` and your own signing key: `node scripts/build-android-app.cjs https://your.address` (see the
top of that script for what it needs), and give the server the same Firebase project's service account
(`NEXUS_FIREBASE_SERVICE_ACCOUNT` in [`nexus.env.example`](source/ops/cloud/nexus.env.example)). That app opens your
server first and can still change server. Browsers and the iPhone app don't use Firebase.

## Step 7 — Start talking

1. Click **Create or join server** in the left rail and give your community a name.
2. Add text and voice channels, roles and permissions, and invite people with the server's invite link. (That link
   adds someone who already has an account to your community; the invitation code from step 5 is what makes the
   account.)
3. Accounts are private: nobody sees someone who just signed up. Two people see each other once one sends the
   other a friend request (**Friends → Add friend**, with their full username), and they can start a chat once it's
   accepted. Members of the same community see each other in it, but still add each other as friends to chat.
4. Screen sharing works from computers and the Android app. An iPhone can join calls and watch a shared screen, but
   can't share its own.

## Step 8 — Keep it running

- **Back up** the database and uploaded files together, as "Backups and later changes" in the
  [cloud deployment guide](source/docs/cloud-deployment.md) explains.
- **Update** when a new version comes out: install the new `cloud-server.zip` the same way and restart Orbit.
- **Moderate:** reports from a community's channels go to its owner and admins; reports from direct messages go to
  whoever runs the Orbit server.

## When something doesn't work

- **The apps can't connect:** the address must start with `https://` and have a valid certificate, and ports 80 and
  443 must be open in both the cloud firewall and the machine's own firewall.
- **Calls connect but nobody hears anyone:** the network is blocking call traffic. LiveKit Cloud usually gets
  through; your own LiveKit may need a TURN relay.
- **It doesn't open at a school or a workplace:** some networks block free dynamic-DNS names, like DuckDNS, and
  call traffic. A regular domain helps, or ask that network's admin.

Still stuck? Open an [issue](https://github.com/sidequests-studio/orbit/issues). Leave out passwords, codes and
addresses you don't want public.
