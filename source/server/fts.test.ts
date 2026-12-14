import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './db';
import { migrations } from './migrations';
import { removeTestTempDirectory } from '../tests/safeCleanup';

test('FTS migration backfills existing messages and tracks inserts, edits, and deletes', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-fts-'));
  const userId = randomUUID();
  const scopeId = randomUUID();
  const legacyId = randomUUID();
  const replyId = randomUUID();
  const freshId = randomUUID();
  try {
    const legacy = new DatabaseSync(join(dataDir, 'nexus.db'));
    legacy.exec('PRAGMA foreign_keys = ON');
    legacy.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    // Recreate the schema before FTS so opening the current database must
    // backfill existing messages, even when newer migrations are appended.
    const ftsMigrationIndex = migrations.findIndex((migration) =>
      migration.includes('CREATE VIRTUAL TABLE message_text_fts'),
    );
    expect(ftsMigrationIndex).toBeGreaterThan(0);
    migrations.slice(0, ftsMigrationIndex).forEach((migration, index) => {
      legacy.exec(migration);
      legacy.prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)').run(index + 1, 1);
    });
    legacy
      .prepare('INSERT INTO users (id,username,display_name,password_hash,created_at) VALUES (?,?,?,?,?)')
      .run(userId, 'ftsmigration', 'FTS migration', 'unused', 1);
    const insert = legacy.prepare(
      "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at,thread_root_id) VALUES (?,'conversation',?,?,?,?,?)",
    );
    insert.run(legacyId, scopeId, userId, 'legacy alpha', 1, null);
    insert.run(replyId, scopeId, userId, 'reply alpha', 2, legacyId);
    legacy.close();

    const { sqlite } = await openDatabase(dataDir);
    const matched = (term: string) =>
      sqlite
        .prepare(
          'SELECT m.id FROM message_text_fts f JOIN messages m ON m.rowid=f.rowid WHERE f.body LIKE ? ORDER BY m.created_at',
        )
        .all(`%${term}%`)
        .map((row) => row.id);
    expect(matched('alpha')).toEqual([legacyId, replyId]);
    const searchPlan = sqlite
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM messages WHERE scope_type=? AND scope_id=? AND deleted_at IS NULL AND body LIKE ? ESCAPE '\\' AND rowid IN (SELECT rowid FROM message_text_fts WHERE body LIKE ?) ORDER BY created_at DESC,id DESC LIMIT 50",
      )
      .all('conversation', scopeId, '%alpha%', '%alpha%');
    expect(searchPlan.some((row) => String(row.detail).includes('VIRTUAL TABLE INDEX 0:L0'))).toBe(true);
    expect(sqlite.prepare('SELECT max(version) AS version FROM schema_migrations').get()).toMatchObject({
      version: migrations.length,
    });

    sqlite
      .prepare(
        "INSERT INTO messages (id,scope_type,scope_id,author_id,body,created_at) VALUES (?,'conversation',?,?,?,?)",
      )
      .run(freshId, scopeId, userId, 'fresh bravo', 3);
    expect(matched('bravo')).toEqual([freshId]);
    sqlite.prepare('UPDATE messages SET body=? WHERE id=?').run('edited charlie', legacyId);
    expect(matched('legacy')).toEqual([]);
    expect(matched('charlie')).toEqual([legacyId]);
    sqlite.prepare("UPDATE messages SET body='',deleted_at=? WHERE id=?").run(4, legacyId);
    expect(matched('charlie')).toEqual([]);
    sqlite.prepare('DELETE FROM messages WHERE id=?').run(freshId);
    expect(matched('bravo')).toEqual([]);
    sqlite.close();
  } finally {
    removeTestTempDirectory(dataDir);
  }
});
