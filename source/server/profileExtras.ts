import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { NexusDatabase } from './db.js';

/**
 * 0.81 (Day 1, gap day): on someone's profile card — the servers and friends you both have, and a private note
 * about them that only its writer ever reads.
 */
export const NOTE_MAX = 256;
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export function registerProfileExtras(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    exists: (userId: string) => boolean;
    friendIds: (userId: string) => string[];
    /** One of the two blocked the other. */
    blockedBetween: (userId: string, otherId: string) => boolean;
  },
) {
  const sql = database.sqlite;
  const person = (request: FastifyRequest) => {
    const userId = options.user(request);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (!options.exists(id)) fail(404, 'User not found');
    return { userId, id };
  };

  const sharedServers = sql.prepare(
    `SELECT a.server_id AS id FROM server_members a
     JOIN server_members b ON b.server_id=a.server_id AND b.user_id=?
     JOIN servers s ON s.id=a.server_id
     WHERE a.user_id=? ORDER BY s.name COLLATE NOCASE`,
  );
  app.get('/api/users/:id/mutuals', async (request) => {
    const { userId, id } = person(request);
    // A block either way shares nothing, like the rest of the profile.
    if (options.blockedBetween(userId, id)) return { serverIds: [], friendIds: [] };
    const theirs = new Set(options.friendIds(id));
    return {
      serverIds: (sharedServers.all(id, userId) as { id: string }[]).map((row) => row.id),
      friendIds: options.friendIds(userId).filter((friendId) => theirs.has(friendId)),
    };
  });

  // Always read and written as (writer, them): nobody else's note is ever reachable.
  const noteRead = sql.prepare('SELECT note FROM person_notes WHERE user_id=? AND target_id=?');
  const noteWrite = sql.prepare(
    `INSERT INTO person_notes (user_id, target_id, note, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, target_id) DO UPDATE SET note=excluded.note, updated_at=excluded.updated_at`,
  );
  const noteDelete = sql.prepare('DELETE FROM person_notes WHERE user_id=? AND target_id=?');
  app.get('/api/users/:id/note', async (request) => {
    const { userId, id } = person(request);
    return { note: (noteRead.get(userId, id) as { note: string } | undefined)?.note ?? '' };
  });
  app.put('/api/users/:id/note', async (request) => {
    const { userId, id } = person(request);
    const { note } = z
      .object({ note: z.string().max(NOTE_MAX) })
      .strict()
      .parse(request.body);
    if (!note.trim()) {
      noteDelete.run(userId, id);
      return { note: '' };
    }
    noteWrite.run(userId, id, note, Date.now());
    return { note };
  });
}
