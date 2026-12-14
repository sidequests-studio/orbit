# Orbit architecture

## Running application

Electron starts the local Fastify/Socket.IO host and the pinned LiveKit sidecar in local mode. Remote mode connects to an explicitly selected trusted HTTPS host and keeps a separate desktop profile for that origin. Core local use has no outside account requirement.

The React entry handles branding, authentication, account switching, and workspace loading. The workspace loads after sign-in; LiveKit's client loads when a call needs it. An offline shell generation is activated only after its startup assets have been stored completely.

## Persistence boundaries

| Module                                          | Responsibility                                                                                                                  |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `server/db.ts`                                  | Opens SQLite, applies explicit migrations, and creates the ORM connection                                                       |
| `server/schema.ts`                              | Typed table/column definitions used by the ORM adapters                                                                         |
| `server/persistence/authRepository.ts`          | Credentials, transactional account creation/invite consumption/settings/session insertion, session lookup/revocation/expiration |
| `server/persistence/profileRepository.ts`       | Public profile reads, directory/search, profile/settings updates, image references, activity expiration                         |
| `server/persistence/serverRepository.ts`        | Server/channel/category lifecycle, atomic invite joining, member and role operations, bans, scoped cleanup                      |
| `server/persistence/notificationRepository.ts`  | Visible feed-source snapshots, scoped notification/mention pagination and unread counts                                         |
| `server/persistence/callRecordRepository.ts`    | Transactional recipient records, conditional call outcomes, restart recovery, authorized missed-call history                    |
| `server/persistence/conversationRepository.ts`  | Conversation membership/listing, unread counts, DM reuse, group/settings transactions, blocking and shared-room lookup          |
| `server/persistence/accessRepository.ts`        | Membership/role reads, inherited permission inputs, permission lists, empty-category cleanup                                    |
| `server/persistence/messageRepository.ts`       | Message records, nonce lookup, history windows, reactions/pins, and create/edit/delete transactions                             |
| `server/persistence/messageChangeRepository.ts` | Per-scope durable change cursors, bounded deltas, retained-journal reset detection                                              |
| `server/persistence/mentionRepository.ts`       | Mention records, safe label inputs, and unique recipient alerts                                                                 |
| `server/persistence/receiptRepository.ts`       | Conversation delivery/read acknowledgments and atomic channel/mention read markers                                              |
| `server/persistence/messageIndexRepository.ts`  | Scoped search, activity/shared-file pagination, and SQLite FTS/index details                                                    |
| `server/persistence/fileRepository.ts`          | Upload/saved-library metadata, attachment claims/clones, quotas, shared-source retention, and the durable garbage queue         |
| `server/channelPolicy.ts`                       | Permission evaluation from a plain snapshot, independent of a database connection                                               |
| `server/index.ts`                               | HTTP/socket validation, authorization, events, media coordination, and lifecycle cleanup                                        |

These interfaces describe domain operations and return typed objects. The current adapters use [Drizzle's Node SQLite driver](https://orm.drizzle.team/docs/sqlite/connect-node-sqlite). Reused prepared queries retain statements; they do not retain authorization results. Session revocation and permission changes are read from current database state.

Registration performs password derivation before opening a write transaction. Account creation, invite consumption, default settings, and the initial session commit together or all roll back. Username conflicts and expired/used invitations keep their existing response behavior. An account's initial session is bound to that account ID by the repository.

Public profile queries select their public columns explicitly and exclude password hashes. Directory and role-list reads fetch their records together, replacing a separate query for each directory entry or role membership list. Avatar/banner updates remain inside the same SQLite transaction as attachment-reference cleanup; physical file deletion happens after commit and retains its retry queue.

Password hashing and verification use [asynchronous scrypt](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback). The stored salt/key format is unchanged and is checked against the former synchronous derivation, including Unicode passwords. A controlled test pauses derivation and proves that health requests still complete and no registration write transaction is open. This is a scheduling/integrity check, not a hardware throughput benchmark. Heavy work can still contend for the runtime's worker pool.

## SQLite ownership

The host owns one database connection and uses explicit reviewed migrations, foreign keys, WAL, and a five-second busy timeout. Run one Orbit host process per data directory. Synchronous SQLite transactions must not span an `await`. Large writes can still hold the SQLite writer and delay other requests.

The SQL migrations are the authoritative upgrade history. The typed declarations are used for current queries; they are not a promise that an automatic schema generator can recreate every historical SQLite constraint, trigger, or index.

## Future PostgreSQL work

PostgreSQL is not implemented or supported at runtime today. This is an incremental persistence refactor. Messages/threads, mentions, receipts, scoped search/panels, uploads/saved-library metadata, quota accounting, and file retention now have repositories. Server/moderation operations, notification feeds, and call records also have typed repositories. The HTTP/socket host no longer contains SQL queries or driver transactions. Awaitable contracts remain future work before a PostgreSQL adapter can run.

The next stages are:

1. Keep scoped authorization, ordering, nonce uniqueness, reference ownership, and transaction boundaries when implementing another adapter.
2. Change storage operations and every affected HTTP/socket caller to awaitable contracts. The current synchronous signatures reflect SQLite; a PostgreSQL adapter cannot simply replace them unchanged.
3. Implement the PostgreSQL schema and adapter. Preserve case-insensitive usernames, millisecond timestamps, foreign keys, uniqueness, and conditional invite redemption. Replace SQLite-specific `rowid`, FTS5, pragmas, `INDEXED BY`, and writer transactions with PostgreSQL equivalents.
4. Run the same behavior/permission/idempotency/retention tests against both adapters, adding true concurrent transaction tests and a verified data-import procedure.

No PostgreSQL compatibility claim follows from the current green SQLite tests.

## Message and file transaction ownership

Message creation, edits, and tombstones are owned by the message repository. Synchronous callbacks write related mention/attachment/receipt records on the same connection and return their event or cleanup IDs. Their return signatures require synchronous string arrays; no `await` is used inside these transactions. Events and physical file removal run after commit. A fault injected during attachment claiming proves that message/mention/receipt/claim changes all roll back; a retry of that nonce then creates one message.

Reaction and pin toggles are transactional. History windows accept a conversation/channel scope or a thread-root scope, validate the cursor in that scope, and order by server timestamp plus stable message ID. Around/before/after pagination retains its existing page sizes and boundary flags. Tombstones remain present in history while active actions require a null deletion timestamp, including the epoch-zero boundary.

The indexed-read adapter owns the SQLite-specific FTS5 and `INDEXED BY` paths. Substring escaping, author/date filters, cursor scoping, and shared-file ordering are preserved. The HTTP layer validates inputs and access before invoking these operations.

The file repository caches its fixed prepared statements and reads current reference state every time. Physical bytes are charged once per source, and failed removals stay charged in the durable queue. A shared source remains while a forwarded attachment, saved item, avatar, or banner references it. Metadata release and queue insertion share the caller's transaction; the host checks current references again before unlinking a UUID-named file. Saved-library add/remove and unattached-upload removal now own their transactions and return cleanup IDs to the host.

Filesystem validation/streaming, upload reservations, API authorization, and event delivery remain in the host. This retains the one-process-per-data-directory assumption; it is not a distributed object-store implementation.

## Verification limits

Automated local checks exercise the backend, desktop, offline behavior, and calls with simulated devices. Actual microphones, cameras, speakers, system audio, LAN/private VPN/different-network connectivity, cloud deployment, manual assistive technology, prolonged larger-room load, and clean-account installer installation/removal still need their corresponding checks. Accounts and online setup are deferred.

## Conversation changes

Conversation creation and reuse happen inside one immediate transaction. Reopening a DM restores only the requesting member's hidden flag, retaining its identity, history, and both members' mute preferences. Group name changes and personal mute/hide changes commit together; an injected settings-write failure proves the name also rolls back. Membership, blocking, and room authorization read current state from prepared queries. Conversation lists fetch all membership IDs in one joined query without constructing an unbounded SQL parameter list.

After a committed rename, every connected member receives a navigation update. Personal mute/hide changes refresh only the requesting account. Group departure retains the existing socket/call eviction and media reconciliation. No socket event is emitted for a failed transaction.

## Server, moderation, feeds, and lifecycle

Server creation commits its owner membership and default channel together. Invite joining validates the current expiry, remaining uses, and server ban inside the same transaction as membership creation and usage counting. Rejoining through a still-valid invite does not consume another use. Channel ordering, category changes, private-channel creation, role changes/deletion/assignment, member removal, and bans own their transactions. Role names retain SQLite's existing case-insensitive uniqueness. Member lists fetch role assignments together. Personal authorization and post-commit socket/media reconciliation remain in the host.

Category/channel permission writes read and update their partial rule inside one immediate transaction. Unspecified decisions retain their current value; rules consisting entirely of inherit decisions are removed. Channel deletion releases attachment metadata in bounded batches, clears cross-scope message references, removes read markers and the channel, and prunes unused category rules in one transaction. Its file callback requires a synchronous string array, and physical cleanup occurs after commit. Large channel deletions still hold the writer during the transaction.

Notification source queries fetch conversation peer names/IDs together. The host filters those snapshots with current channel policies and blocking before requesting a page. Bounded JSON list binding, cursor scoping, unread/mention expressions, and SQL ordering live in the SQLite feed adapter. Mention flags are selected with each row instead of another query per item. Call-history queries require current conversation membership and reject conversations with a blocked participant. Attempt creation commits every eligible recipient together; outcome updates apply only to pending records. Startup retains the previous pending-record recovery rules.

Profile updates and file-reference validation/release now share a repository-owned transaction. The host receives cleanup IDs only after commit. Database initialization closes its connection on failure. Host shutdown closes Socket.IO and storage in its cleanup path even if a shutdown hook fails; a regression check verifies storage is closed and the hook's original error is reported.

## Bounded message refresh and local cache

A SQLite migration installs journal triggers for messages, reactions, pins, and delivery/read receipts. A mutation and its scope revision commit or roll back together. Revisions belong to one channel or conversation. The journal retains about 10,000 recent entries per scope, with cleanup every 256 revisions. HTTP access checks precede journal reads and message DTO construction.

Message and thread history windows carry a revision. Their live endpoint returns up to 100 journal entries, up to 100 explicitly requested cached IDs, and up to 50 newer records. Missed socket events catch up from the stored cursor. An expired or restored-backup cursor requests known records in batches. The client merges into existing pages, retains pagination anchors, preserves focused-window controls, and cancels held responses when the account or scope changes. Initial/paged requests also bind the viewing account and accept query cancellation.

IndexedDB version three adds individual message records indexed by account and scope. Legacy version-two arrays remain readable and migrate atomically on first write for that scope. Writes include observed revisions so an older response cannot overwrite fresher cached content; a confirmed backup reset permits lower revisions. Switching accounts clears both stores. Cache availability still depends on local storage limits.

Notifications, mentions, missed calls, shared files, activity, and message search use a shared paged refresh hook. It fetches one page per scheduler step and follows freshly returned cursors until it reaches the oldest previously loaded ordering position. The replacement is committed as a complete range; current results remain readable during catch-up. An event during a pass requests another pass. A deleted cursor restarts once from the newest page without clearing visible results. Concurrent user paging causes a restart with the larger loaded range. Account/scope changes cancel held responses.

Page responses expose an optional ordering boundary. Notifications use their actual feed ordering, including mention-alert time; shared files include both message and attachment IDs. The client compensates for the visible row's position when committing a refreshed range. The notification progress line keeps its space while idle, avoiding layout movement as refresh starts or finishes.

The scheduler caps each batch by its available credits and processes deferred queries in order. All current infinite-query views provide bounded handlers. Finite queries share the same budget; message/receipt reservations remain separate from feed-page reads. Manual loading and user mutations can still consume the host's independent per-account limit. A large loaded feed takes more time to refresh than a small one; it stays usable during that work. Exact loaded-range preservation requires the updated host's boundary metadata; older hosts retain the compatibility behavior of refreshing the existing page count.

## Shared presentation primitives

Button, Input, and Textarea are adapted shadcn/ui source components with Radix ref/event composition. Button keeps only the plain style (its class-variance-authority variant table was removed in 0.54 because nothing used the other variants and it ran on every render). They use the existing Orbit theme tokens. Native DOM elements and existing app classes remain the behavior boundary; specialized range, checkbox, file, and color controls keep their native elements. Source provenance and applicable licenses are supplied in the UI component guide and public license directory.

Saved-media insertion closes its picker before asynchronous staging finishes. A selection-specific close-focus callback places the caret in the composer; ordinary cancellation retains the normal Radix focus return. Sending stays disabled until staging completes, and errors retain the draft. A short Virtuoso footer gives the newest message space at the scroll boundary, including fractional-scale layouts.
