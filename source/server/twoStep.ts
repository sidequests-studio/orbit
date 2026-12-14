// 0.81 (release): two-step sign-in. After the right password, an account with it on gets a 5-minute token instead of
// a session; a code from an authenticator app (or a one-time backup code) turns the token into the sign-in. The
// secret leaves this host once, while it's being set up.
import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { verifyPassword } from './auth.js';
import type { NexusDatabase } from './db.js';
import { authRepository } from './persistence/authRepository.js';
import { base32Encode, matchTotp } from './totp.js';

const PENDING_MS = 5 * 60_000;
const SETUP_MS = 10 * 60_000;
const WRONG_PER_SIGN_IN = 5;
const WRONG_PER_ACCOUNT = 10;
const WRONG_WINDOW_MS = 15 * 60_000;
const BACKUP_CODE_COUNT = 10;
const WRONG_CODE = 'That code isn’t right. Check the clock on your phone, or use a backup code.';

function failure(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode });
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const backupHash = (userId: string, code: string) =>
  sha256(`orbit-backup-code:v1\0${userId}\0${code.toLowerCase().replace(/[\s-]/g, '')}`);
const codeSchema = z.string().max(32);
const newBackupCodes = () =>
  Array.from({ length: BACKUP_CODE_COUNT }, () => {
    const text = base32Encode(randomBytes(7)).slice(0, 10).toLowerCase();
    return `${text.slice(0, 5)}-${text.slice(5)}`;
  });

/** Whether an account has two-step sign-in on, checking its codes, and turning it on or off (the Owner page too). */
export function twoStepStore(database: NexusDatabase) {
  const sql = database.sqlite;
  const active = sql.prepare(
    'SELECT secret, last_step AS lastStep FROM two_step WHERE user_id=? AND enabled_at IS NOT NULL',
  );
  const useStep = sql.prepare(
    'UPDATE two_step SET last_step=?1 WHERE user_id=?2 AND last_step<?1 AND enabled_at IS NOT NULL',
  );
  const enable = sql.prepare(
    'UPDATE two_step SET enabled_at=?, last_step=? WHERE user_id=? AND secret=? AND enabled_at IS NULL',
  );
  const useBackup = sql.prepare('DELETE FROM two_step_backup_codes WHERE user_id=? AND code_hash=?');
  const backupCount = sql.prepare('SELECT COUNT(*) AS n FROM two_step_backup_codes WHERE user_id=?');
  const dropCodes = sql.prepare('DELETE FROM two_step_backup_codes WHERE user_id=?');
  const addCode = sql.prepare('INSERT INTO two_step_backup_codes (user_id, code_hash) VALUES (?, ?)');
  const dropSecret = sql.prepare('DELETE FROM two_step WHERE user_id=?');
  const writeCodes = (userId: string, codes: string[]) => {
    dropCodes.run(userId);
    for (const code of codes) addCode.run(userId, backupHash(userId, code));
  };
  return {
    on: (userId: string) => !!active.get(userId),
    backupCodesLeft: (userId: string) => (backupCount.get(userId) as { n: number }).n,
    /** A code from the app (its 30 s step is then used up) or a backup code (gone once used). */
    check(userId: string, code: string, now = Date.now()) {
      const compact = code.replace(/\s/g, '');
      if (/^\d{6}$/.test(compact)) {
        const row = active.get(userId) as { secret: string; lastStep: number } | undefined;
        const step = row ? matchTotp(Buffer.from(row.secret, 'hex'), compact, now, row.lastStep) : null;
        return step !== null && useStep.run(step, userId).changes === 1;
      }
      return !!compact && useBackup.run(userId, backupHash(userId, compact)).changes === 1;
    },
    /** The setup's first right code: on, with ten backup codes (null when the setup changed meanwhile). */
    turnOn(userId: string, secret: string, step: number, now: number) {
      const codes = newBackupCodes();
      return database.orm.transaction(() => {
        if (enable.run(now, step, userId, secret).changes !== 1) return null;
        writeCodes(userId, codes);
        return codes;
      });
    },
    /** Ten new backup codes; the old ones stop working. Only their hashes are kept. */
    replaceBackupCodes(userId: string) {
      const codes = newBackupCodes();
      database.orm.transaction(() => writeCodes(userId, codes));
      return codes;
    },
    off(userId: string) {
      database.orm.transaction(() => {
        dropCodes.run(userId);
        dropSecret.run(userId);
      });
    },
  };
}

type Pending = { userId: string; passwordHash: string; expiresAt: number; wrong: number };

export function registerTwoStep(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    rateKey: (request: FastifyRequest) => string;
    /** Ends a sign-in whose password and code were right: the session, its cookie and what the app gets back. */
    signIn: (request: FastifyRequest, reply: FastifyReply, userId: string) => unknown;
  },
) {
  const accounts = authRepository(database);
  const store = twoStepStore(database);
  const sql = database.sqlite;
  const startSetup = sql.prepare(
    `INSERT INTO two_step (user_id, secret, created_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(user_id) DO UPDATE SET secret=?2, created_at=?3, last_step=0 WHERE enabled_at IS NULL`,
  );
  const setupRead = sql.prepare(
    'SELECT secret FROM two_step WHERE user_id=? AND enabled_at IS NULL AND created_at>?',
  );
  const usernameRead = sql.prepare('SELECT username FROM users WHERE id=?');
  // Kept in memory: a restart only means typing the password again.
  const pending = new Map<string, Pending>();
  const strikes = new Map<string, { count: number; since: number }>();
  const limited = {
    config: { rateLimit: { max: 5, timeWindow: '10 minutes', keyGenerator: options.rateKey } },
  };
  const checkPassword = async (userId: string, password: string) => {
    const record = accounts.credentialForId(userId) ?? failure(401, 'Sign in required');
    if (!(await verifyPassword(password, record.passwordHash))) failure(401, 'That password is not right.');
  };
  /** A code checked against the account's wrong-code count (every IP together), which a wrong one adds to. */
  const counted = (userId: string, code: string, now: number) => {
    const strike = strikes.get(userId);
    const recent = strike && now - strike.since < WRONG_WINDOW_MS ? strike : undefined;
    if (recent && recent.count >= WRONG_PER_ACCOUNT)
      failure(429, 'Too many wrong codes for this account. Wait 15 minutes, then try again.');
    if (store.check(userId, code, now)) return true;
    strikes.set(userId, recent ? { ...recent, count: recent.count + 1 } : { count: 1, since: now });
    return false;
  };
  /** Turning it off and making new backup codes take the password and a code. */
  const confirmed = async (request: FastifyRequest) => {
    const { password, code } = z
      .object({ password: z.string().max(128), code: codeSchema })
      .strict()
      .parse(request.body);
    const userId = options.user(request);
    await checkPassword(userId, password);
    if (!store.on(userId)) failure(409, 'Two-step sign-in is off.');
    if (!counted(userId, code, Date.now())) failure(401, WRONG_CODE);
    return userId;
  };

  app.get('/api/account/two-step', async (request) => {
    const userId = options.user(request);
    return { on: store.on(userId), backupCodesLeft: store.backupCodesLeft(userId) };
  });
  app.post('/api/account/two-step/setup', limited, async (request) => {
    const { password } = z
      .object({ password: z.string().max(128) })
      .strict()
      .parse(request.body);
    const userId = options.user(request);
    await checkPassword(userId, password);
    const secret = randomBytes(20);
    if (!startSetup.run(userId, secret.toString('hex'), Date.now()).changes)
      failure(409, 'Two-step sign-in is already on.');
    const key = base32Encode(secret);
    const { username } = usernameRead.get(userId) as { username: string };
    return {
      secret: key,
      uri: `otpauth://totp/Orbit:${encodeURIComponent(username)}?secret=${key}&issuer=Orbit`,
    };
  });
  app.post('/api/account/two-step/enable', limited, async (request) => {
    const { code } = z.object({ code: codeSchema }).strict().parse(request.body);
    const userId = options.user(request);
    const now = Date.now();
    const setup = setupRead.get(userId, now - SETUP_MS) as { secret: string } | undefined;
    if (!setup) failure(410, 'Setting up took too long. Start again.');
    const step = matchTotp(Buffer.from(setup.secret, 'hex'), code.replace(/\s/g, ''), now, 0);
    if (step === null) failure(401, 'That code isn’t right. Type the newest code your app shows.');
    const backupCodes = store.turnOn(userId, setup.secret, step, now);
    if (!backupCodes) failure(409, 'Two-step sign-in changed meanwhile. Start again.');
    return { backupCodes };
  });
  app.post('/api/account/two-step/disable', limited, async (request) => {
    store.off(await confirmed(request));
    return { ok: true };
  });
  app.post('/api/account/two-step/backup-codes', limited, async (request) => ({
    backupCodes: store.replaceBackupCodes(await confirmed(request)),
  }));

  // The sign-in's code step (under /api/auth/, so it needs no session).
  app.post(
    '/api/auth/two-step',
    { config: { rateLimit: { max: 12, timeWindow: '1 minute', keyGenerator: options.rateKey } } },
    async (request, reply) => {
      const { token, code } = z
        .object({ token: z.string().max(64), code: codeSchema })
        .strict()
        .parse(request.body);
      const key = sha256(token);
      const entry = pending.get(key);
      const now = Date.now();
      // A password reset meanwhile (with a recovery code) ends the sign-in too.
      if (
        !entry ||
        entry.expiresAt <= now ||
        accounts.credentialForId(entry.userId)?.passwordHash !== entry.passwordHash
      ) {
        pending.delete(key);
        failure(410, 'That sign-in timed out. Enter your password again.');
      }
      if (!counted(entry.userId, code, now)) {
        const wrong = entry.wrong + 1;
        if (wrong >= WRONG_PER_SIGN_IN) {
          pending.delete(key);
          failure(410, 'Too many wrong codes. Enter your password again.');
        }
        pending.set(key, { ...entry, wrong });
        failure(401, WRONG_CODE);
      }
      pending.delete(key);
      return options.signIn(request, reply, entry.userId);
    },
  );

  return {
    on: store.on,
    /** The password was right: a token for the code step instead of a session. */
    challenge(userId: string, passwordHash: string) {
      const now = Date.now();
      for (const [key, entry] of pending) if (entry.expiresAt <= now) pending.delete(key);
      for (const [id, strike] of strikes) if (now - strike.since >= WRONG_WINDOW_MS) strikes.delete(id);
      const token = randomBytes(32).toString('base64url');
      pending.set(sha256(token), { userId, passwordHash, expiresAt: now + PENDING_MS, wrong: 0 });
      return { twoStepToken: token };
    },
  };
}
