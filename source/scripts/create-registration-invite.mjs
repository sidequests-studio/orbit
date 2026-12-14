import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultHours = 168;
const maxHours = 720;
const hourMs = 60 * 60 * 1000;

export function createRegistrationInvite(dataDir, hours = defaultHours) {
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > maxHours)
    throw new Error(`Expiration must be between 1 and ${maxHours} whole hours`);
  const databasePath = join(resolve(dataDir), 'nexus.db');
  if (!existsSync(databasePath)) throw new Error(`No Orbit database at ${databasePath}`);
  const database = new DatabaseSync(databasePath);
  try {
    database.exec('PRAGMA busy_timeout = 5000;');
    const migration = database
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='registration_invites'")
      .get();
    if (!migration) throw new Error('Start the current Orbit host once to apply the invite migration');
    const code = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(`nexus-registration-invite-v1\0${code}`).digest('hex');
    const createdAt = Date.now();
    const expiresAt = createdAt + hours * hourMs;
    database
      .prepare('INSERT INTO registration_invites (token_hash,created_at,expires_at) VALUES (?,?,?)')
      .run(hash, createdAt, expiresAt);
    return { code, expiresAt };
  } finally {
    database.close();
  }
}

function parseArguments(args) {
  let dataDir;
  let hours = defaultHours;
  let hoursProvided = false;
  for (let index = 0; index < args.length; index++) {
    const value = args[index];
    if (value === '--hours') {
      if (hoursProvided || !/^[1-9][0-9]*$/.test(args[index + 1] ?? ''))
        throw new Error('Usage: node scripts/create-registration-invite.mjs DATA_DIR [--hours 1-720]');
      hours = Number(args[++index]);
      hoursProvided = true;
    } else if (value.startsWith('-') || dataDir) {
      throw new Error('Usage: node scripts/create-registration-invite.mjs DATA_DIR [--hours 1-720]');
    } else {
      dataDir = value;
    }
  }
  dataDir ??= process.env.NEXUS_DATA_DIR;
  if (!dataDir) throw new Error('Pass the Orbit data directory or set NEXUS_DATA_DIR');
  return { dataDir, hours };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { dataDir, hours } = parseArguments(process.argv.slice(2));
    const invite = createRegistrationInvite(dataDir, hours);
    console.log(`Invitation code: ${invite.code}`);
    console.log(`Expires: ${new Date(invite.expiresAt).toISOString()}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not create invitation');
    process.exitCode = 1;
  }
}
