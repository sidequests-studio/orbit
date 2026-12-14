import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

const verifyOnly = process.argv.includes('--verify-only');
const args = process.argv.slice(2).filter((value) => value !== '--verify-only' && value !== '--');
if (
  args.length < 1 ||
  args.length > 2 ||
  (verifyOnly && args.length !== 1) ||
  (!verifyOnly && args.length !== 2)
) {
  throw new Error('Usage: node scripts/restore.mjs BACKUP_DIR [NEW_DATA_DIR] [--verify-only]');
}

const backupDir = realpathSync(resolve(args[0]));
const fileHash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const isHash = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value);
const isUploadName = (value) =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const regularFile = (path) => existsSync(path) && lstatSync(path).isFile();
const manifestPath = join(backupDir, 'manifest.json');
const databasePath = join(backupDir, 'nexus.db');
if (!regularFile(manifestPath) || !regularFile(databasePath))
  throw new Error('Backup is missing its manifest or database');

const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
if (manifest.formatVersion !== 1 || !isHash(manifest.databaseSha256) || !Array.isArray(manifest.uploads))
  throw new Error('Unsupported or invalid backup manifest');
if (fileHash(databasePath) !== manifest.databaseSha256.toLowerCase())
  throw new Error('Database checksum mismatch');

const uploadsPath = join(backupDir, 'uploads');
const listed = new Set();
for (const file of manifest.uploads) {
  if (
    !isUploadName(file?.name) ||
    listed.has(file.name) ||
    !Number.isSafeInteger(file.size) ||
    file.size < 0 ||
    !isHash(file.sha256)
  )
    throw new Error('Invalid upload entry in backup manifest');
  listed.add(file.name);
  const path = join(uploadsPath, file.name);
  if (!regularFile(path) || statSync(path).size !== file.size || fileHash(path) !== file.sha256.toLowerCase())
    throw new Error(`Upload checksum mismatch: ${file.name}`);
}
const actualUploads = existsSync(uploadsPath)
  ? readdirSync(uploadsPath, { withFileTypes: true }).map((entry) => {
      if (!entry.isFile()) throw new Error('Backup uploads contain an unexpected directory or link');
      return entry.name;
    })
  : [];
if (actualUploads.length !== listed.size || actualUploads.some((name) => !listed.has(name)))
  throw new Error('Backup uploads do not match the manifest');

const database = new DatabaseSync(databasePath, { readOnly: true });
try {
  const check = database.prepare('PRAGMA quick_check').all();
  if (check.length !== 1 || Object.values(check[0])[0] !== 'ok')
    throw new Error('Backup database integrity check failed');
  if (database.prepare('PRAGMA foreign_key_check').all().length)
    throw new Error('Backup database has broken foreign keys');
} finally {
  database.close();
}

console.log(`Backup verified: ${backupDir}`);
if (!verifyOnly) {
  const requestedTarget = resolve(args[1]);
  const parent = realpathSync(dirname(requestedTarget));
  const target = join(parent, basename(requestedTarget));
  if (existsSync(target)) throw new Error('Restore target must be a new directory');
  if (target === backupDir || target.startsWith(backupDir + sep) || backupDir.startsWith(target + sep))
    throw new Error('Restore target must be outside the backup directory');
  if (basename(target).startsWith('.nexus-restore-')) throw new Error('Invalid restore target name');
  const staging = mkdtempSync(join(parent, '.nexus-restore-'));
  if (!resolve(staging).startsWith(parent + sep)) throw new Error('Invalid staging directory');
  try {
    cpSync(databasePath, join(staging, 'nexus.db'));
    if (actualUploads.length) cpSync(uploadsPath, join(staging, 'uploads'), { recursive: true });
    renameSync(staging, target);
    console.log(`Restored into: ${target}`);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}
