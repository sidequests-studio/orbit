import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyRequest } from 'fastify';

/**
 * Day 2 #4: automatic database backups. About once a day (checked every hour and a minute after start, so a server
 * that restarts often still gets one) the server copies its database into `<data folder>/db-backups`, keeps the newest
 * 7, and makes one before a database upgrade (`openDatabase`). Whoever runs the server lists and downloads them in
 * Settings → Help. Only the database: uploaded files stay where they are (`pnpm backup` copies both, by hand).
 */
const KEEP = 7;
const HOUR = 60 * 60_000;
const NAME = /^nexus-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-before-update)?\.db$/;

export type DatabaseBackup = { name: string; size: number; createdAt: number; beforeUpdate: boolean };

const folderOf = (dataDir: string) => join(dataDir, 'db-backups');

/** Newest first. */
export function listBackups(dataDir: string): DatabaseBackup[] {
  const folder = folderOf(dataDir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => NAME.test(name))
    .sort()
    .reverse()
    .flatMap((name) => {
      // A backup removed while this lists (the newest-7 cleanup) is simply left out.
      const stat = statSync(join(folder, name), { throwIfNoEntry: false });
      return stat
        ? [{ name, size: stat.size, createdAt: stat.mtimeMs, beforeUpdate: name.endsWith('-before-update.db') }]
        : [];
    });
}

export async function backupDatabase(sqlite: DatabaseSync, dataDir: string, beforeUpdate = false) {
  const folder = folderOf(dataDir);
  mkdirSync(folder, { recursive: true });
  for (const name of readdirSync(folder)) if (name.startsWith('.creating-')) rmSync(join(folder, name), { force: true });
  // A full disk can break the live database, so a backup never takes the last of the space.
  const size = statSync(join(dataDir, 'nexus.db')).size;
  const disk = statfsSync(folder);
  if (disk.bavail * disk.bsize < size * 2 + 100 * 1024 * 1024)
    // 409, not 5xx: the person who runs the server should read this, not "Internal server error".
    throw Object.assign(new Error('Not enough free disk space on the server for a database backup'), { statusCode: 409 });
  const name = `nexus-${new Date().toISOString().replace(/[:.]/g, '-')}${beforeUpdate ? '-before-update' : ''}.db`;
  const temporary = join(folder, `.creating-${name}`);
  // A computed specifier keeps modern node:sqlite intact in the server bundle (as in db.ts).
  const sqliteModule = 'node:' + 'sqlite';
  const { backup } = (await import(sqliteModule)) as typeof import('node:sqlite');
  try {
    await backup(sqlite, temporary);
    renameSync(temporary, join(folder, name));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  for (const old of listBackups(dataDir).slice(KEEP)) {
    try {
      rmSync(join(folder, old.name), { force: true });
    } catch {
      // Being downloaded right now (Windows keeps open files); the next backup removes it.
    }
  }
  return listBackups(dataDir).find((entry) => entry.name === name) as DatabaseBackup;
}

export function registerDatabaseBackups(
  app: FastifyInstance,
  sqlite: DatabaseSync,
  options: {
    dataDir: string;
    user: (request: FastifyRequest) => string;
    owner: (userId: string) => boolean;
    rateKey: (request: FastifyRequest) => string;
  },
) {
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(new Error(message), { statusCode });
  };
  const ownerOnly = (request: FastifyRequest) => {
    if (!options.owner(options.user(request))) fail(403, 'Only the person who runs this server sees its backups');
  };
  let running: Promise<DatabaseBackup> | null = null;
  const make = () =>
    (running ??= backupDatabase(sqlite, options.dataDir).finally(() => {
      running = null;
    }));
  const daily = async () => {
    const newest = listBackups(options.dataDir)[0];
    if (newest && Date.now() - newest.createdAt < 23 * HOUR) return;
    try {
      await make();
    } catch (error) {
      app.log.error({ err: error }, 'Daily database backup failed');
    }
  };
  const first = setTimeout(() => void daily(), 60_000);
  const hourly = setInterval(() => void daily(), HOUR);
  first.unref();
  hourly.unref();
  app.addHook('onClose', async () => {
    clearTimeout(first);
    clearInterval(hourly);
    // The database closes after this; let a backup that's running finish first.
    await running?.catch(() => {});
  });

  app.get('/api/db-backups', async (request) => {
    ownerOnly(request);
    return { backups: listBackups(options.dataDir) };
  });
  app.post(
    '/api/db-backups',
    { config: { rateLimit: { max: 6, timeWindow: '1 hour', keyGenerator: options.rateKey } } },
    async (request) => {
      ownerOnly(request);
      return make();
    },
  );
  app.get(
    '/api/db-backups/:name',
    { config: { rateLimit: { max: 30, timeWindow: '1 hour', keyGenerator: options.rateKey } } },
    async (request, reply) => {
      ownerOnly(request);
      const { name } = request.params as { name: string };
      // Only a name from the folder's own list, so nothing outside it can be asked for.
      const found =
        listBackups(options.dataDir).find((entry) => entry.name === name) ??
        fail(404, 'That backup is gone — the server keeps the newest 7');
      reply
        .header('Content-Type', 'application/octet-stream')
        .header('Content-Length', found.size)
        .header('Content-Disposition', `attachment; filename="${found.name}"`);
      return reply.send(createReadStream(join(folderOf(options.dataDir), found.name)));
    },
  );
}
