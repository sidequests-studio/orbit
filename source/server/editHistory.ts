import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';
import type { StoredMessage } from './persistence/messageRepository.js';

// 0.81 (release): edit history. An edit keeps the version it replaces — its sealed envelope (the host can't open it)
// or, for a readable message, its text — with when that version was written. The last 20 per message; they go when
// the message is deleted (the trigger) or removed (the cascade). No unique key on an envelope or its nonce: every
// version of a message carries the message's own nonce (edits are sealed with it), beside the current one.
export const EDIT_HISTORY_MIGRATION = `
  CREATE TABLE message_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    envelope TEXT,
    written_at INTEGER NOT NULL
  );
  CREATE INDEX message_versions_message_idx ON message_versions(message_id, id);
  CREATE TRIGGER message_versions_gone AFTER UPDATE OF deleted_at ON messages
    WHEN new.deleted_at IS NOT NULL BEGIN
      DELETE FROM message_versions WHERE message_id = new.id;
    END;`;

export const MAX_VERSIONS = 20;

type Options = {
  user: (request: FastifyRequest) => string;
  /** The message, if this person can read it now (otherwise it throws, like reading the chat would). */
  readable: (userId: string, messageId: string) => StoredMessage;
};

export function registerEditHistory(app: FastifyInstance, database: NexusDatabase, options: Options) {
  const sql = database.sqlite;
  const versionWrite = sql.prepare(
    'INSERT INTO message_versions (message_id, body, envelope, written_at) VALUES (?, ?, ?, ?)',
  );
  const versionTrim = sql.prepare(`DELETE FROM message_versions WHERE message_id=? AND id NOT IN
    (SELECT id FROM message_versions WHERE message_id=? ORDER BY id DESC LIMIT ${MAX_VERSIONS})`);
  const versionsRead = sql.prepare(
    'SELECT body, envelope, written_at FROM message_versions WHERE message_id=? ORDER BY id DESC',
  );

  // Each version looks like the message did then (author, chat and nonce), so the reader's app opens it with the
  // same checks as the message itself.
  app.get('/api/messages/:id/edits', async (request) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const m = options.readable(userId, id);
    const rows = versionsRead.all(id) as { body: string; envelope: string | null; written_at: number }[];
    return rows.map((row) => ({
      id: m.id,
      scopeId: m.scope_id,
      author: { id: m.author_id },
      clientNonce: m.client_nonce,
      body: row.envelope ? '' : row.body,
      ...(row.envelope ? { e2ee: row.envelope } : {}),
      writtenAt: row.written_at,
    }));
  });

  return {
    /** Inside an edit's transaction: keeps the version being replaced (`envelope`: its sealed form, if it had one). */
    keep(m: StoredMessage, envelope: string | null) {
      versionWrite.run(m.id, envelope ? '' : m.body, envelope, m.edited_at ?? m.created_at);
      versionTrim.run(m.id, m.id);
    },
  };
}
