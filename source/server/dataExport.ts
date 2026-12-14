// 0.81 (release): Settings → Account → Download my data — what this host keeps about the person asking, as JSON.
// Never a password, recovery or two-step secret, a sign-in token, or anyone else's private data. No message text
// either: encrypted chats are readable only on devices, so the file says when and where you wrote, not what.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { User } from '../shared/types.js';
import type { NexusDatabase } from './db.js';
import { twoStepStore } from './twoStep.js';

const EVERY_MS = 10 * 60_000;
type Person = { id: string; username: string; displayName: string };
type Row = Record<string, unknown>;
// Chats hidden behind a PIN stay out, as they do from the app until the PIN is typed (?1: the person's id).
const HIDDEN = `SELECT h.conversation_id FROM conversation_members h JOIN user_settings s ON s.user_id=h.user_id
  WHERE h.user_id=?1 AND h.hidden=1 AND s.hidden_pin_hash IS NOT NULL`;

function failure(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}

export function registerDataExport(
  app: FastifyInstance,
  database: NexusDatabase,
  options: { user: (request: FastifyRequest) => string; profile: (userId: string) => User },
) {
  const sql = database.sqlite;
  const all = (text: string) => {
    const statement = sql.prepare(text);
    return (...values: (string | number)[]) => statement.all(...values) as Row[];
  };
  const personRead = sql.prepare('SELECT id, username, display_name AS displayName FROM users WHERE id=?');
  const person = (id: unknown) => (personRead.get(String(id)) as Person | undefined) ?? { id: String(id) };
  const birthday = sql.prepare('SELECT day, month FROM birthdays WHERE user_id=?');
  const settings = sql.prepare(
    `SELECT theme, accent_color AS accentColor, reduce_motion AS reduceMotion, notifications,
       read_receipts AS readReceipts FROM user_settings WHERE user_id=?`,
  );
  const receiptsHidden = all('SELECT hidden_from_id AS id FROM receipt_privacy WHERE user_id=?');
  const friendships = all(
    `SELECT CASE WHEN user_a=?1 THEN user_b ELSE user_a END AS id, requester_id AS requesterId, status,
       created_at AS createdAt, accepted_at AS acceptedAt FROM friendships WHERE user_a=?1 OR user_b=?1`,
  );
  const nicknames = all('SELECT target_id AS id, nickname FROM friend_nicknames WHERE user_id=?');
  const blocks = all('SELECT blocked_id AS id FROM blocks WHERE blocker_id=?');
  const servers = all(
    `SELECT s.id, s.name, s.owner_id=?1 AS owner, m.role, m.joined_at AS joinedAt
     FROM server_members m JOIN servers s ON s.id=m.server_id WHERE m.user_id=?1 ORDER BY m.joined_at`,
  );
  const roles = all(
    `SELECT r.server_id AS serverId, r.name FROM server_role_members rm JOIN server_roles r ON r.id=rm.role_id
     WHERE rm.user_id=?`,
  );
  const notes = all(
    'SELECT target_id AS id, note, updated_at AS updatedAt FROM person_notes WHERE user_id=?',
  );
  const scheduled = all(
    `SELECT id, scope_type AS chatType, scope_id AS chatId, send_at AS sendAt, created_at AS createdAt
     FROM scheduled_messages WHERE user_id=?1 AND NOT (scope_type='conversation' AND scope_id IN (${HIDDEN}))
     ORDER BY send_at`,
  );
  const devices = all(
    `SELECT device, created_at AS signedInAt, last_seen_at AS lastUsedAt, expires_at AS expiresAt
     FROM sessions WHERE user_id=? AND expires_at>? ORDER BY created_at DESC`,
  );
  const conversations = all(
    `SELECT c.id, c.kind FROM conversation_members m JOIN conversations c ON c.id=m.conversation_id
     WHERE m.user_id=?1 AND m.conversation_id NOT IN (${HIDDEN})`,
  );
  // What you wrote yourself: not a bot's post or a group's "renamed" line kept under your name.
  const written = all(
    `SELECT m.id, m.scope_type AS chatType, m.scope_id AS chatId, ch.server_id AS serverId,
       m.created_at AS sentAt, m.edited_at AS editedAt
     FROM messages m LEFT JOIN channels ch ON m.scope_type='channel' AND ch.id=m.scope_id
     WHERE m.author_id=?1 AND m.deleted_at IS NULL
       AND m.id NOT IN (SELECT message_id FROM bot_posts) AND m.id NOT IN (SELECT message_id FROM message_events)
       AND NOT (m.scope_type='conversation' AND m.scope_id IN (${HIDDEN}))
     ORDER BY m.created_at`,
  );
  const twoStep = twoStepStore(database);
  const lastExport = new Map<string, number>();

  const chatsOf = (userId: string) => {
    const chats = new Map<string, Row & { messages: Row[] }>();
    for (const { id, kind } of conversations(userId))
      chats.set(`conversation:${id}`, { type: 'conversation', id, kind, messages: [] });
    for (const { id, chatType, chatId, serverId, sentAt, editedAt } of written(userId)) {
      const key = `${chatType}:${chatId}`;
      const chat = chats.get(key) ?? {
        type: chatType,
        id: chatId,
        ...(serverId ? { serverId } : {}),
        messages: [],
      };
      chat.messages.push({ id, sentAt, ...(editedAt ? { editedAt } : {}) });
      chats.set(key, chat);
    }
    return [...chats.values()].map(({ messages, ...chat }) => ({
      ...chat,
      messagesYouWrote: messages.length,
      messages,
    }));
  };

  app.post('/api/account/export', async (request, reply) => {
    const userId = options.user(request);
    const now = Date.now();
    const since = now - (lastExport.get(userId) ?? 0);
    if (since < EVERY_MS)
      failure(
        429,
        `You can download your data once every 10 minutes. Try again in ${Math.ceil((EVERY_MS - since) / 60_000)} min.`,
      );
    lastExport.set(userId, now);
    const nicknameOf = new Map(nicknames(userId).map((row) => [row.id, row.nickname]));
    const roleNames = roles(userId);
    reply.header('Cache-Control', 'no-store');
    return {
      orbitDataExport: 1,
      exportedAt: new Date(now).toISOString(),
      about: [
        'Everything this Orbit server keeps about your account. Times are milliseconds since 1 January 1970 (UTC).',
        'Message text is not in this file. Encrypted chats can be read only on your own devices, so the server lists when and where you wrote, not what.',
        'Passwords, recovery and two-step secrets, sign-in tokens and other people’s private data are never included.',
        'Chats you hid behind a PIN are not listed.',
      ],
      account: {
        ...options.profile(userId),
        birthday: birthday.get(userId) ?? null,
        twoStepSignIn: twoStep.on(userId),
      },
      settings: {
        ...settings.get(userId),
        receiptsHiddenFrom: receiptsHidden(userId).map((row) => person(row.id)),
      },
      friends: friendships(userId).map((row) => ({
        ...person(row.id),
        state:
          row.status === 'accepted'
            ? 'friends'
            : row.requesterId === userId
              ? 'request sent'
              : 'request received',
        since: row.acceptedAt ?? row.createdAt,
        ...(nicknameOf.has(row.id) ? { nickname: nicknameOf.get(row.id) } : {}),
      })),
      blocked: blocks(userId).map((row) => person(row.id)),
      servers: servers(userId).map((row) => ({
        ...row,
        owner: !!row.owner,
        roles: roleNames.filter((role) => role.serverId === row.id).map((role) => role.name),
      })),
      privateNotes: notes(userId).map(({ id, ...row }) => ({ about: person(id), ...row })),
      scheduledMessages: scheduled(userId),
      signedInDevices: devices(userId, now),
      chats: chatsOf(userId),
    };
  });
}
