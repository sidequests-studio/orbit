import { gifCatalogMigration } from './gifCatalogStorage.js';
import { auditMigration } from './auditMigration.js';
import { filterMigration, moderationMigration } from './moderation.js';
import { BADGES_MIGRATION } from './badges.js';
import { botsMigration } from './bots.js';
import { channelRulesMigration } from './channelRules.js';
import { E2EE_CHANNELS_MIGRATION, E2EE_COMMIT_MIGRATION, E2EE_MIGRATION } from './e2ee.js';
import { EDIT_HISTORY_MIGRATION } from './editHistory.js';
import { MESSAGE_REQUESTS_MIGRATION } from './messageRequests.js';
import { SERVER_EVENTS_MIGRATION } from './serverEvents.js';
import { SERVER_STICKERS_MIGRATION } from './serverStickers.js';
import { LEGAL_MIGRATION } from './legal.js';
// This SQL belongs to the message-change journal (its migration below, and 0.59's message tables).
const append = (source: string) => `
    INSERT INTO message_scope_heads(scope_type,scope_id,revision,discarded_before)
      SELECT m.scope_type,m.scope_id,1,0 FROM (${source}) m WHERE 1
      ON CONFLICT(scope_type,scope_id) DO UPDATE SET revision=revision+1;
    INSERT INTO message_changes(scope_type,scope_id,revision,message_id,thread_root_id)
      SELECT m.scope_type,m.scope_id,h.revision,m.id,m.thread_root_id
      FROM (${source}) m JOIN message_scope_heads h ON h.scope_type=m.scope_type AND h.scope_id=m.scope_id;
    UPDATE message_scope_heads SET discarded_before=MAX(discarded_before,revision-10000)
      WHERE (scope_type,scope_id) IN (SELECT scope_type,scope_id FROM (${source})) AND revision%256=0;
    DELETE FROM message_changes WHERE scope_type=(SELECT scope_type FROM (${source}))
      AND scope_id=(SELECT scope_id FROM (${source}))
      AND revision <= (SELECT h.discarded_before FROM message_scope_heads h JOIN (${source}) m
        ON h.scope_type=m.scope_type AND h.scope_id=m.scope_id WHERE h.revision%256=0);
  `;
/** 0.59: tables keyed by message_id that change how a message looks (Got it, games) journal it like reactions. */
function journalTriggers(table: string) {
  let result = '';
  for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
    const ref = action === 'DELETE' ? 'OLD' : 'NEW';
    const source = `SELECT scope_type,scope_id,id,thread_root_id FROM messages WHERE id=${ref}.message_id`;
    result += `CREATE TRIGGER journal_${table}_${action.toLowerCase()} AFTER ${action} ON ${table} BEGIN ${append(source)} END;`;
  }
  return result;
}
function messageChangeJournalMigration() {
  let result = `CREATE TABLE message_scope_heads (
    scope_type TEXT NOT NULL CHECK(scope_type IN ('channel','conversation')), scope_id TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0, discarded_before INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(scope_type,scope_id)
  );
  CREATE TABLE message_changes (
    scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, revision INTEGER NOT NULL,
    message_id TEXT NOT NULL, thread_root_id TEXT,
    PRIMARY KEY(scope_type,scope_id,revision)
  );
  CREATE INDEX message_changes_thread_idx ON message_changes(scope_type,scope_id,thread_root_id,revision);
  `;
  for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
    const ref = action === 'DELETE' ? 'OLD' : 'NEW';
    const source = `SELECT ${ref}.scope_type AS scope_type,${ref}.scope_id AS scope_id,${ref}.id AS id,${ref}.thread_root_id AS thread_root_id`;
    result += `CREATE TRIGGER journal_messages_${action.toLowerCase()} AFTER ${action} ON messages BEGIN ${append(source)} END;`;
  }
  for (const table of ['reactions', 'pins', 'message_receipts']) {
    for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
      const ref = action === 'DELETE' ? 'OLD' : 'NEW';
      const condition =
        table === 'message_receipts' && action === 'UPDATE'
          ? 'WHEN NEW.delivered_at IS NOT OLD.delivered_at OR NEW.read_at IS NOT OLD.read_at'
          : '';
      const source = `SELECT scope_type,scope_id,id,thread_root_id FROM messages WHERE id=${ref}.message_id`;
      result += `CREATE TRIGGER journal_${table}_${action.toLowerCase()} AFTER ${action} ON ${table} ${condition} BEGIN ${append(source)} END;`;
    }
  }
  return result;
}
/** 0.81.1 (security): a direct chat has no name; one its starter gave it (nobody could clear it) is dropped. */
export const DIRECT_CHAT_NAMES_MIGRATION = "UPDATE conversations SET name=NULL WHERE kind='dm' AND name IS NOT NULL;";

export const migrations = [
  `CREATE TABLE users (
    id TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT NOT NULL, password_hash TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '', avatar_path TEXT, banner_path TEXT,
    status TEXT NOT NULL DEFAULT 'online' CHECK(status IN ('online','idle','dnd','invisible')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX sessions_user_idx ON sessions(user_id);
  CREATE TABLE servers (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_id TEXT NOT NULL REFERENCES users(id),
    icon_path TEXT, created_at INTEGER NOT NULL
  );
  CREATE TABLE server_members (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('owner','admin','member')),
    joined_at INTEGER NOT NULL, PRIMARY KEY(server_id,user_id)
  );
  CREATE INDEX server_members_user_idx ON server_members(user_id);
  CREATE TABLE channels (
    id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('text','voice')),
    category TEXT NOT NULL DEFAULT 'GENERAL', topic TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
  );
  CREATE INDEX channels_server_idx ON channels(server_id,position);
  CREATE TABLE conversations (
    id TEXT PRIMARY KEY, name TEXT, kind TEXT NOT NULL CHECK(kind IN ('dm','group')),
    created_at INTEGER NOT NULL
  );
  CREATE TABLE conversation_members (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    muted INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
    last_read INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(conversation_id,user_id)
  );
  CREATE INDEX conversation_members_user_idx ON conversation_members(user_id);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY, scope_type TEXT NOT NULL CHECK(scope_type IN ('channel','conversation')),
    scope_id TEXT NOT NULL, author_id TEXT NOT NULL REFERENCES users(id),
    body TEXT NOT NULL DEFAULT '', reply_to TEXT REFERENCES messages(id),
    forwarded_from TEXT REFERENCES messages(id), client_nonce TEXT,
    created_at INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER,
    UNIQUE(author_id,scope_type,scope_id,client_nonce)
  );
  CREATE INDEX messages_scope_time_idx ON messages(scope_type,scope_id,created_at DESC,id DESC);
  CREATE INDEX messages_author_idx ON messages(author_id,created_at DESC);
  CREATE TABLE reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL, PRIMARY KEY(message_id,user_id,emoji)
  );
  CREATE TABLE pins (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    pinned_by TEXT NOT NULL REFERENCES users(id), pinned_at INTEGER NOT NULL
  );
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id),
    message_id TEXT REFERENCES messages(id) ON DELETE CASCADE,
    file_name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    relative_path TEXT NOT NULL, created_at INTEGER NOT NULL
  );
  CREATE INDEX attachments_message_idx ON attachments(message_id);
  CREATE TABLE blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(blocker_id,blocked_id)
  );
  CREATE TABLE user_reads (
    scope_type TEXT NOT NULL, scope_id TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_read INTEGER NOT NULL, PRIMARY KEY(scope_type,scope_id,user_id)
  );
  CREATE TABLE user_settings (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    theme TEXT NOT NULL DEFAULT 'midnight', reduce_motion INTEGER NOT NULL DEFAULT 0,
    notifications INTEGER NOT NULL DEFAULT 1
  );`,
  `CREATE TABLE server_invites (
    code TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    created_by TEXT NOT NULL REFERENCES users(id), expires_at INTEGER NOT NULL,
    max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX server_invites_server_idx ON server_invites(server_id);`,
  `ALTER TABLE messages ADD COLUMN thread_root_id TEXT REFERENCES messages(id);
  CREATE INDEX messages_thread_time_idx ON messages(thread_root_id,created_at DESC,id DESC)
    WHERE thread_root_id IS NOT NULL;
  CREATE TRIGGER messages_thread_root_insert
  BEFORE INSERT ON messages WHEN NEW.thread_root_id IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'Invalid thread root') WHERE NOT EXISTS (
      SELECT 1 FROM messages root
      WHERE root.id=NEW.thread_root_id AND root.thread_root_id IS NULL
        AND root.scope_type=NEW.scope_type AND root.scope_id=NEW.scope_id
    );
  END;
  CREATE TRIGGER messages_thread_root_update
  BEFORE UPDATE OF thread_root_id,scope_type,scope_id ON messages WHEN NEW.thread_root_id IS NOT NULL
  BEGIN
    SELECT RAISE(ABORT, 'Invalid thread root') WHERE NOT EXISTS (
      SELECT 1 FROM messages root
      WHERE root.id=NEW.thread_root_id AND root.thread_root_id IS NULL
        AND root.scope_type=NEW.scope_type AND root.scope_id=NEW.scope_id
    );
  END;`,
  `CREATE TABLE server_roles (
    id TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE, position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, UNIQUE(server_id,name)
  );
  CREATE INDEX server_roles_server_idx ON server_roles(server_id,position);
  CREATE TABLE server_role_members (
    role_id TEXT NOT NULL REFERENCES server_roles(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(role_id,user_id)
  );
  CREATE INDEX server_role_members_user_idx ON server_role_members(user_id);
  CREATE TABLE channel_overrides (
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    subject_type TEXT NOT NULL CHECK(subject_type IN ('everyone','role','member')),
    subject_id TEXT NOT NULL,
    view INTEGER NOT NULL DEFAULT -1 CHECK(view IN (-1,0,1)),
    send INTEGER NOT NULL DEFAULT -1 CHECK(send IN (-1,0,1)),
    join_voice INTEGER NOT NULL DEFAULT -1 CHECK(join_voice IN (-1,0,1)),
    PRIMARY KEY(channel_id,subject_type,subject_id)
  );
  CREATE INDEX channel_overrides_subject_idx ON channel_overrides(subject_type,subject_id);`,
  `ALTER TABLE conversation_members ADD COLUMN manual_unread INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE message_receipts (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at INTEGER, read_at INTEGER,
    PRIMARY KEY(message_id,user_id),
    CHECK(read_at IS NULL OR (delivered_at IS NOT NULL AND read_at>=delivered_at))
  );
  CREATE INDEX message_receipts_user_read_idx ON message_receipts(user_id,read_at,message_id);
  INSERT INTO message_receipts (message_id,user_id,delivered_at,read_at)
  SELECT m.id,cm.user_id,
    CASE WHEN cm.last_read>=m.created_at THEN cm.last_read ELSE NULL END,
    CASE WHEN cm.last_read>=m.created_at THEN cm.last_read ELSE NULL END
  FROM messages m
  JOIN conversation_members cm ON cm.conversation_id=m.scope_id
  WHERE m.scope_type='conversation' AND cm.user_id<>m.author_id;`,
  `CREATE INDEX messages_scope_visible_time_idx
    ON messages(scope_type,scope_id,created_at DESC,id DESC) WHERE deleted_at IS NULL;
  CREATE INDEX attachments_message_file_order_idx ON attachments(message_id,id DESC);`,
  `CREATE VIRTUAL TABLE message_text_fts USING fts5(
    body, content='messages', content_rowid='rowid', tokenize='trigram'
  );
  CREATE TRIGGER messages_fts_after_insert AFTER INSERT ON messages BEGIN
    INSERT INTO message_text_fts(rowid,body) VALUES (NEW.rowid,NEW.body);
  END;
  CREATE TRIGGER messages_fts_after_delete AFTER DELETE ON messages BEGIN
    INSERT INTO message_text_fts(message_text_fts,rowid,body)
      VALUES ('delete',OLD.rowid,OLD.body);
  END;
  CREATE TRIGGER messages_fts_after_body_update AFTER UPDATE OF body ON messages
    WHEN OLD.body IS NOT NEW.body BEGIN
    INSERT INTO message_text_fts(message_text_fts,rowid,body)
      VALUES ('delete',OLD.rowid,OLD.body);
    INSERT INTO message_text_fts(rowid,body) VALUES (NEW.rowid,NEW.body);
  END;
  INSERT INTO message_text_fts(message_text_fts) VALUES ('rebuild');`,
  `CREATE TABLE registration_invites (
    token_hash TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL CHECK(expires_at > created_at),
    consumed_at INTEGER,
    consumed_by TEXT REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX registration_invites_expiry_idx
    ON registration_invites(expires_at) WHERE consumed_at IS NULL;`,
  `ALTER TABLE attachments ADD COLUMN library_origin INTEGER NOT NULL DEFAULT 0
    CHECK(library_origin IN (0,1));
  ALTER TABLE attachments ADD COLUMN media_kind TEXT
    CHECK(media_kind IN ('gif','sticker'));
  CREATE TABLE media_library (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL UNIQUE REFERENCES attachments(id) ON DELETE RESTRICT,
    kind TEXT NOT NULL CHECK(kind IN ('gif','sticker')),
    created_at INTEGER NOT NULL
  );
  CREATE INDEX attachments_relative_path_idx ON attachments(relative_path);
  CREATE INDEX media_library_owner_time_idx ON media_library(owner_id,created_at DESC,id DESC);`,
  `CREATE INDEX messages_notifications_time_idx
    ON messages(created_at DESC,id DESC) WHERE deleted_at IS NULL;`,
  `ALTER TABLE users ADD COLUMN activity_text TEXT NOT NULL DEFAULT ''
    CHECK(length(activity_text) <= 140);
  ALTER TABLE users ADD COLUMN activity_expires_at INTEGER
    CHECK(activity_expires_at IS NULL OR activity_expires_at > 0);
  CREATE INDEX users_activity_expiry_idx ON users(activity_expires_at)
    WHERE activity_expires_at IS NOT NULL;`,
  `CREATE TABLE attachment_gc_queue (
    source_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    size INTEGER NOT NULL CHECK(size >= 0),
    queued_at INTEGER NOT NULL
  );
  CREATE TABLE maintenance_state (
    name TEXT PRIMARY KEY,
    completed_at INTEGER NOT NULL
  );`,
  `CREATE TABLE message_mentions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    start_offset INTEGER NOT NULL CHECK(start_offset >= 0),
    end_offset INTEGER NOT NULL CHECK(end_offset > start_offset),
    kind TEXT NOT NULL CHECK(kind IN ('user','channel')),
    user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
    channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
    PRIMARY KEY(message_id,start_offset),
    CHECK((kind='user' AND user_id IS NOT NULL AND channel_id IS NULL) OR
          (kind='channel' AND channel_id IS NOT NULL AND user_id IS NULL))
  );
  CREATE INDEX message_mentions_user_idx ON message_mentions(user_id,message_id)
    WHERE user_id IS NOT NULL;
  CREATE INDEX message_mentions_channel_idx ON message_mentions(channel_id,message_id)
    WHERE channel_id IS NOT NULL;
  CREATE TABLE mention_alerts (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    read_at INTEGER,
    PRIMARY KEY(message_id,user_id)
  );
  CREATE INDEX mention_alerts_user_time_idx ON mention_alerts(user_id,created_at DESC,message_id DESC);`,
  `CREATE TABLE call_invitation_records (
    invitation_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    caller_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    video INTEGER NOT NULL CHECK(video IN (0,1)),
    sent_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','accepted','declined','missed','cancelled')),
    resolved_at INTEGER,
    PRIMARY KEY(invitation_id,recipient_id)
  );
  CREATE INDEX call_invitation_records_recipient_time_idx
    ON call_invitation_records(recipient_id,sent_at DESC,invitation_id DESC);`,
  `ALTER TABLE user_settings ADD COLUMN accent_color TEXT
    CHECK(accent_color IS NULL OR
      (length(accent_color)=7 AND accent_color GLOB '#[0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F][0-9A-F]'));`,
  `ALTER TABLE call_invitation_records ADD COLUMN recipient_online INTEGER NOT NULL DEFAULT 1
    CHECK(recipient_online IN (0,1));`,
  `CREATE TABLE category_overrides (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 40),
    subject_type TEXT NOT NULL CHECK(subject_type IN ('everyone','role','member')),
    subject_id TEXT NOT NULL,
    view INTEGER NOT NULL DEFAULT -1 CHECK(view IN (-1,0,1)),
    send INTEGER NOT NULL DEFAULT -1 CHECK(send IN (-1,0,1)),
    join_voice INTEGER NOT NULL DEFAULT -1 CHECK(join_voice IN (-1,0,1)),
    PRIMARY KEY(server_id,category,subject_type,subject_id),
    CHECK((subject_type='everyone' AND subject_id='') OR (subject_type!='everyone' AND length(subject_id)>0))
  );`,
  `CREATE TABLE server_bans (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES users(id),
    reason TEXT NOT NULL DEFAULT '' CHECK(length(reason) <= 300),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(server_id,user_id)
  );`,
  messageChangeJournalMigration(),
  `ALTER TABLE users ADD COLUMN recovery_hash TEXT;`,
  auditMigration(),
  // Keep the former development migration numbers reserved. Existing databases
  // may have applied those versions; new databases do not create E2EE tables.
  `SELECT 1;`,
  `SELECT 1;`,
  `SELECT 1;`,
  `SELECT 1;`,
  `SELECT 1;`,
  `SELECT 1;`,
  gifCatalogMigration,
  // Conversation call entries: a 'call' message in the timeline plus the call
  // and its participants. Voice-channel presence stays in memory only.
  `ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text' CHECK(kind IN ('text','call'));
  CREATE TABLE conversation_calls (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    video INTEGER NOT NULL DEFAULT 0 CHECK(video IN (0,1)),
    started_at INTEGER NOT NULL,
    last_active_at INTEGER NOT NULL,
    ended_at INTEGER,
    CHECK(ended_at IS NULL OR ended_at >= started_at)
  );
  CREATE UNIQUE INDEX conversation_calls_open_idx ON conversation_calls(conversation_id) WHERE ended_at IS NULL;
  CREATE TABLE conversation_call_participants (
    call_id TEXT NOT NULL REFERENCES conversation_calls(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY(call_id,user_id)
  );`,
  // Session 5: messages that mention @everyone (allowed for anyone in a direct/group chat,
  // owners and admins in servers).
  `CREATE TABLE message_everyone_mentions (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
  );`,
  // Day 4: friends (separate from sharing a server) and read-receipt privacy.
  `CREATE TABLE friendships (
    user_a TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    user_b TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    requester_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK(status IN ('pending','accepted')),
    created_at INTEGER NOT NULL,
    accepted_at INTEGER,
    PRIMARY KEY(user_a,user_b),
    CHECK(user_a < user_b),
    CHECK(requester_id IN (user_a,user_b))
  );
  CREATE INDEX friendships_user_b_idx ON friendships(user_b);
  ALTER TABLE user_settings ADD COLUMN read_receipts INTEGER NOT NULL DEFAULT 1 CHECK(read_receipts IN (0,1));
  CREATE TABLE receipt_privacy (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    hidden_from_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY(user_id,hidden_from_id)
  );`,
  // 0.40 (feedback 3): clearing the inbox, group owners and icons, profile picture shapes,
  // and a PIN for hidden chats. Existing groups get their first member as owner.
  `CREATE TABLE notification_clears (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    cleared_at INTEGER NOT NULL
  );
  ALTER TABLE conversations ADD COLUMN owner_id TEXT REFERENCES users(id) ON DELETE SET NULL;
  ALTER TABLE conversations ADD COLUMN icon_path TEXT;
  UPDATE conversations SET owner_id=(
    SELECT m.user_id FROM conversation_members m WHERE m.conversation_id=conversations.id ORDER BY m.rowid LIMIT 1
  ) WHERE kind='group';
  ALTER TABLE users ADD COLUMN avatar_shape TEXT NOT NULL DEFAULT 'rounded';
  ALTER TABLE user_settings ADD COLUMN hidden_pin_hash TEXT;`,
  // 0.50: group chat event lines (left, removed, renamed, new picture, new owner).
  `CREATE TABLE message_events (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK(type IN ('left','removed','renamed','icon','owner')),
    data TEXT NOT NULL DEFAULT '{}'
  );`,
  // 0.51: timed bans (NULL = until removed).
  `ALTER TABLE server_bans ADD COLUMN expires_at INTEGER;`,
  // 0.53 (feedback 5): what group members may do (owners decide; everyone may by default), group lines
  // for people being added and for those settings, muting a server (until a time or until unmuted),
  // username changes (once a week) and messages scheduled up to 7 days ahead.
  `ALTER TABLE conversations ADD COLUMN members_can_add INTEGER NOT NULL DEFAULT 1 CHECK(members_can_add IN (0,1));
  ALTER TABLE conversations ADD COLUMN members_can_edit INTEGER NOT NULL DEFAULT 1 CHECK(members_can_edit IN (0,1));
  CREATE TABLE message_events_053 (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK(type IN ('left','removed','renamed','icon','owner','added','settings')),
    data TEXT NOT NULL DEFAULT '{}'
  );
  INSERT INTO message_events_053 (message_id, type, data) SELECT message_id, type, data FROM message_events;
  DROP TABLE message_events;
  ALTER TABLE message_events_053 RENAME TO message_events;
  CREATE TABLE server_mutes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    until INTEGER,
    PRIMARY KEY(user_id, server_id)
  );
  ALTER TABLE users ADD COLUMN username_changed_at INTEGER;
  CREATE TABLE scheduled_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('channel','conversation')),
    scope_id TEXT NOT NULL,
    body TEXT NOT NULL,
    send_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX scheduled_messages_due_idx ON scheduled_messages(send_at);
  CREATE INDEX scheduled_messages_user_idx ON scheduled_messages(user_id);`,
  // 0.57 (#1): games people have played (seen by the desktop app), with play time and a show/hide switch.
  `CREATE TABLE user_games (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    game_key TEXT NOT NULL,
    name TEXT NOT NULL,
    store_url TEXT,
    total_seconds INTEGER NOT NULL DEFAULT 0,
    last_played_at INTEGER NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
    PRIMARY KEY(user_id, game_key)
  );`,
  // 0.57 (#3, #17): a server's own theme (colours, sections, fonts as JSON) and its background picture.
  `CREATE TABLE server_themes (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    theme TEXT NOT NULL,
    image_id TEXT,
    updated_at INTEGER NOT NULL
  );`,
  // Session 1 (#24): a game's icon (a small PNG data address from the player's desktop app).
  `ALTER TABLE user_games ADD COLUMN icon TEXT;`,
  // 0.57.6 (Day 2 #1): problem reports for the person who runs the server (names kept if the account goes).
  `CREATE TABLE problem_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    text TEXT NOT NULL,
    details TEXT NOT NULL,
    log TEXT NOT NULL,
    screenshot BLOB,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX problem_reports_created_idx ON problem_reports(created_at);`,
  // 0.58 (session 2 #4): 0.57.0 counted Steam tools as games (Wallpaper Engine ran all day and took the
  // "Playing" slot); the app skips them since 0.57.5, and their old entries go here. Same ids as STEAM_TOOLS in
  // electron/game-detector.cjs.
  `DELETE FROM user_games WHERE game_key IN ('steam:228980', 'steam:250820', 'steam:1070560', 'steam:1391110',
    'steam:1628350', 'steam:431960', 'steam:629520', 'steam:993090', 'steam:1905180', 'steam:365670',
    'steam:431730', 'steam:280680', 'steam:1366800');`,
  // 0.59 (Day 1 features): forums, slow mode, read-only and announcement channels ("Got it"), saved messages
  // (bookmarks and read later), personal emoji, soundboards, nicknames per chat, birthdays and the 13+ check,
  // status timers, reminders, countdowns, games in chat, join approval, and a decoy PIN.
  `CREATE TABLE channel_modes (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    forum INTEGER NOT NULL DEFAULT 0 CHECK(forum IN (0,1)),
    announcement INTEGER NOT NULL DEFAULT 0 CHECK(announcement IN (0,1)),
    read_only INTEGER NOT NULL DEFAULT 0 CHECK(read_only IN (0,1)),
    slow_mode INTEGER NOT NULL DEFAULT 0 CHECK(slow_mode BETWEEN 0 AND 21600)
  );
  CREATE TABLE message_titles (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    title TEXT NOT NULL
  );
  CREATE TABLE message_acks (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    at INTEGER NOT NULL,
    PRIMARY KEY(message_id, user_id)
  );
  ${journalTriggers('message_acks')}
  CREATE TABLE saved_messages (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    list TEXT NOT NULL CHECK(list IN ('bookmark','later')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, message_id, list)
  );
  CREATE INDEX saved_messages_list_idx ON saved_messages(user_id, list, created_at);
  CREATE TABLE custom_emoji (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(owner_id, name)
  );
  CREATE TABLE sounds (
    id TEXT PRIMARY KEY,
    owner_type TEXT NOT NULL CHECK(owner_type IN ('user','server')),
    owner_id TEXT NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '',
    mime TEXT NOT NULL,
    data BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX sounds_owner_idx ON sounds(owner_type, owner_id, created_at);
  CREATE TABLE nicknames (
    scope_type TEXT NOT NULL CHECK(scope_type IN ('server','conversation')),
    scope_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nickname TEXT NOT NULL,
    set_by TEXT,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(scope_type, scope_id, user_id)
  );
  CREATE TABLE birthdays (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    day INTEGER NOT NULL CHECK(day BETWEEN 1 AND 31),
    month INTEGER NOT NULL CHECK(month BETWEEN 1 AND 12),
    announce INTEGER NOT NULL DEFAULT 1 CHECK(announce IN (0,1)),
    show INTEGER NOT NULL DEFAULT 0 CHECK(show IN (0,1)),
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE account_locks (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    locked_at INTEGER NOT NULL
  );
  CREATE TABLE age_blocks (
    device_hash TEXT PRIMARY KEY,
    until INTEGER NOT NULL,
    user_id TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE server_birthdays (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE
  );
  CREATE TABLE birthday_posts (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    PRIMARY KEY(user_id, server_id, year)
  );
  CREATE INDEX birthday_posts_message_idx ON birthday_posts(message_id);
  CREATE TABLE status_timers (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    until INTEGER NOT NULL,
    restore TEXT NOT NULL CHECK(restore IN ('online','idle','dnd','invisible'))
  );
  CREATE TABLE reminders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('channel','conversation')),
    scope_id TEXT NOT NULL,
    text TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    delivered_at INTEGER
  );
  CREATE INDEX reminders_due_idx ON reminders(delivered_at, due_at);
  CREATE INDEX reminders_user_idx ON reminders(user_id, due_at);
  CREATE TABLE countdowns (
    id TEXT PRIMARY KEY,
    scope_type TEXT NOT NULL CHECK(scope_type IN ('channel','conversation')),
    scope_id TEXT NOT NULL,
    title TEXT NOT NULL,
    ends_at INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX countdowns_scope_idx ON countdowns(scope_type, scope_id, ends_at);
  CREATE TABLE chat_games (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('tictactoe','chess','draw')),
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  ${journalTriggers('chat_games')}
  CREATE TABLE server_join_rules (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    approval INTEGER NOT NULL DEFAULT 0 CHECK(approval IN (0,1)),
    question TEXT NOT NULL DEFAULT '',
    answer TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE server_join_requests (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    answer TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    PRIMARY KEY(server_id, user_id)
  );
  ALTER TABLE user_settings ADD COLUMN decoy_pin_hash TEXT;`,
  // 0.59 bug list (#11): nicknames you give friends (only you see them), and servers that stop members changing
  // their own nickname.
  `CREATE TABLE friend_nicknames (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    nickname TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, target_id)
  );
  CREATE TABLE server_nickname_rules (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1))
  );`,
  // 0.60 bug list (#1): a game played while invisible stays off your list for others until you're visible again.
  `ALTER TABLE user_games ADD COLUMN played_hidden INTEGER NOT NULL DEFAULT 0;`,
  // 0.62 (Day 1 #4, #12, #21, #22): timeouts, welcome and rules, message reports, who invited whom.
  moderationMigration(),
  // 0.62 (Day 1 #6): Connect Four, word chain and trivia (the kind list is part of the table, so it's made again).
  `CREATE TABLE chat_games_062 (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('tictactoe','chess','draw','connect4','wordchain','trivia')),
    state TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  INSERT INTO chat_games_062 (message_id, kind, state, updated_at) SELECT message_id, kind, state, updated_at FROM chat_games;
  DROP TABLE chat_games;
  ALTER TABLE chat_games_062 RENAME TO chat_games;
  ${journalTriggers('chat_games')}`,
  // 0.62 (Day 1 #2): temporary voice rooms.
  `CREATE TABLE temp_channels (
    channel_id TEXT PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  );`,
  // 0.62.1 (report 6): reported messages from direct and group chats (seen by whoever runs the server).
  `CREATE TABLE chat_reports (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(message_id, reporter_id)
  );`,
  // 0.62.1 (report 2): a temporary room only the people its maker picks can see and join.
  `ALTER TABLE temp_channels ADD COLUMN private INTEGER NOT NULL DEFAULT 0;`,
  // 0.62.3 (report 7): "Rainbow name" — how your name is drawn for everyone ('plain' or 'rainbow').
  `ALTER TABLE users ADD COLUMN name_style TEXT NOT NULL DEFAULT 'plain';`,
  // 0.63.2 (report 2): people with this role may make temporary rooms (owners and admins always can).
  `ALTER TABLE server_roles ADD COLUMN temp_rooms INTEGER NOT NULL DEFAULT 0;`,
  // Day 2 #7: signed-in devices — which device each sign-in is, and when it was last used.
  `ALTER TABLE sessions ADD COLUMN device TEXT NOT NULL DEFAULT '';
  ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER;`,
  // Day 2 #6: settings the Owner page changes (the sign-up mode), kept over restarts.
  `CREATE TABLE host_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // 0.65 (Day 1): badges next to names — server badges, who holds them (and where they show), personal titles.
  BADGES_MIGRATION,
  // 0.66 (Day 1, old plan #16): a temporary profile picture; the normal one comes back at avatar_return_at.
  `ALTER TABLE users ADD COLUMN avatar_return_path TEXT;
  ALTER TABLE users ADD COLUMN avatar_return_at INTEGER;`,
  // 0.66 (Day 1, old plan #10): server templates — a published server's layout (JSON), one per server.
  `CREATE TABLE server_templates (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    server_id TEXT UNIQUE REFERENCES servers(id) ON DELETE SET NULL,
    data TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX server_templates_creator_idx ON server_templates(created_by);`,
  // 0.68 (Day 1, 3 Dec): end-to-end encryption for direct and group chats.
  E2EE_MIGRATION,
  // 0.68.4 (encryption part 4, 4 Dec): server channels get chat keys too.
  E2EE_CHANNELS_MIGRATION,
  // 0.72 (Day 2 item 8, step 4): phone notifications — the devices each account gets pushes on (server/push.ts).
  // A sign-in ending (signing out, removing the device) ends its pushes.
  `CREATE TABLE push_subscriptions (
    endpoint TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    rules TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (endpoint, user_id)
  );
  CREATE INDEX push_subscriptions_user_idx ON push_subscriptions(user_id);
  CREATE INDEX push_subscriptions_session_idx ON push_subscriptions(session_hash);`,
  // 0.76 (Day 2 item 10): each server's word and link filter.
  filterMigration(),
  // 0.81 (Day 1, gap day): pronouns on profiles, and private notes on a person (only their writer reads them).
  `ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT '';
  CREATE TABLE person_notes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    target_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    note TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, target_id)
  );
  CREATE INDEX person_notes_target_idx ON person_notes(target_id);`,
  // 0.81 (Day 1, bot builder): each server's bots, the day a schedule bot last ran, and which posts are bots'.
  botsMigration(),
  // 0.81 (Day 1, gap day): a role's name colour, "show members separately" and "anyone can mention"; @Role in
  // readable messages; accepted @here; replies sent without pinging the author they reply to.
  `ALTER TABLE server_roles ADD COLUMN color TEXT;
  ALTER TABLE server_roles ADD COLUMN hoist INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE server_roles ADD COLUMN mentionable INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE message_role_mentions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    start_offset INTEGER NOT NULL CHECK(start_offset >= 0),
    end_offset INTEGER NOT NULL CHECK(end_offset > start_offset),
    role_id TEXT NOT NULL REFERENCES server_roles(id) ON DELETE CASCADE,
    PRIMARY KEY(message_id,start_offset)
  );
  CREATE TABLE message_here_mentions (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
  );
  CREATE TABLE message_quiet_replies (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
  );`,
  // 0.81 (release): edit history and message requests.
  EDIT_HISTORY_MIGRATION + MESSAGE_REQUESTS_MIGRATION,
  // 0.81 (release): scheduled server events, who's interested, "Can make events" on roles; and server stickers.
  `${SERVER_EVENTS_MIGRATION}${SERVER_STICKERS_MIGRATION}`,
  // 0.81 (release): two-step sign-in — the authenticator secret (enabled_at is NULL while it's being set up), the
  // last 30 s step whose code was used (never again), and the hashes of the one-time backup codes.
  `CREATE TABLE two_step (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    secret TEXT NOT NULL,
    enabled_at INTEGER,
    last_step INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE two_step_backup_codes (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    PRIMARY KEY(user_id, code_hash)
  );`,
  // 0.81 (release): voice channel user limits, age-restricted channels, and whether each account is 18 yet.
  channelRulesMigration(),
  // 0.81.1 (security): each new chat key's commitment, so a member can't hand out different keys for one epoch.
  E2EE_COMMIT_MIGRATION,
  DIRECT_CHAT_NAMES_MIGRATION,
  // 0.82 (legal): who agreed to which Terms of Service and Privacy Policy.
  LEGAL_MIGRATION,
  // 0.82 (legal): expired sign-ins are deleted, so the account keeps when it was last seen (the Owner page).
  `ALTER TABLE users ADD COLUMN last_seen_at INTEGER;
  UPDATE users SET last_seen_at=(SELECT MAX(COALESCE(s.last_seen_at, s.created_at)) FROM sessions s WHERE s.user_id=users.id);
  CREATE TRIGGER sessions_keep_last_seen BEFORE DELETE ON sessions BEGIN
    UPDATE users SET last_seen_at=MAX(COALESCE(last_seen_at, 0), COALESCE(old.last_seen_at, old.created_at))
      WHERE id=old.user_id;
  END;`,
];
