_Last updated: 13 December 2026_

This Privacy Policy explains what this Orbit server keeps about you, why, who can see it, and your rights. This
server is run by {{operator}} ("we", "us"), who decides how your data is used here. It is part of our
[Terms of Service](/terms). Questions or requests: {{contact}}.

Orbit is open-source software that anyone can run. This policy covers **this server** only; other Orbit servers are
run by other people under their own policies.

## The short version

- No ads, no analytics, no tracking, no selling or renting your data. One cookie, only to keep you signed in.
- No email address, phone number or real name is asked for.
- Messages, files, polls, calls and link previews in chats are **end-to-end encrypted** by the Orbit apps: we can't
  read them. Some things can't be encrypted (who talks to whom and when, reactions, your profile); they're listed
  below.
- You can download your data and delete your account in **Settings → Account**.

## 1. What we keep

**Your account:** username, display name, profile (picture, banner, bio, pronouns, status, activity text), when you
made the account, a scrambled form (hash) of your password and recovery code, your settings, and the public half of
your encryption keys (the private half is locked with a recovery key only you have). If you turn on two-step
sign-in, its secret and scrambled backup codes.

**Your birth date:** you give it at sign-up. We keep only the **day and month** (for birthday wishes), whether
you're 18 yet (for age-restricted channels) and, if you aren't, the day you will be. The year isn't kept.

**Signed-in devices:** for each sign-in, a scrambled token, a label such as "Chrome on Windows", when it started and
was last used. Sign-ins end after 30 days and are then deleted. Your apps also send a random device ID when you sign
in or sign up; we use it briefly to block password guessing without locking you out.

**Phone and browser notifications:** where to deliver them (a push address or Firebase token), your device's public
keys, and your notification rules (time zone, quiet hours, focus mode).

**What you post and do:**

- Messages and files. In encrypted chats we store only scrambled envelopes. We do see who sent each message, in which
  chat, when, its size, and what it replies to. Edits keep up to 20 earlier versions, encrypted the same way.
- Readable by us: reactions, pins, delivered/read receipts, mentions, read positions, saved messages, reminders,
  countdowns, server events, chat games, poll votes (also in anonymous polls: they're hidden from members, not from
  us), your personal emoji, sounds and stickers, saved GIFs and stickers, and the private notes you keep on people.
- Friends, friend requests, blocks, nicknames, message requests, and who you hide read receipts from.
- Servers, channels, roles and your membership; who invited whom and with which invite; bans and timeouts with their
  reasons; server rules and join answers; and an **audit log** of changes to servers (shown to their owners and
  admins).
- Calls: who called whom, when, voice or video, how it ended, and who joined. Call audio, video and screen shares
  aren't stored. The call's text chat and whiteboard aren't stored.
- Your game library if you share games: each game's name, store link, icon, total play time and when you last played.

**Reports:** when you report a message, the report goes to the server's owner and admins (or, for direct and group
chats, to us), with the reason you give and, for an encrypted message, its text as you see it. **Problem reports**
you send from Help hold your text, your names, technical details (Orbit version, app and browser version, window
size, language, connection state), the app's recent error log (with anything that looks like a password or token
removed), and a picture of the Orbit window if you include one.

**The server's log:** each request's time, method, address (without search words or other query text) and
response, and the network (IP) address it came from. When this server runs behind a proxy, as the online server
does, the log has the proxy's address, not yours. We use the log only to fix problems and keep the server safe, and
don't keep it longer than we need to.

**Backups:** a full copy of the database about once a day; the newest 7 are kept, so a deleted thing can stay in a
backup for about a week. Uploaded files aren't in these backups.

## 2. Why we use it

We use your data only to run Orbit for you: to make your account work, deliver what you send to the people you send
it to, show your profile and status to others, send notifications, keep Orbit safe (stopping password guessing,
spam and abuse, acting on reports), fix problems, and follow the law. Where data-protection law asks for a reason:
running the service you asked for (our contract with you), our legitimate interest in keeping it safe and working,
your consent for optional features (you can turn them off), and legal obligations.

We **don't** sell or rent your data, show ads, build advertising profiles, or use your content to train AI.

## 3. Who can see what

- **Everyone signed in to this server** sees every account's profile: username, display name, picture, banner, bio,
  pronouns, badges and when the account was made.
- **Your friends** see your online status and custom status, the game you're playing and your game library, the
  song you're listening to, and your birthday (day and month) if you choose to show it. "Invisible" hides your status,
  games and music from everyone.
- **Birthday posts:** if a server you're in has a birthday channel, Orbit wishes you a happy birthday there, which
  shows your day and month to its members. This is **on** until you turn it off in Settings.
- **People in a chat** see its messages, reactions, read receipts (you can turn these off, or hide them from certain
  people), who is typing, who is in its calls, and who is recording.
- **Server owners and admins** see their server's audit log, who invited each member, activity statistics (messages
  per channel and hour, how many people posted), join answers, and reports about messages in their channels.
- **Problem reports** are read by us, by people we make publishers, and by everyone in a group chat on this server.
- **We** (the people who run this server) can see the accounts list (names, when each was made and last seen,
  storage used), turn accounts off, remove them, and download database backups. We can't read encrypted content.

## 4. Other services

- **Hosting:** this server may run on a computer rented from a hosting company, which stores the data for us.
- **Calls** go through a call server (LiveKit), run by us or by LiveKit's cloud service for us. It sees your account
  ID, display name, the call and your network address; call media in encrypted chats is encrypted. A server without
  a call server connects people directly: then **people in the call can see each other's network addresses**.
- **Notifications** are delivered by your device's push service (Google's Firebase on Android, Apple, Microsoft or
  Mozilla for browsers). The content is encrypted for your device; the service sees only when one is sent. The Android
  app includes Google's Firebase messaging library.
- **GIF search:** your search words go from our server to GIPHY (or to Wikimedia Commons); they don't learn who you
  are. Previews come through our server.
- **Link previews:** in unencrypted messages our server fetches the link (YouTube and Spotify links through their
  own services); the site doesn't learn who you are. In encrypted chats **your desktop app fetches the preview
  itself, so the linked site sees your network address**.
- **Watching videos together:** each person's device loads the video straight from YouTube (`youtube-nocookie.com`)
  or the site linked.
- **App updates** come only from this server and are checked against our signature.

No analytics, crash reporting, advertising or tracking services are used.

## 5. On your device

- **Game and music detection** (Windows desktop app, on until you turn them off in **Settings → Games** and
  **Settings → Desktop app**): every
  20 seconds the app looks at the list of programs running and, if one is a known game, shares its name, icon and
  store link; every 10 seconds it reads the title and artist of what's playing in Windows' media controls. The list of
  programs never leaves your PC. Your friends see what you're playing or listening to; the game history is kept, the
  song isn't.
- **Away:** the desktop app checks how long since you last used the keyboard or mouse, to show you as away after 10
  minutes. Only "away" is shared.
- **Push-to-talk and clip keys** listen to the keyboard and mouse only while such a key is set, and only for that key.
- **Clips** (off until you turn them on) keep the last 30 seconds of screen shares you watch, in memory on your
  device, so you can save them. **Recording** a call asks everyone in it first, and the recording is saved only on the
  recorder's PC.
- **Stored on your device:** your encryption keys and offline messages (sealed with a key locked by Windows or your
  browser), drafts (not sealed), cached pictures, and your preferences. Signing out clears them.
- **Photos you send** keep the details your camera or phone saved in them (such as where they were taken) unless your
  device removes them. Check before you send.

## 6. Cookies

Orbit uses one cookie, `nexus_session`, to keep you signed in (for up to 30 days). It's strictly necessary, so no
consent banner is needed. Orbit also uses your browser's storage for the things in section 5. There are no
advertising, analytics or third-party cookies.

## 7. How long we keep it

- Your account and what you post: until you delete them or your account. Messages don't expire by themselves.
- **Deleting a message** removes its text, its files (if not used elsewhere), its earlier versions and reactions. A
  record that a message existed (who, where, when) stays, so chats stay in order.
- **Deleting your account** removes your sign-ins, your name, picture and profile, password, recovery code,
  two-step sign-in, birthday, friends, notes, reminders, scheduled messages, game history, saved messages, personal
  emoji and sounds, and your problem reports, and takes you out of your groups and servers. Your messages stay
  in the chats under "Deleted user", so conversations still make sense to the others; delete messages first if you
  want them gone. Some records stay because others depend on them or to keep Orbit safe: reactions, read receipts,
  call history, reports, server audit entries, invites and bans.
- Backups: about a week. Refused sign-ups from under-13s: the device's scrambled ID, for one year.

## 8. Your rights

Depending on where you live (including under Jordan's Personal Data Protection Law, and the GDPR in the EU and UK),
you can ask to see, correct, delete or get a copy of your data, to restrict or object to how we use it, and to take
back your consent. Most of this is in the app: edit your profile, turn features off, **Settings → Account →
Download my data** (your profile, settings, friends, servers and devices, and the times of your messages; message
text stays in your encrypted apps), and **Delete account**. For anything else, contact {{contact}}. We answer
within 30 days and may need to check it's you. You can also complain to the data-protection authority where you
live.

## 9. Children

You must be at least 13 to use Orbit; under 18, you need your parent's or guardian's permission. If we learn that
someone under 13 has an account, we lock it. Channels marked 18+ are hidden from accounts under 18 (their server's
owners and admins can still see them).

## 10. Security

Passwords are stored only as strong scrambled hashes, connections are encrypted (HTTPS), chats are end-to-end
encrypted, and we keep backups. No system is perfectly safe. If a breach puts your data at risk, we'll tell you and
the authorities as the law requires.

## 11. Where your data is

This server, its hosting company and the services above may be in a different country from you. By using it, your
data is handled there, protected as this policy says.

## 12. Changes

We'll update this policy when Orbit or the law changes. If a change matters, Orbit asks you to agree again before
you go on. The date at the top says when it last changed.
