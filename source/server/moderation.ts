// 0.62 (Day 1 #4, #12, #14, #21, #22): timeouts, welcome and rules, activity stats, message reports and
// who invited whom — all for owners and admins of a server.
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { cleanFilter, FILTER_LIMITS } from '../shared/messageFilter.js';
import type { ChatReport, InviteJoin, MessageReport, ServerFilter, ServerRules, ServerStats } from '../shared/types.js';
import type { NexusDatabase } from './db.js';

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const idSchema = z.string().uuid();
/** Timeout lengths an admin can pick, in minutes. */
export const TIMEOUT_MINUTES = [1, 5, 10, 60, 1440, 10080];
/** 0.81.1 (security): open reports one person may have in a server (or, for chats, with whoever runs the host), so
 * one member can't bury everyone else's reports; closing a report frees its place. */
export const MAX_OPEN_REPORTS = 20;

const auditTrigger = (table: string, type: string, actions: string[], target: string, fields: string[]) =>
  ['INSERT', 'UPDATE', 'DELETE']
    .map((operation, index) => {
      const ref = operation === 'DELETE' ? 'OLD' : 'NEW';
      const json = (r: string) => `json_object(${fields.map((field) => `'${field}',${r}.${field}`).join(',')})`;
      return `CREATE TRIGGER audit_${table}_${operation.toLowerCase()} AFTER ${operation} ON ${table} BEGIN
        INSERT INTO audit_events(server_id,actor_id,request_id,operation,action,target_type,target_id,before_json,after_json,created_at)
        SELECT ${ref}.server_id,nexus_audit_actor(),nexus_audit_request(),nexus_audit_operation(),'${type}.${actions[index]}',
          '${type}',${ref}.${target},${operation === 'INSERT' ? 'NULL' : json('OLD')},
          ${operation === 'DELETE' ? 'NULL' : json('NEW')},nexus_audit_time();
      END;`;
    })
    .join('\n');

export const moderationMigration = () => `
  CREATE TABLE member_timeouts (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    until INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(server_id, user_id)
  );
  ${auditTrigger('member_timeouts', 'timeout', ['added', 'changed', 'removed'], 'user_id', ['user_id', 'until', 'reason'])}
  CREATE TABLE message_reports (
    id TEXT PRIMARY KEY,
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE(message_id, reporter_id)
  );
  CREATE INDEX message_reports_server_idx ON message_reports(server_id, created_at);
  ${auditTrigger('message_reports', 'report', ['added', 'changed', 'removed'], 'message_id', ['message_id', 'reason'])}
  CREATE TABLE server_rules (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    welcome TEXT NOT NULL DEFAULT '',
    rules TEXT NOT NULL DEFAULT ''
  );
  ${auditTrigger('server_rules', 'rules', ['updated', 'updated', 'updated'], 'server_id', ['welcome', 'rules'])}
  CREATE TABLE rules_accepted (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    accepted_at INTEGER NOT NULL,
    PRIMARY KEY(server_id, user_id)
  );
  CREATE TABLE invite_joins (
    server_id TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    invited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY(server_id, user_id)
  );`;

/** 0.76 (Day 2 item 10): each server's word and link filter (JSON lists). */
export const filterMigration = () => `
  CREATE TABLE server_filters (
    server_id TEXT PRIMARY KEY REFERENCES servers(id) ON DELETE CASCADE,
    words TEXT NOT NULL DEFAULT '[]',
    block_links INTEGER NOT NULL DEFAULT 0,
    allowed_sites TEXT NOT NULL DEFAULT '[]'
  );
  ${auditTrigger('server_filters', 'filter', ['updated', 'updated', 'updated'], 'server_id', ['words', 'block_links', 'allowed_sites'])}`;

export function registerModeration(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    role: (userId: string, serverId: string) => string | undefined;
    channelServer: (channelId: string) => string | undefined;
    canView: (userId: string, channelId: string) => boolean;
    /** Bootstrap changed for everyone in the server (or one person). */
    changed: (serverId: string, userId?: string) => void;
    /** Lets (or stops) someone talk in the server's voice channels right now. */
    setSpeaking: (serverId: string, userId: string, speak: boolean) => void;
    /** 0.62.1 (report 6): reports from direct and group chats go to whoever runs this Orbit server. */
    inConversation?: (userId: string, conversationId: string) => boolean;
    runsServer?: (userId: string) => boolean;
    chatName?: (conversationId: string) => string;
    ownersChanged?: () => void;
  },
) {
  const sql = database.sqlite;
  const isAdmin = (userId: string, serverId: string) => ['owner', 'admin'].includes(options.role(userId, serverId) ?? '');
  const requireAdmin = (userId: string, serverId: string) => {
    if (!isAdmin(userId, serverId)) fail(403, 'Only owners and admins can do that');
  };
  const timeoutRead = sql.prepare('SELECT until FROM member_timeouts WHERE server_id=? AND user_id=? AND until>?');
  const timeoutList = sql.prepare('SELECT user_id, until FROM member_timeouts WHERE server_id=? AND until>?');
  const timeoutWrite = sql.prepare(`INSERT INTO member_timeouts (server_id, user_id, until, reason) VALUES (?, ?, ?, ?)
    ON CONFLICT(server_id, user_id) DO UPDATE SET until=excluded.until, reason=excluded.reason`);
  const timeoutDelete = sql.prepare('DELETE FROM member_timeouts WHERE server_id=? AND user_id=?');
  const rulesRead = sql.prepare('SELECT welcome, rules FROM server_rules WHERE server_id=?');
  const rulesWrite = sql.prepare(`INSERT INTO server_rules (server_id, welcome, rules) VALUES (?, ?, ?)
    ON CONFLICT(server_id) DO UPDATE SET welcome=excluded.welcome, rules=excluded.rules`);
  const filterRead = sql.prepare('SELECT words, block_links, allowed_sites FROM server_filters WHERE server_id=?');
  const filterWrite = sql.prepare(`INSERT INTO server_filters (server_id, words, block_links, allowed_sites) VALUES (?, ?, ?, ?)
    ON CONFLICT(server_id) DO UPDATE SET words=excluded.words, block_links=excluded.block_links, allowed_sites=excluded.allowed_sites`);
  const acceptedRead = sql.prepare('SELECT 1 FROM rules_accepted WHERE server_id=? AND user_id=?');
  const acceptedWrite = sql.prepare(
    'INSERT OR IGNORE INTO rules_accepted (server_id, user_id, accepted_at) VALUES (?, ?, ?)',
  );
  const inviterRead = sql.prepare('SELECT created_by FROM server_invites WHERE code=?');
  const joinWrite = sql.prepare(
    'INSERT OR IGNORE INTO invite_joins (server_id, user_id, code, invited_by, joined_at) VALUES (?, ?, ?, ?, ?)',
  );
  const joinList = sql.prepare(`SELECT j.user_id, u.display_name AS name, j.code, j.invited_by,
      i.display_name AS invited_by_name, j.joined_at
    FROM invite_joins j JOIN users u ON u.id=j.user_id LEFT JOIN users i ON i.id=j.invited_by
    WHERE j.server_id=? ORDER BY j.joined_at DESC LIMIT 200`);
  const messageRead = sql.prepare(
    "SELECT scope_id, author_id, deleted_at FROM messages WHERE id=? AND scope_type='channel'",
  );
  // 0.68.4: like chat reports, a sealed channel message is reported with the text the reporter's app showed.
  const reportWrite = sql.prepare(`INSERT OR IGNORE INTO message_reports (id, server_id, message_id, reporter_id, reason, created_at, shown_text)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const reportList = sql.prepare(`SELECT r.id, r.message_id, m.scope_id AS channel_id, c.name AS channel_name,
      m.author_id, a.display_name AS author_name, m.body, m.deleted_at, r.reporter_id,
      p.display_name AS reporter_name, r.reason, r.created_at, r.shown_text,
      EXISTS (SELECT 1 FROM message_e2ee x WHERE x.message_id=m.id) AS sealed
    FROM message_reports r JOIN messages m ON m.id=r.message_id JOIN channels c ON c.id=m.scope_id
    LEFT JOIN users a ON a.id=m.author_id LEFT JOIN users p ON p.id=r.reporter_id
    WHERE r.server_id=? ORDER BY r.created_at DESC LIMIT 100`);
  const reportCount = sql.prepare('SELECT COUNT(*) AS n FROM message_reports WHERE server_id=?');
  const openByReporter = sql.prepare(
    'SELECT COUNT(*) AS n FROM message_reports WHERE server_id=? AND reporter_id=? AND message_id<>?',
  );
  const openChatByReporter = sql.prepare('SELECT COUNT(*) AS n FROM chat_reports WHERE reporter_id=? AND message_id<>?');
  const sealedRead = sql.prepare('SELECT 1 FROM message_e2ee WHERE message_id=?');
  const chatMessageRead = sql.prepare(
    "SELECT scope_id, author_id, deleted_at FROM messages WHERE id=? AND scope_type='conversation'",
  );
  // 0.68: an encrypted message is reported with the text the reporter's app showed them (shown_text).
  const chatReportWrite = sql.prepare(`INSERT OR IGNORE INTO chat_reports (id, message_id, reporter_id, reason, created_at, shown_text)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const chatReportList = sql.prepare(`SELECT r.id, r.message_id, m.scope_id AS chat_id, m.author_id,
      a.display_name AS author_name, m.body, m.deleted_at, p.display_name AS reporter_name, r.reason, r.created_at,
      r.shown_text, EXISTS (SELECT 1 FROM message_e2ee x WHERE x.message_id=m.id) AS sealed
    FROM chat_reports r JOIN messages m ON m.id=r.message_id
    LEFT JOIN users a ON a.id=m.author_id LEFT JOIN users p ON p.id=r.reporter_id
    ORDER BY r.created_at DESC LIMIT 100`);
  const chatReportCount = sql.prepare('SELECT COUNT(*) AS n FROM chat_reports');
  const chatReportDelete = sql.prepare('DELETE FROM chat_reports WHERE id=?');
  const requireRunsServer = (userId: string) => {
    if (!options.runsServer?.(userId)) fail(403, 'Only the person who runs this server sees chat reports');
  };
  const reportDelete = sql.prepare('DELETE FROM message_reports WHERE server_id=? AND id=?');
  const statsByChannel = sql.prepare(`SELECT m.scope_id AS channel_id, c.name, COUNT(*) AS n FROM messages m
    JOIN channels c ON c.id=m.scope_id
    WHERE m.scope_type='channel' AND c.server_id=? AND m.created_at>? AND m.deleted_at IS NULL
    GROUP BY m.scope_id ORDER BY n DESC LIMIT 10`);
  const statsByHour = sql.prepare(`SELECT ((m.created_at + ?) / 3600000) % 24 AS hour, ((m.created_at + ?) / 86400000 + 4) % 7 AS day,
      COUNT(*) AS n FROM messages m JOIN channels c ON c.id=m.scope_id
    WHERE m.scope_type='channel' AND c.server_id=? AND m.created_at>? AND m.deleted_at IS NULL GROUP BY hour, day`);
  const statsPeople = sql.prepare(`SELECT COUNT(DISTINCT m.author_id) AS n FROM messages m JOIN channels c ON c.id=m.scope_id
    WHERE m.scope_type='channel' AND c.server_id=? AND m.created_at>? AND m.deleted_at IS NULL`);

  const timeoutUntil = (serverId: string, userId: string) =>
    (timeoutRead.get(serverId, userId, Date.now()) as { until: number } | undefined)?.until ?? null;
  const rules = (serverId: string) => rulesRead.get(serverId) as { welcome: string; rules: string } | undefined;
  const mustAccept = (serverId: string, userId: string) =>
    !!rules(serverId)?.rules && !isAdmin(userId, serverId) && !acceptedRead.get(serverId, userId);

  app.put('/api/servers/:id/timeouts/:userId', async (request) => {
    const actorId = options.user(request);
    const { id, userId } = z.object({ id: idSchema, userId: idSchema }).parse(request.params);
    requireAdmin(actorId, id);
    const { minutes, reason } = z
      .object({
        minutes: z.number().int().refine((value) => TIMEOUT_MINUTES.includes(value)),
        reason: z.string().trim().max(200).default(''),
      })
      .parse(request.body);
    const target = options.role(userId, id);
    if (!target) fail(404, "They're not in this server");
    if (target !== 'member' || userId === actorId) fail(403, "Owners and admins can't be timed out");
    const until = Date.now() + minutes * 60_000;
    timeoutWrite.run(id, userId, until, reason);
    options.setSpeaking(id, userId, false);
    options.changed(id);
    return { until };
  });
  app.delete('/api/servers/:id/timeouts/:userId', async (request) => {
    const actorId = options.user(request);
    const { id, userId } = z.object({ id: idSchema, userId: idSchema }).parse(request.params);
    requireAdmin(actorId, id);
    timeoutDelete.run(id, userId);
    options.setSpeaking(id, userId, true);
    options.changed(id);
    return { ok: true };
  });

  app.put('/api/servers/:id/rules', async (request) => {
    const actorId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(actorId, id);
    const body = z
      .object({ welcome: z.string().trim().max(1000), rules: z.string().trim().max(4000) })
      .parse(request.body);
    rulesWrite.run(id, body.welcome, body.rules);
    options.changed(id);
    return body;
  });
  app.put('/api/servers/:id/filter', async (request) => {
    const actorId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(actorId, id);
    const body = cleanFilter(
      z
        .object({
          words: z.array(z.string().trim().max(FILTER_LIMITS.wordLength)).max(FILTER_LIMITS.words),
          blockLinks: z.boolean(),
          allowedSites: z.array(z.string().trim().max(FILTER_LIMITS.siteLength)).max(FILTER_LIMITS.sites),
        })
        .parse(request.body),
    );
    filterWrite.run(id, JSON.stringify(body.words), body.blockLinks ? 1 : 0, JSON.stringify(body.allowedSites));
    options.changed(id);
    return body;
  });
  app.post('/api/servers/:id/rules/accept', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!options.role(userId, id)) fail(403, "You're not in this server");
    // 0.81.1 (security): a voice call keeps someone to listening until they accept, so accepting lets them speak (only
    // the first time, so repeating it can't flood the call server).
    const gated = mustAccept(id, userId);
    acceptedWrite.run(id, userId, Date.now());
    if (gated) options.setSpeaking(id, userId, true);
    options.changed(id, userId);
    return { ok: true };
  });

  // 0.81.1 (security): reports are rate-limited (per account) and capped per reporter; see MAX_OPEN_REPORTS.
  app.post('/api/messages/:id/report', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { reason, shownText } = z
      .object({ reason: z.string().trim().max(300).default(''), shownText: z.string().max(4000).optional() })
      .parse(request.body ?? {});
    type Row = { scope_id: string; author_id: string; deleted_at: number | null };
    const tooMany = (statement: typeof openByReporter, ...keys: string[]) => {
      if ((statement.get(...keys, id) as { n: number }).n >= MAX_OPEN_REPORTS)
        fail(429, 'You have too many open reports here. Wait for them to be dealt with.');
    };
    // 0.81.1 (security): only a sealed message's report needs the text the reporter's app showed; a readable one
    // shows its own body, so nothing else is stored.
    const shown = sealedRead.get(id) ? (shownText ?? null) : null;
    // 0.62.1 (report 6): a direct or group chat message goes to whoever runs this Orbit server.
    const chat = chatMessageRead.get(id) as Row | undefined;
    if (chat && options.inConversation) {
      if (chat.deleted_at || !options.inConversation(userId, chat.scope_id)) fail(404, 'Message not found');
      if (chat.author_id === userId) fail(400, "You can't report your own message");
      tooMany(openChatByReporter, userId);
      chatReportWrite.run(randomUUID(), id, userId, reason, Date.now(), shown);
      options.ownersChanged?.();
      return { ok: true };
    }
    const row = messageRead.get(id) as Row | undefined;
    const serverId = row ? options.channelServer(row.scope_id) : undefined;
    if (!row || !serverId || row.deleted_at || !options.canView(userId, row.scope_id)) fail(404, 'Message not found');
    if (row!.author_id === userId) fail(400, "You can't report your own message");
    tooMany(openByReporter, serverId!, userId);
    reportWrite.run(randomUUID(), serverId!, id, userId, reason, Date.now(), shown);
    options.changed(serverId!);
    return { ok: true };
  });
  app.get('/api/servers/:id/reports', async (request): Promise<MessageReport[]> => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    return (reportList.all(id) as Record<string, string | number | null>[]).map((row) => ({
      id: String(row.id),
      messageId: String(row.message_id),
      channelId: String(row.channel_id),
      channelName: String(row.channel_name),
      authorId: String(row.author_id),
      authorName: String(row.author_name ?? 'Deleted account'),
      body: row.deleted_at ? '' : row.sealed ? String(row.shown_text ?? '') : String(row.body),
      deleted: !!row.deleted_at,
      // 0.68.4: an encrypted channel message — the host can't read it, so this is the reporter's word.
      ...(row.sealed ? { shownByReporter: true } : {}),
      reporterName: String(row.reporter_name ?? 'Deleted account'),
      reason: String(row.reason),
      createdAt: Number(row.created_at),
    }));
  });
  app.delete('/api/servers/:id/reports/:reportId', async (request) => {
    const userId = options.user(request);
    const { id, reportId } = z.object({ id: idSchema, reportId: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    reportDelete.run(id, reportId);
    options.changed(id);
    return { ok: true };
  });

  app.get('/api/chat-reports', async (request): Promise<ChatReport[]> => {
    requireRunsServer(options.user(request));
    return (chatReportList.all() as Record<string, string | number | null>[]).map((row) => ({
      id: String(row.id),
      messageId: String(row.message_id),
      chatId: String(row.chat_id),
      chatName: options.chatName?.(String(row.chat_id)) ?? 'A chat',
      authorId: String(row.author_id),
      authorName: String(row.author_name ?? 'Deleted account'),
      body: row.deleted_at ? '' : row.sealed ? String(row.shown_text ?? '') : String(row.body),
      deleted: !!row.deleted_at,
      ...(row.sealed ? { shownByReporter: true } : {}),
      reporterName: String(row.reporter_name ?? 'Deleted account'),
      reason: String(row.reason),
      createdAt: Number(row.created_at),
    }));
  });
  app.delete('/api/chat-reports/:reportId', async (request) => {
    requireRunsServer(options.user(request));
    const { reportId } = z.object({ reportId: idSchema }).parse(request.params);
    chatReportDelete.run(reportId);
    options.ownersChanged?.();
    return { ok: true };
  });

  app.get('/api/servers/:id/invite-joins', async (request): Promise<InviteJoin[]> => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    return (joinList.all(id) as Record<string, string | number | null>[]).map((row) => ({
      userId: String(row.user_id),
      name: String(row.name),
      code: String(row.code),
      invitedBy: row.invited_by ? String(row.invited_by) : null,
      invitedByName: row.invited_by_name ? String(row.invited_by_name) : null,
      joinedAt: Number(row.joined_at),
    }));
  });

  app.get('/api/servers/:id/stats', async (request): Promise<ServerStats> => {
    const userId = options.user(request);
    const { id } = z.object({ id: idSchema }).parse(request.params);
    requireAdmin(userId, id);
    // The viewer's clock offset (minutes east of UTC), so busy hours are in their own time.
    const { offset } = z.object({ offset: z.coerce.number().int().min(-840).max(840).default(0) }).parse(request.query);
    const since = Date.now() - 30 * 86_400_000;
    const shift = offset * 60_000;
    const hours = Array<number>(24).fill(0);
    const days = Array<number>(7).fill(0);
    for (const row of statsByHour.all(shift, shift, id, since) as { hour: number; day: number; n: number }[]) {
      hours[row.hour] += row.n;
      days[row.day] += row.n;
    }
    return {
      days: 30,
      messages: hours.reduce((sum, n) => sum + n, 0),
      people: (statsPeople.get(id, since) as { n: number }).n,
      channels: (statsByChannel.all(id, since) as { channel_id: string; name: string; n: number }[]).map((row) => ({
        id: row.channel_id,
        name: row.name,
        messages: row.n,
      })),
      hours,
      weekdays: days,
    };
  });

  const shownTextForget = [
    sql.prepare('UPDATE message_reports SET shown_text=NULL WHERE message_id=?'),
    sql.prepare('UPDATE chat_reports SET shown_text=NULL WHERE message_id=?'),
  ];
  return {
    /** 0.68.5: a deleted message's reported text (what the reporter's app showed) doesn't outlive it. */
    forgetShownText(messageId: string) {
      for (const statement of shownTextForget) statement.run(messageId);
    },
    /** Why this person can't post in the server right now, or null. */
    postRefusal(userId: string, serverId: string) {
      const until = timeoutUntil(serverId, userId);
      if (until) return `You're timed out until ${new Date(until).toUTCString()}`;
      if (mustAccept(serverId, userId)) return 'Accept the server rules first';
      return null;
    },
    /** 0.62.1: open reports from direct and group chats (for whoever runs the server). */
    chatReports: () => (chatReportCount.get() as { n: number }).n,
    /** The bootstrap parts: your timeout and the rules (and, for admins, everyone's timeouts and open reports). */
    serverView(serverId: string, userId: string) {
      const shown = rules(serverId);
      const view: {
        timeoutUntil?: number;
        rules?: ServerRules;
        timeouts?: Record<string, number>;
        reports?: number;
        filter?: ServerFilter;
      } = {};
      const filter = filterRead.get(serverId) as { words: string; block_links: number; allowed_sites: string } | undefined;
      const words = filter ? (JSON.parse(filter.words) as string[]) : [];
      if (filter && (words.length || filter.block_links))
        view.filter = { words, blockLinks: !!filter.block_links, allowedSites: JSON.parse(filter.allowed_sites) as string[] };
      const until = timeoutUntil(serverId, userId);
      if (until) view.timeoutUntil = until;
      if (shown && (shown.rules || shown.welcome))
        view.rules = { ...shown, mustAccept: mustAccept(serverId, userId) };
      if (isAdmin(userId, serverId)) {
        view.timeouts = Object.fromEntries(
          (timeoutList.all(serverId, Date.now()) as { user_id: string; until: number }[]).map((row) => [
            row.user_id,
            row.until,
          ]),
        );
        view.reports = (reportCount.get(serverId) as { n: number }).n;
      }
      return view;
    },
    /** Who made the invite (read before it is used, as a used-up invite can go away). */
    inviter: (code: string) => (inviterRead.get(code) as { created_by: string | null } | undefined)?.created_by ?? null,
    recordJoin: (serverId: string, userId: string, code: string, inviter: string | null) =>
      joinWrite.run(serverId, userId, code, inviter, Date.now()),
  };
}
