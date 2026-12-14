// Day 2 #4: automatic database backups (server/backups.ts).
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';
import { backupDatabase, listBackups } from './backups';
import { openDatabase } from './db';
import { createNexusServer } from './index';
import { migrations } from './migrations';

const tables = (file: string) => {
  const db = new DatabaseSync(file);
  try {
    return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (row) => row.name,
    );
  } finally {
    db.close();
  }
};

test('whoever runs the server makes, lists and downloads a backup that opens; nobody else can', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-backups-'));
  const server = await createNexusServer({ dataDir, port: 0, owners: ['bk_boss'] });
  try {
    const register = async (username: string) => {
      const response = await server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { host: 'localhost' },
        payload: { username, displayName: username, password: 'test-password-123' },
      });
      return response.headers['set-cookie']!.toString().split(';')[0];
    };
    const [boss, amy] = [await register('bk_boss'), await register('bk_amy')];
    const call = (cookie: string, method: 'GET' | 'POST', url: string) =>
      server.app.inject({ method, url, headers: { host: 'localhost', cookie, origin: 'http://localhost' } });

    const boot = (await call(boss, 'GET', '/api/bootstrap')).json();
    expect(boot.features).toContain('db-backups');
    expect((await call(boss, 'GET', '/api/db-backups')).json()).toEqual({ backups: [] });
    expect((await call(amy, 'GET', '/api/db-backups')).statusCode).toBe(403);
    expect((await call(amy, 'POST', '/api/db-backups')).statusCode).toBe(403);

    const made = await call(boss, 'POST', '/api/db-backups');
    expect(made.statusCode).toBe(200);
    const { name, size, beforeUpdate } = made.json();
    expect(name).toMatch(/^nexus-.*Z\.db$/);
    expect(beforeUpdate).toBe(false);
    expect((await call(boss, 'GET', '/api/db-backups')).json().backups).toHaveLength(1);

    expect((await call(amy, 'GET', `/api/db-backups/${name}`)).statusCode).toBe(403);
    expect((await call(boss, 'GET', '/api/db-backups/..%2Fnexus.db')).statusCode).toBe(404);
    expect((await call(boss, 'GET', '/api/db-backups/nexus.db')).statusCode).toBe(404);
    const download = await call(boss, 'GET', `/api/db-backups/${name}`);
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-disposition']).toBe(`attachment; filename="${name}"`);
    expect(download.rawPayload.length).toBe(size);
    const copy = join(dataDir, 'downloaded.db');
    writeFileSync(copy, download.rawPayload);
    const db = new DatabaseSync(copy);
    try {
      const people = db.prepare('SELECT username FROM users ORDER BY username').all() as { username: string }[];
      expect(people.map((row) => row.username)).toEqual(['bk_amy', 'bk_boss']);
    } finally {
      db.close();
    }
  } finally {
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});

test('keeps the newest 7, and copies the database before an upgrade (not a new one)', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-backups-keep-'));
  const extra = 'CREATE TABLE backup_test_extra (id INTEGER PRIMARY KEY)';
  try {
    let database = await openDatabase(dataDir);
    expect(listBackups(dataDir)).toEqual([]); // a new database has nothing to keep
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (let day = 1; day <= 9; day += 1) {
        vi.setSystemTime(new Date(`2026-10-0${day}T03:00:00.000Z`));
        await backupDatabase(database.sqlite, dataDir);
      }
    } finally {
      vi.useRealTimers();
    }
    const kept = listBackups(dataDir).map((entry) => entry.name);
    expect(kept).toHaveLength(7);
    expect(kept[0]).toBe('nexus-2026-10-09T03-00-00-000Z.db');
    expect(kept[6]).toBe('nexus-2026-10-03T03-00-00-000Z.db');
    database.close();

    migrations.push(extra);
    try {
      database = await openDatabase(dataDir);
      database.close();
    } finally {
      migrations.pop();
    }
    const newest = listBackups(dataDir)[0];
    expect(newest.beforeUpdate).toBe(true);
    expect(listBackups(dataDir)).toHaveLength(7);
    // The copy is from before the upgrade; the live database has it.
    expect(tables(join(dataDir, 'db-backups', newest.name))).not.toContain('backup_test_extra');
    expect(tables(join(dataDir, 'nexus.db'))).toContain('backup_test_extra');
  } finally {
    removeTestTempDirectory(dataDir);
  }
});
