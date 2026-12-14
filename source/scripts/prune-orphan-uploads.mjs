import { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2).filter((arg) => arg !== '--');
const apply = args.includes('--apply');
const paths = args.filter((arg) => arg !== '--apply');
if (paths.length !== 1 || args.length !== paths.length + Number(apply))
  throw new Error('Usage: node scripts/prune-orphan-uploads.mjs DATA_DIR [--apply]');

const dataDir = realpathSync(resolve(paths[0]));
const databasePath = join(dataDir, 'nexus.db');
const uploadDir = join(dataDir, 'uploads');
if (!existsSync(databasePath) || !lstatSync(databasePath).isFile())
  throw new Error('Orbit database is missing or is not a regular file');
if (!existsSync(uploadDir) || !lstatSync(uploadDir).isDirectory() || lstatSync(uploadDir).isSymbolicLink())
  throw new Error('Upload directory is missing, not a directory, or is a link');

const ageDays = 90;
const cutoff = Date.now() - ageDays * 86_400_000;
const isUploadId = (name) => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(name);
const sql = new DatabaseSync(databasePath, { readOnly: !apply });
try {
  sql.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const hasMediaLibrary = !!sql
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='media_library'")
    .get();
  const savedMediaClause = hasMediaLibrary
    ? 'AND NOT EXISTS (SELECT 1 FROM media_library l WHERE l.attachment_id=a.id)'
    : '';
  const orphanQuery = `SELECT a.id,a.size FROM attachments a
    WHERE a.id=a.relative_path AND a.message_id IS NULL AND a.created_at<?
      AND NOT EXISTS (SELECT 1 FROM users u WHERE u.avatar_path=a.id OR u.banner_path=a.id)
      ${savedMediaClause}
      AND NOT EXISTS (SELECT 1 FROM attachments b WHERE b.relative_path=a.relative_path AND b.id<>a.id)`;
  const records = sql
    .prepare(orphanQuery)
    .all(cutoff)
    .filter((row) => isUploadId(row.id));
  const referenced = sql.prepare('SELECT 1 FROM attachments WHERE relative_path=? LIMIT 1');
  const looseFiles = readdirSync(uploadDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isUploadId(entry.name) && !referenced.get(entry.name))
    .map((entry) => ({ name: entry.name, stats: lstatSync(join(uploadDir, entry.name)) }))
    .filter((item) => item.stats.isFile() && item.stats.mtimeMs < cutoff)
    .map((item) => ({ id: item.name, size: item.stats.size }));
  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    minimumAgeDays: ageDays,
    unattachedRecords: records.length,
    untrackedFiles: looseFiles.length,
    bytes: [...records, ...looseFiles].reduce((sum, item) => sum + item.size, 0),
  };
  console.log(JSON.stringify(summary));
  if (!apply) {
    console.log('No files changed. Stop Orbit, then add --apply to remove these old orphan uploads.');
  } else {
    let removed = 0;
    const errors = [];
    for (const candidate of records) {
      sql.exec('BEGIN IMMEDIATE');
      let deleted = false;
      try {
        if (sql.prepare(`${orphanQuery} AND a.id=?`).get(cutoff, candidate.id)) {
          deleted =
            sql.prepare('DELETE FROM attachments WHERE id=? AND message_id IS NULL').run(candidate.id)
              .changes === 1;
        }
        sql.exec('COMMIT');
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
      if (!deleted) continue;
      try {
        unlinkSync(join(uploadDir, candidate.id));
      } catch (error) {
        if (error.code !== 'ENOENT') errors.push({ id: candidate.id, error: String(error) });
      }
      removed++;
    }
    for (const candidate of looseFiles) {
      // Recheck after the database cleanup. In-flight uploads are far younger than 90 days.
      if (referenced.get(candidate.id)) continue;
      const filePath = join(uploadDir, candidate.id);
      try {
        const stat = lstatSync(filePath);
        if (!stat.isFile() || stat.mtimeMs >= cutoff) continue;
        unlinkSync(filePath);
        removed++;
      } catch (error) {
        if (error.code !== 'ENOENT') errors.push({ id: candidate.id, error: String(error) });
      }
    }
    console.log(JSON.stringify({ removed, errors }));
    if (errors.length) process.exitCode = 1;
  }
} finally {
  sql.close();
}
