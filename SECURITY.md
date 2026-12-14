# Security policy

## Reporting a security problem

Please **don't open a public issue** for a security problem. Report it privately: on this repository's **Security**
tab, choose **Report a vulnerability**. Tell us what's affected, how to reproduce it and which version you used.

We'll answer as soon as we can, keep you posted while we fix it, and credit you in the release notes if you'd like.
Please give us a reasonable time to release a fix before you talk about it publicly.

## Supported versions

Only the newest release gets security fixes. Keep your Orbit server and apps up to date.

## What Orbit protects, and its limits

- **Encrypted:** messages, files, pictures, voice messages, polls and calls in direct and group chats and in server
  channels are end-to-end encrypted by the apps (X25519, HKDF, AES-256-GCM and Ed25519, through WebCrypto). The
  Orbit server stores them sealed.
- **Not encrypted:** the server still sees who talks to whom and when, reactions, profiles and the other things the
  in-app Privacy Policy lists. Messages sent before a chat or channel got its key stay readable on the server.
- **The person who runs the server** decides who can join and who can see each channel.
- **Desktop updates** are installed only if their Ed25519 signature checks out.
- **No outside review yet:** Orbit hasn't had an independent security audit. Don't rely on it where someone's safety
  depends on secrecy.

## If you run an Orbit server

- Use HTTPS only, and keep registration invite-only (`NEXUS_REGISTRATION_MODE=invite`).
- Keep `/etc/nexus/nexus.env` (it holds the LiveKit secret and other keys) readable only by root and the Orbit
  service. Never commit it or paste it anywhere.
- Allow SSH only from your own IP address, back up the data folder, and install updates promptly.
