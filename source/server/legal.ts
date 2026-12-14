import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { LEGAL_VERSION } from '../shared/legal.js';
import type { NexusDatabase } from './db.js';

// 0.82 (legal): who agreed to which Terms of Service and Privacy Policy, and when. No foreign key to users: the
// account's id and what it agreed to stay after it's deleted, as the record of that agreement. Accounts made before the first Terms get a 'none' row, so they're asked once; accounts
// made without agreeing (scripts, old apps) have no row and aren't asked.
export const LEGAL_MIGRATION = `
  CREATE TABLE legal_acceptance (
    user_id TEXT NOT NULL,
    version TEXT NOT NULL,
    accepted_at INTEGER NOT NULL,
    PRIMARY KEY(user_id, version)
  );
  INSERT INTO legal_acceptance (user_id, version, accepted_at) SELECT id, 'none', created_at FROM users;`;

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const LINK = /^https:\/\/[^\s<>"]+$/;
const ownerFields = z
  .object({
    operator: z.string().trim().max(100),
    contact: z
      .string()
      .trim()
      .max(200)
      .refine(
        (value) => !value || EMAIL.test(value) || LINK.test(value),
        'Give an email address or an https:// link.',
      ),
  })
  .strict();

const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

type Options = {
  user: (request: FastifyRequest) => string;
  owner: (userId: string) => boolean;
  rateKey: (request: FastifyRequest) => string;
};

export function registerLegal(app: FastifyInstance, database: NexusDatabase, options: Options) {
  const sql = database.sqlite;
  const settingRead = sql.prepare('SELECT value FROM host_settings WHERE key=?');
  const settingWrite = sql.prepare(
    'INSERT INTO host_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  );
  const latest = sql.prepare(
    "SELECT version FROM legal_acceptance WHERE user_id=? ORDER BY accepted_at DESC, version='none' LIMIT 1",
  );
  const acceptWrite = sql.prepare(
    'INSERT OR IGNORE INTO legal_acceptance (user_id, version, accepted_at) VALUES (?, ?, ?)',
  );
  const setting = (key: string) =>
    ((settingRead.get(key) as { value: string } | undefined)?.value ?? '') || null;
  const info = () => ({
    version: LEGAL_VERSION,
    operator: setting('legal_operator'),
    contact: setting('legal_contact'),
  });
  const accept = (userId: string) => acceptWrite.run(userId, LEGAL_VERSION, Date.now());
  const limited = {
    config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: options.rateKey } },
  };

  // Public (under /api/auth/), so the sign-up screen and the /terms and /privacy pages can show who runs the server.
  app.get('/api/auth/legal', async () => info());
  app.get('/api/legal/me', async (request) => {
    const row = latest.get(options.user(request)) as { version: string } | undefined;
    return { needed: !!row && row.version !== LEGAL_VERSION };
  });
  app.post('/api/legal/accept', limited, async (request) => {
    const userId = options.user(request);
    const { version } = z
      .object({ version: z.string().max(40) })
      .strict()
      .parse(request.body);
    if (version !== LEGAL_VERSION) fail(409, 'The Terms changed meanwhile. Reload and read them again.');
    accept(userId);
    return { ok: true };
  });
  app.put('/api/owner/legal', limited, async (request) => {
    if (!options.owner(options.user(request))) fail(403, 'Only the person who runs this server can do this.');
    const body = ownerFields.parse(request.body);
    settingWrite.run('legal_operator', body.operator);
    settingWrite.run('legal_contact', body.contact);
    return info();
  });

  /** For sign-up: the new account agreed to this version. */
  return {
    accept: (userId: string, version: string | undefined) => version === LEGAL_VERSION && accept(userId),
  };
}
