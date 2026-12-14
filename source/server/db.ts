import { installAuditFunctions } from './auditContext.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrations } from './migrations.js';
import { backupDatabase } from './backups.js';
export * from './schema.js';

export async function openDatabase(dataDir: string) {
  mkdirSync(dataDir, { recursive: true });
  // A computed specifier keeps modern node:sqlite intact in the server bundle.
  const sqliteModule = 'node:' + 'sqlite';
  const { DatabaseSync } = (await import(sqliteModule)) as typeof import('node:sqlite');
  const sqlite = new DatabaseSync(join(dataDir, 'nexus.db'));
  try {
    installAuditFunctions(sqlite);
    sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
    sqlite.exec(
      'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)',
    );
    // Day 2 #4: a copy before the database is upgraded (not for a new one). Without room for it, the upgrade still runs.
    const applied = (sqlite.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number }).n;
    if (applied > 0 && applied < migrations.length)
      await backupDatabase(sqlite, dataDir, true).catch((error: unknown) =>
        console.warn('No database backup before the upgrade:', error instanceof Error ? error.message : error),
      );
    migrations.forEach((migration, index) => {
      const version = index + 1;
      const exists = sqlite.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(version);
      if (exists) return;
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        sqlite.exec(migration);
        sqlite
          .prepare('INSERT INTO schema_migrations (version,applied_at) VALUES (?,?)')
          .run(version, Date.now());
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    });
    return { sqlite, orm: drizzle({ client: sqlite }), close: () => sqlite.close() };
  } catch (error) {
    // Initialization must not retain a Windows file handle after failure.
    try {
      sqlite.close();
    } catch {
      /* Preserve the initialization error. */
    }
    throw error;
  }
}

export type NexusDatabase = Awaited<ReturnType<typeof openDatabase>>;
