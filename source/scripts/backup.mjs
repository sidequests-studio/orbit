import { backup, DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, sep } from 'node:path';

const args = process.argv.slice(2).filter((value) => value !== '--');
if (args.length > 1) throw new Error('Usage: node scripts/backup.mjs [DATA_DIR]');
const dataDir = resolve(args[0] ?? process.env.NEXUS_DATA_DIR ?? join(process.cwd(), '.nexus-data'));
const databasePath = join(dataDir, 'nexus.db');
if (!existsSync(databasePath)) throw new Error(`No Orbit database at ${databasePath}`);
const backups = join(dataDir, 'backups');
mkdirSync(backups, { recursive: true });
const temporary = mkdtempSync(join(backups, '.creating-'));
if (!resolve(temporary).startsWith(resolve(backups) + sep)) throw new Error('Invalid backup path');
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const destination = join(backups, stamp);
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
try {
  const source = new DatabaseSync(databasePath);
  try {
    await backup(source, join(temporary, 'nexus.db'));
  } finally {
    source.close();
  }
  const sourceUploads = join(dataDir, 'uploads');
  if (existsSync(sourceUploads)) cpSync(sourceUploads, join(temporary, 'uploads'), { recursive: true });
  const uploadPath = join(temporary, 'uploads');
  const files = existsSync(uploadPath)
    ? readdirSync(uploadPath)
        .filter((name) => statSync(join(uploadPath, name)).isFile())
        .map((name) => ({
          name,
          size: statSync(join(uploadPath, name)).size,
          sha256: digest(join(uploadPath, name)),
        }))
    : [];
  writeFileSync(
    join(temporary, 'manifest.json'),
    JSON.stringify(
      {
        formatVersion: 1,
        createdAt: new Date().toISOString(),
        databaseSha256: digest(join(temporary, 'nexus.db')),
        uploads: files,
      },
      null,
      2,
    ),
  );
  renameSync(temporary, destination);
  console.log(`Backup created: ${destination}`);
} catch (error) {
  rmSync(temporary, { recursive: true, force: true });
  throw error;
}
