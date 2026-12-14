# Orbit development status

The current source is 0.29.0-dev.2. The latest packaged installer is 0.28.1 and has not been changed. The installed older app was not changed.

## Encryption scope removed

End-to-end encryption has been removed from the current source. There is no private-device setup, encrypted message path, device-key exchange, encrypted recovery, or encrypted cross-device synchronization. Messages, attachments, drafts, and recordings use the ordinary storage behavior described in the README. A host administrator with access to the data folder can read stored message text and uploaded files.

Normal account security remains: password hashing and recovery, session revocation, HTTPS for remote connections, and Windows protection of saved LiveKit credentials. These protect different things and do not make messages end-to-end encrypted.

An earlier temporary development build could create ciphertext messages with empty plaintext bodies. Removing the E2EE runtime does not decrypt those rows. Keep a backup of any development data containing such messages; they will not become readable in this source without a separate export using the former private keys. The 0.28.1 installer never created those E2EE messages.

Existing development databases and browser profiles may still hold old ciphertext tables or private-key records. This change leaves those historical bytes in place to avoid silently destroying data; fresh hosts do not create the removed E2EE or sync tables. They are no longer used by Orbit.

## Completed work carried forward

- DMs, groups, servers, channels, replies, edits, deletion, forwarding, reactions, pins, threads, mentions, and search.
- File attachments up to 500 MiB, emoji, saved GIFs and stickers, and [public GIF search with source attribution](gif-catalog.md).
- Voice and video calls, screen sharing, local recording, profiles, roles, permissions, bans, and moderation logs.
- Password changes, account recovery, session revocation, offline message queues, tray operation, and background preferences.

## Remaining work outside this removal

- Finish the [verified updater](updates.md): feed and signing configuration, a packaged-path check, and a new installer.
- Complete PostgreSQL support and cross-adapter checks.
- Run physical-device, network, and clean-install checks. Online hosting and external service accounts remain deferred.

Cross-device draft, shortcut, and portable preference synchronization was removed with its encrypted private-device dependency. It is not a completed feature in this source. None of these remaining items is being presented as complete by the encryption removal.
