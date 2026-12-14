import { sessionFromRequest, sessionTokenHash } from './auth.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { weakPasswordReason } from '../shared/passwordPolicy.js';
import { authRepository } from './persistence/authRepository.js';
import type { NexusDatabase } from './db.js';
import {
  hashPassword,
  verifyPassword,
  newSession,
  cookieHeader,
  clearCookieHeader,
  deviceLabel,
} from './auth.js';

const proofSchema = z.string().regex(/^[a-f0-9]{64}$/);
/** Day 2 #7: how the app names a sign-in. Never the token hash itself (that finds the sign-in on the server). */
export const deviceId = (tokenHash: string) =>
  createHash('sha256').update(`orbit-device:v1\0${tokenHash}`).digest('hex').slice(0, 32);
const digest = (id: string, proof: string) =>
  createHash('sha256').update(`nexus-recovery:v1\0${id}\0${proof}`).digest('hex');
/** Day 2 #6: the Owner page stores a reset code for someone the same way. */
export const recoveryDigest = digest;
const failure = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};

export function registerAccountSecurity(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    secure: (request: FastifyRequest) => boolean;
    revoked: (userId: string) => Promise<void>;
    /** Day 2 #7: some of the account's sign-ins ended — close their live connections and tell its other devices. */
    endSessions: (userId: string, hashes: string[]) => Promise<void>;
    rateKey: (request: FastifyRequest) => string;
    /** 0.81: whoever runs this server can't delete their own account (they'd lose the Owner page). */
    runsServer: (userId: string) => boolean;
    /** 0.81: names of the servers this account owns. */
    ownedServers: (userId: string) => string[];
    /** 0.81: the Owner page's removal — messages stay under "Deleted user", everything else goes. */
    removeAccount: (userId: string) => Promise<void>;
  },
) {
  const accounts = authRepository(database);
  const authenticated = (request: FastifyRequest) => {
    const id = options.user(request);
    return { id, record: accounts.credentialForId(id) ?? failure(401, 'Sign in required') };
  };
  const limited = {
    config: { rateLimit: { max: 5, timeWindow: '10 minutes', keyGenerator: options.rateKey } },
  };
  app.get('/api/account/security', async (request) => {
    const { record } = authenticated(request);
    return { recoveryEnabled: !!record.recoveryHash };
  });
  // Day 2 #7: Settings → Security → Signed-in devices.
  const currentHash = (request: FastifyRequest) => sessionTokenHash(sessionFromRequest(request)!);
  app.get('/api/account/sessions', async (request) => {
    const { id } = authenticated(request);
    const mine = currentHash(request);
    return {
      sessions: accounts.deviceSessions(id, Date.now()).map((session) => ({
        id: deviceId(session.tokenHash),
        device: session.device || 'Earlier sign-in (device not known)',
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        current: session.tokenHash === mine,
      })),
    };
  });
  app.delete('/api/account/sessions/:id', async (request) => {
    const { id } = authenticated(request);
    const { id: target } = z.object({ id: z.string().regex(/^[a-f0-9]{32}$/) }).parse(request.params);
    const hash = accounts
      .deviceSessions(id, Date.now())
      .find((session) => deviceId(session.tokenHash) === target)?.tokenHash;
    if (!hash || !accounts.revokeUserSession(id, hash)) failure(404, 'That device is already signed out.');
    await options.endSessions(id, [hash!]);
    return { ok: true };
  });
  app.post('/api/account/sessions/sign-out-others', async (request) => {
    const { id } = authenticated(request);
    const ended = accounts.revokeOtherSessions(id, currentHash(request));
    await options.endSessions(id, ended);
    return { ok: true, signedOut: ended.length };
  });
  app.post('/api/account/password', limited, async (request, reply) => {
    const { currentPassword, newPassword } = z
      .object({ currentPassword: z.string().max(128), newPassword: z.string().min(10).max(128) })
      .strict()
      .parse(request.body);
    const { id, record } = authenticated(request);
    if (!(await verifyPassword(currentPassword, record.passwordHash)))
      failure(401, 'Current password is incorrect');
    const { username } = database.sqlite.prepare('SELECT username FROM users WHERE id=?').get(id) as {
      username: string;
    };
    const weak = weakPasswordReason(newPassword, username);
    if (weak) failure(400, weak);
    const next = newSession(id, deviceLabel(request.headers['user-agent']));
    const changed = accounts.replacePassword(
      id,
      record.passwordHash,
      await hashPassword(newPassword),
      next.record,
      sessionTokenHash(sessionFromRequest(request)!),
    );
    if (!changed) failure(409, 'Your credentials changed. Sign in again and retry.');
    reply.header('Set-Cookie', cookieHeader(next.token, options.secure(request)));
    await options.revoked(id);
    return { ok: true };
  });
  app.post('/api/account/recovery', limited, async (request) => {
    const { currentPassword, proof } = z
      .object({ currentPassword: z.string().max(128), proof: proofSchema })
      .strict()
      .parse(request.body);
    const { id, record } = authenticated(request);
    if (!(await verifyPassword(currentPassword, record.passwordHash)))
      failure(401, 'Current password is incorrect');
    if (
      !accounts.replaceRecovery(
        id,
        record.passwordHash,
        record.recoveryHash,
        digest(id, proof),
        sessionTokenHash(sessionFromRequest(request)!),
      )
    )
      failure(409, 'Your credentials changed. Sign in again and retry.');
    return { ok: true };
  });
  // 0.81 (Day 1, gap day): Settings → Account → Delete my account.
  app.post('/api/account/delete', limited, async (request, reply) => {
    const { password } = z
      .object({ password: z.string().max(128) })
      .strict()
      .parse(request.body);
    const { id, record } = authenticated(request);
    if (!(await verifyPassword(password, record.passwordHash))) failure(401, 'That password is not right.');
    if (options.runsServer(id)) failure(403, 'You run this server, so your account can’t be deleted here.');
    const owned = options.ownedServers(id);
    if (owned.length)
      failure(
        409,
        `You still own ${owned.join(', ')}. Delete ${owned.length === 1 ? 'that server' : 'those servers'} first.`,
      );
    await options.removeAccount(id);
    reply.header('Set-Cookie', clearCookieHeader(options.secure(request)));
    return { ok: true };
  });
  app.post('/api/auth/recover', limited, async (request, reply) => {
    const { username, proof, newPassword } = z
      .object({
        username: z.string().min(3).max(24),
        proof: proofSchema,
        newPassword: z.string().min(10).max(128),
      })
      .strict()
      .parse(request.body);
    const weak = weakPasswordReason(newPassword, username);
    if (weak) failure(400, weak);
    const credentials = accounts.credentials(username);
    const id = credentials?.id ?? 'unknown';
    const record = credentials ? accounts.credentialForId(id) : undefined;
    const expected = record?.recoveryHash ?? '0'.repeat(64);
    if (
      !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(digest(id, proof), 'hex')) ||
      !record?.recoveryHash
    )
      failure(401, 'Invalid username or recovery code');
    if (!accounts.recoverPassword(id, expected, await hashPassword(newPassword)))
      failure(401, 'Invalid username or recovery code');
    reply.header('Set-Cookie', clearCookieHeader(options.secure(request)));
    await options.revoked(id);
    return { ok: true };
  });
}
