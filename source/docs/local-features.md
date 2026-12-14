# Using Orbit locally

The Windows app includes its own local host, database, and media server. Local use needs no Oracle, DuckDNS, Cloudflare, or LiveKit account. Those accounts are for the later online deployment.

## 1. Start and create your account

1. Run **Orbit Setup <version>.exe**, then open Orbit. The installer is unsigned.
2. Choose **Use this computer** in the connection chooser. If it connects automatically to your saved local host, continue.
3. Click **New here? Create an account**. Enter a username, display name, and a password with at least ten characters. Click **Agree and create account**.
4. Click **Create or join server** in the rail. Enter a server name and click **Create server**. The **general** channel opens.
5. To test another local account, open **Settings → Switch account**, then create or sign in to it. Accounts and messages persist. Account switching clears private downloaded caches and queued local content; finish sending pending messages first.

## 2. Messages and media

Type in the message field. **Enter** sends; **Shift+Enter** adds a line. Use the formatting controls for bold, italic, underline, strikethrough, inline code, fenced code blocks, quotes, bullet lists, numbered lists, and spoilers. Select text first, or replace the placeholder inserted by a control. Code and quoted mentions remain ordinary text and do not notify someone.

Type **:** and an emoji name to use completion, or click **Emoji** to search the catalog, filter categories and skin tones, and insert a symbol. Use Arrow keys and Enter or Tab in completion. Hover a message and click **React** to choose a reaction; selecting one you already used removes it. Thread replies have the same picker.

Type **@** to choose a person or **#** to choose a channel. Choosing a suggestion preserves its identity, makes a clickable mention, and can notify the person. Typing an unlinked name alone is ordinary text.

Click **Attach files**, drop files into the composer, or paste an image. Ordinary attachments can be up to **500 MiB each**; a message holds up to ten attachments, within the host and account storage quotas. Profile images retain a 25 MiB limit and saved GIFs/stickers retain a 10 MiB limit. **Saved GIFs and stickers** lets you upload and reuse your own images; Orbit does not contact a third-party GIF search service. Unsent text and staged files are saved separately for each channel, conversation, and thread on this PC.

Hover a message to reply, open a thread, or open **More message actions** for editing, forwarding, pins, and deletion. **Up Arrow** in an empty composer edits your last eligible loaded message; **Escape** cancels. **Ctrl+K** opens quick navigation and **Ctrl+F** searches the current conversation. Choose a message search result to preview it, then click **Open in conversation** or **Open in thread** to load and highlight its exact location. Those visited history windows are saved for offline reading. These dialogs support keyboard selection. Channel, category, server, and message controls can also be reached using Tab.

Long conversations keep their loaded pages when edits, reactions, pins, receipts, or new messages arrive. On reconnection, saved history catches up in batches. Files with Arabic, accented, or emoji names can be downloaded with their original name.

### Slash commands

| Command                | Effect                                      |
| ---------------------- | ------------------------------------------- |
| `/help`                | Open the command list                       |
| `/me waves`            | Send an italic action                       |
| `/shrug maybe`         | Add a shrug                                 |
| `/tableflip oops`      | Add a table flip                            |
| `/unflip fixed`        | Put the table back                          |
| `/spoiler answer`      | Hide the text until opened                  |
| `/quote quoted text`   | Send a quote without mention notifications  |
| `/code print("hello")` | Send a fenced code block                    |
| `/list milk`           | Turn each entered line into a bullet item   |
| `/numbered first`      | Turn each entered line into a numbered item |

Use Shift+Enter for more lines in list, quote, or code commands. Unknown commands send as literal text. Editing a sent message does not execute commands.

## 3. Calls, devices, and screen sharing

1. Open **Settings** and scroll to **Microphone, camera, and speakers**.
2. Choose your microphone, camera, and speaker output. Set output volume, audio processing, and camera quality. The device list may show generic names until you grant permission.
3. Use **Test microphone**, **Test camera**, or **Test speakers**. These are local tests; opening Settings alone does not capture your microphone or camera. Stop a test, or close Settings, to release it.
4. Under **Screen sharing**, choose a quality profile and whether to request system audio. Click **Apply call settings**. Capture changes apply to your next call or screen share; speaker routing and volume can update during a call. Preferences are saved per account on this PC, separately for each host.
5. Open a DM/group and choose **Start voice call** or **Start video call**, or select a voice channel and click **Join voice**. Other online members can accept or decline conversation invitations. An offline recipient gets a labeled call-attempt record later.
6. Use the call controls for mute, deafen, camera, sharing, connection details, and leaving. A participant’s remote video tile has a fullscreen control. Leave fullscreen with Escape.
7. Stop sharing before changing its quality or audio request. Choose a source in the Windows capture prompt. System audio depends on the source and platform. A live audio track is not proof that another participant can hear it.

Sharing profiles request 720p/15 fps, 720p/30 fps, 1080p/60 fps, or 1080p/15 fps for readable text. They are ceilings, not guarantees; available bandwidth, capture hardware, and the media service can reduce quality. Missing or unplugged selected devices produce a visible error. If speaker selection is unavailable, the system default is used with a notice.

## 4. Channels, categories, and moderation

Hover a channel, click its **Manage** button, then **Channel settings** to change its name, category, and topic. Channel names use letters, numbers, hyphens, and underscores. The topic appears in the conversation header.

Use **Manage [category] → Category permissions** to set View, Send, and Join defaults for everyone, a role, or one member. They apply to current and future channels in that category. **Manage [channel] → Permissions** sets channel-specific decisions. Inherit uses the category’s defaults; an explicit channel decision overrides them. Within each level, role Deny wins over role Allow, and an explicit member decision wins over their roles. Owners and admins always have access. Changes save immediately and can remove someone from a live voice room.

Categories can be renamed, collapsed, and reordered. Channels can be moved by dragging or using their menu. Renaming a category preserves its permissions. A category disappears when its last channel leaves, and its permissions are removed.

Admins can remove ordinary members. Owners can also manage admins. In the right-hand member list, hover a person or focus their controls with Tab, then open **Manage [name]**. **Remove member** allows rejoining with an invite. **Ban member** asks for an optional reason and confirmation, removes membership and role assignments, and blocks all server invites for that account. Existing messages remain.

Open **Server options for [server] → Banned members** to view reasons and unban someone. They need an invite to rejoin; unbanning does not restore membership or roles. Bans apply to this server and account, not an IP address. Creating another account can bypass an account ban if the host allows open registration.

## 5. Offline use, storage, and backups

Downloaded history and previously fetched files remain usable offline within your cache limit. For a 500 MiB file, open **Settings → Storage on this PC**, set **Downloaded file cache** to 512 MiB, and click **Apply cache limit** before downloading. The default 100 MiB budget cannot retain a 500 MiB file. Browser storage quotas can still prevent caching. Messages and files you send while disconnected appear as **Queued for delivery**. Orbit retries on recovery and when the app becomes visible or regains focus, using stable send IDs and the queue’s owning account. Permanent failures show **Retry** and **Discard**. Calls need connectivity.

Open **Settings → Storage on this PC** to choose a downloaded-file cache limit (0–512 MiB). Cached data can be evicted by browser storage quotas. Drafts and cached downloads do not sync across PCs, and deleting a host file cannot remove a copy on another device while it is offline.

See the README for your data-folder location, backups, restore, and the local server configuration. Stop Orbit before copying or restoring its database and uploads together. Version 0.15 adds category-permission and ban database tables; keep a backup before upgrading an existing host. Older Orbit hosts do not support these new administration screens; upgrade the host as well as clients. An older host does not enforce category permissions or bans, so restore a matching pre-upgrade backup if you intentionally downgrade it.

## 6. Branding and later online setup

See [branding.md](branding.md) for changing the name, mark, tagline, and default accent in a source build or through startup environment variables. Installer identity and data-folder names remain Orbit unless you customize packaging.

The ordered account and online-server instructions are in [cloud-deployment.md](cloud-deployment.md). That deployment is deferred. The build has automated local checks, but real microphones, cameras, speakers, system audio, and calls between different networks still need a real-device test. The installer is unsigned; there is no automatic updater or end-to-end encryption.

## Loading, motion, and busy conversations

If the workspace download fails after sign-in, click **Retry opening workspace** to reload it. Your server account remains signed in. Sign-in loads before the larger workspace; the call library loads when needed.

The first online opening prepares the offline startup files in the background. Offline use still needs a previously completed download and cached history. A failed update keeps the previous complete offline shell. Browser storage limits or clearing app data can remove that copy.

Press **Tab** at the beginning of the app to reveal **Skip to conversation**, then **Enter** to focus the conversation panel. **Settings → Reduce motion** disables interface transitions; the Windows reduced-motion preference is also respected and updates while the app is open.

Consecutive messages from the same person within five minutes are grouped; date changes start a new section. A first incoming direct message appears in the list and stays unread until you open it.

Notifications, mentions, missed calls, shared files, activity, and search keep their loaded results while refreshing. **Updating loaded results…** shows when catch-up is running. Longer lists take more time. Use **Retry** if refresh fails. Upgrade both the host and desktop to 0.25 for full loaded-range preservation.

Incoming message, thread, and receipt changes are refreshed together in short batches. During a sustained busy conversation, background refreshes slow down to leave room for your own requests. This keeps busy conversations from repeatedly fetching the same data and hitting the account request limit. Permission and membership changes refresh immediately.

## 10. Password changes and recovery

1. Open **Settings → Account security**.
2. To change your password, enter the current password, new password, and confirmation, then click **Change password**. Other sessions are signed out.
3. To prepare for a forgotten password, enter your current password and click **Create recovery code**. Save the displayed code somewhere secure. Creating another invalidates the previous code.
4. At sign-in, click **Forgot password?**, enter your username, saved recovery code, and new password, then click **Reset password**. Sign in using the new password. The recovery code works once; create a new one afterward.

Without the current password or a saved recovery code, this feature cannot reset the account. End-to-end encryption is not active in this build.

## 11. Background operation

Open **Settings → Desktop behavior**. **Keep running when I close the window** is enabled by default. Closing the window hides Orbit in the Windows system tray; it continues calls, notifications, and queued sends. Double-click the tray icon or choose **Open Orbit** to return. Choose **Quit** in the tray or **Connection → Quit** to stop it completely. A fully quit app cannot receive messages or send its queue.

To disable tray operation, uncheck the background setting. The next window close quits Orbit. **Start Orbit when I sign in to Windows** is available in the installed Windows app; actual sign-in behavior has not been verified here. These preferences belong to this PC.

## 12. Moderation log

Owners and admins can open **Server options → Moderation log**. It shows who changed channels, categories/order, memberships/roles, permissions, invitations, bans, or deleted a message, with the time and before/after details. Click **Change details** to expand a record or **Load older changes** to page back. It updates while open.

Recording begins when this version is first opened; old actions cannot be reconstructed. The log does not include message bodies or invitation codes. A host with direct database access can alter it, so it is not a tamper-proof record.

## 13. Call and shared-screen recording

1. Join a voice or video call. To include a screen, click **Share screen** and choose the source first; you can also start or stop sharing during a recording.
2. Set **Share quality** before starting. Recording uses that preset at the start: 720p at 15/30 fps, or 1080p at 15/60 fps. Capture and hardware can supply fewer frames or less source detail.
3. Click **Record call and shared screens**. Choose a file location in the save window. Other participants see your recording notice once it starts.
4. Use the elapsed time and size on **Stop recording** to monitor progress. Click that button when finished. Wait for **Saved recording**, then use **Show in folder** to find the WebM file.
5. Closing the window with background mode enabled keeps recording in the tray. Reopen Orbit to stop it, or choose **Quit**; quitting finishes the file before stopping the local host. Leaving the call also stops recording. A connection loss stops recording when notices cannot be maintained.

Your muted microphone is excluded. Deafen and output volume affect recorded incoming audio. Available shared-screen audio is included separately. WebM files can be opened in a supporting browser or media player. Long recordings can exceed the 500 MiB attachment limit even though local recording itself has no 500 MiB cap.

A failed desktop save preserves written data in an adjacent file ending in **.partial.webm**. Inspect the error message for its location. A partial file may be incomplete. Supported browsers use the browser’s writable-file API; a browser or disk failure can prevent a partial save. Browsers without this API need the latest desktop app.

Recordings are ordinary local video files and are not encrypted. A participant can also record using other software; Orbit’s notice cannot prevent that. Notices expire within about 30 seconds if a client disappears without sending its stop event. Actual hardware capture and system loopback audio have not been checked on your devices.

If you replace an existing desktop recording, its previous file is kept beside it with a name ending in **.previous.webm**. The saved result shows that location. You can remove that copy yourself after checking the new recording. A file created by another program during saving is preserved, and the new recording remains in its partial file.
