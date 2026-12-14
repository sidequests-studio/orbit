import { integer, primaryKey, sqliteTable, text, type AnySQLiteColumn } from 'drizzle-orm/sqlite-core';

// These table definitions are the ORM contract. SQL migrations remain explicit and reviewable.
export const users = sqliteTable('users', {
  id: text('id').primaryKey(),
  username: text('username').notNull(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  recoveryHash: text('recovery_hash'),
  bio: text('bio').notNull().default(''),
  // 0.81 (Day 1, gap day): up to 40 characters, '' = not set.
  pronouns: text('pronouns').notNull().default(''),
  avatarPath: text('avatar_path'),
  bannerPath: text('banner_path'),
  status: text('status', { enum: ['online', 'idle', 'dnd', 'invisible'] })
    .notNull()
    .default('online'),
  activityText: text('activity_text').notNull().default(''),
  activityExpiresAt: integer('activity_expires_at'),
  createdAt: integer('created_at').notNull(),
  avatarShape: text('avatar_shape').notNull().default('rounded'),
  nameStyle: text('name_style').notNull().default('plain'),
  // 0.66 (old plan #16): while a temporary picture shows, the normal one waits here until avatarReturnAt.
  avatarReturnPath: text('avatar_return_path'),
  avatarReturnAt: integer('avatar_return_at'),
});
export const sessions = sqliteTable('sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: integer('expires_at').notNull(),
  createdAt: integer('created_at').notNull(),
  // Day 2 #7: "Orbit app on Windows", "Chrome on Android" … and when this sign-in was last used.
  device: text('device').notNull().default(''),
  lastSeenAt: integer('last_seen_at'),
});
export const registrationInvites = sqliteTable('registration_invites', {
  tokenHash: text('token_hash').primaryKey(),
  createdAt: integer('created_at').notNull(),
  expiresAt: integer('expires_at').notNull(),
  consumedAt: integer('consumed_at'),
  consumedBy: text('consumed_by').references(() => users.id, { onDelete: 'set null' }),
});
export const userSettings = sqliteTable('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  theme: text('theme', { enum: ['midnight', 'aurora', 'light'] })
    .notNull()
    .default('midnight'),
  accentColor: text('accent_color'),
  reduceMotion: integer('reduce_motion', { mode: 'boolean' }).notNull().default(false),
  notifications: integer('notifications', { mode: 'boolean' }).notNull().default(true),
});
export const servers = sqliteTable('servers', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  ownerId: text('owner_id')
    .notNull()
    .references(() => users.id),
  // 0.65 (Day 1): the server's picture, shown in the server bar (an attachment id, like a group picture).
  iconPath: text('icon_path'),
  createdAt: integer('created_at').notNull(),
});
export const channels = sqliteTable('channels', {
  id: text('id').primaryKey(),
  serverId: text('server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  type: text('type', { enum: ['text', 'voice'] }).notNull(),
  category: text('category').notNull().default('GENERAL'),
  topic: text('topic').notNull().default(''),
  position: integer('position').notNull().default(0),
  createdAt: integer('created_at').notNull(),
});
export const serverMembers = sqliteTable(
  'server_members',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'admin', 'member'] })
      .notNull()
      .default('member'),
    joinedAt: integer('joined_at').notNull(),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.userId] })],
);
export const serverInvites = sqliteTable('server_invites', {
  code: text('code').primaryKey(),
  serverId: text('server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  createdBy: text('created_by')
    .notNull()
    .references(() => users.id),
  expiresAt: integer('expires_at').notNull(),
  maxUses: integer('max_uses').notNull(),
  uses: integer('uses').notNull().default(0),
});
export const userReads = sqliteTable(
  'user_reads',
  {
    scopeType: text('scope_type').notNull(),
    scopeId: text('scope_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lastRead: integer('last_read').notNull(),
  },
  (table) => [primaryKey({ columns: [table.scopeType, table.scopeId, table.userId] })],
);
export const serverRoles = sqliteTable('server_roles', {
  id: text('id').primaryKey(),
  serverId: text('server_id')
    .notNull()
    .references(() => servers.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  position: integer('position').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  tempRooms: integer('temp_rooms', { mode: 'boolean' }).notNull().default(false),
  color: text('color'),
  hoist: integer('hoist', { mode: 'boolean' }).notNull().default(false),
  mentionable: integer('mentionable', { mode: 'boolean' }).notNull().default(false),
  // 0.81 (release): "Can make events".
  events: integer('events', { mode: 'boolean' }).notNull().default(false),
});
export const serverRoleMembers = sqliteTable(
  'server_role_members',
  {
    roleId: text('role_id')
      .notNull()
      .references(() => serverRoles.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.roleId, table.userId] })],
);
export const channelPermissions = sqliteTable(
  'channel_overrides',
  {
    channelId: text('channel_id')
      .notNull()
      .references(() => channels.id, { onDelete: 'cascade' }),
    subjectType: text('subject_type', { enum: ['everyone', 'role', 'member'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    view: integer('view').notNull().default(-1),
    send: integer('send').notNull().default(-1),
    joinVoice: integer('join_voice').notNull().default(-1),
  },
  (table) => [primaryKey({ columns: [table.channelId, table.subjectType, table.subjectId] })],
);
export const categoryPermissions = sqliteTable(
  'category_overrides',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    category: text('category').notNull(),
    subjectType: text('subject_type', { enum: ['everyone', 'role', 'member'] }).notNull(),
    subjectId: text('subject_id').notNull(),
    view: integer('view').notNull().default(-1),
    send: integer('send').notNull().default(-1),
    joinVoice: integer('join_voice').notNull().default(-1),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.category, table.subjectType, table.subjectId] })],
);
export const serverBans = sqliteTable(
  'server_bans',
  {
    serverId: text('server_id')
      .notNull()
      .references(() => servers.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    actorId: text('actor_id')
      .notNull()
      .references(() => users.id),
    reason: text('reason').notNull().default(''),
    createdAt: integer('created_at').notNull(),
    /** 0.51: when a timed ban ends; null = until someone removes it. */
    expiresAt: integer('expires_at'),
  },
  (table) => [primaryKey({ columns: [table.serverId, table.userId] })],
);
export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  scopeType: text('scope_type', { enum: ['channel', 'conversation'] }).notNull(),
  scopeId: text('scope_id').notNull(),
  threadRootId: text('thread_root_id').references((): AnySQLiteColumn => messages.id),
  authorId: text('author_id')
    .notNull()
    .references(() => users.id),
  body: text('body').notNull().default(''),
  replyTo: text('reply_to').references((): AnySQLiteColumn => messages.id),
  forwardedFrom: text('forwarded_from').references((): AnySQLiteColumn => messages.id),
  clientNonce: text('client_nonce'),
  createdAt: integer('created_at').notNull(),
  editedAt: integer('edited_at'),
  deletedAt: integer('deleted_at'),
  kind: text('kind', { enum: ['text', 'call'] })
    .notNull()
    .default('text'),
});
export const messageScopeHeads = sqliteTable(
  'message_scope_heads',
  {
    scopeType: text('scope_type', { enum: ['channel', 'conversation'] }).notNull(),
    scopeId: text('scope_id').notNull(),
    revision: integer('revision').notNull().default(0),
    discardedBefore: integer('discarded_before').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.scopeType, table.scopeId] })],
);
export const messageChanges = sqliteTable(
  'message_changes',
  {
    scopeType: text('scope_type', { enum: ['channel', 'conversation'] }).notNull(),
    scopeId: text('scope_id').notNull(),
    revision: integer('revision').notNull(),
    messageId: text('message_id').notNull(),
    threadRootId: text('thread_root_id'),
  },
  (table) => [primaryKey({ columns: [table.scopeType, table.scopeId, table.revision] })],
);
export const reactions = sqliteTable(
  'reactions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    emoji: text('emoji').notNull(),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.userId, table.emoji] })],
);
export const pins = sqliteTable('pins', {
  messageId: text('message_id')
    .primaryKey()
    .references(() => messages.id, { onDelete: 'cascade' }),
  pinnedBy: text('pinned_by')
    .notNull()
    .references(() => users.id),
  pinnedAt: integer('pinned_at').notNull(),
});
export const conversations = sqliteTable('conversations', {
  id: text('id').primaryKey(),
  name: text('name'),
  kind: text('kind', { enum: ['dm', 'group'] }).notNull(),
  createdAt: integer('created_at').notNull(),
  ownerId: text('owner_id'),
  iconPath: text('icon_path'),
});
export const blocks = sqliteTable(
  'blocks',
  {
    blockerId: text('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: text('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.blockerId, table.blockedId] })],
);
export const callInvitationRecords = sqliteTable(
  'call_invitation_records',
  {
    invitationId: text('invitation_id').notNull(),
    recipientId: text('recipient_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    callerId: text('caller_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    video: integer('video').notNull(),
    sentAt: integer('sent_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    status: text('status', { enum: ['pending', 'accepted', 'declined', 'missed', 'cancelled'] }).notNull(),
    resolvedAt: integer('resolved_at'),
    recipientOnline: integer('recipient_online').notNull().default(1),
  },
  (table) => [primaryKey({ columns: [table.invitationId, table.recipientId] })],
);
// One row per direct or group conversation call; at most one open (ended_at NULL) per conversation.
export const conversationCalls = sqliteTable('conversation_calls', {
  id: text('id').primaryKey(),
  conversationId: text('conversation_id')
    .notNull()
    .references(() => conversations.id, { onDelete: 'cascade' }),
  messageId: text('message_id')
    .notNull()
    .unique()
    .references(() => messages.id, { onDelete: 'cascade' }),
  video: integer('video').notNull().default(0),
  startedAt: integer('started_at').notNull(),
  lastActiveAt: integer('last_active_at').notNull(),
  endedAt: integer('ended_at'),
});
export const conversationMembers = sqliteTable(
  'conversation_members',
  {
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    muted: integer('muted').notNull().default(0),
    hidden: integer('hidden').notNull().default(0),
    lastRead: integer('last_read').notNull().default(0),
    manualUnread: integer('manual_unread').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.conversationId, table.userId] })],
);
export const messageReceipts = sqliteTable(
  'message_receipts',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deliveredAt: integer('delivered_at'),
    readAt: integer('read_at'),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.userId] })],
);
export const messageMentions = sqliteTable(
  'message_mentions',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    startOffset: integer('start_offset').notNull(),
    endOffset: integer('end_offset').notNull(),
    kind: text('kind', { enum: ['user', 'channel'] }).notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'cascade' }),
    channelId: text('channel_id'),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.startOffset] })],
);
export const mentionAlerts = sqliteTable(
  'mention_alerts',
  {
    messageId: text('message_id')
      .notNull()
      .references(() => messages.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: integer('created_at').notNull(),
    readAt: integer('read_at'),
  },
  (table) => [primaryKey({ columns: [table.messageId, table.userId] })],
);
