import { createHash, randomBytes } from 'node:crypto';
import { statSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import packageJson from '../package.json' with { type: 'json' };
import type { User } from '../shared/types.js';
import type { NexusDatabase } from './db.js';
import { recoveryDigest } from './accountSecurity.js';
import { twoStepStore } from './twoStep.js';

/**
 * Day 2 #6: the Owner page — for whoever runs the server (NEXUS_OWNER). Health, every account (storage, turn off,
 * remove, a one-time password reset code), the sign-up mode and sign-up invite codes.
 */
export const LOW_DISK_BYTES = 2 * 1024 ** 3;
export const lowDisk = (free: number, total: number) => free < LOW_DISK_BYTES || free < total * 0.05;
const startedAt = Date.now();
const inviteHash = (code: string) =>
  createHash('sha256').update(`nexus-registration-invite-v1\0${code}`).digest('hex');
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const idSchema = z.object({ id: z.string().uuid() });

export type OwnerAccount = {
  user: User;
  createdAt: number;
  lastSeenAt: number | null;
  online: boolean;
  storageBytes: number;
  state: 'active' | 'off' | 'age-locked';
  runsServer: boolean;
  /** 0.67.2: the owner let this account publish app updates. */
  publisher: boolean;
  /** 0.81 (release): two-step sign-in is on. */
  twoStep: boolean;
};

export function registerOwnerPage(
  app: FastifyInstance,
  database: NexusDatabase,
  options: {
    user: (request: FastifyRequest) => string;
    owner: (userId: string) => boolean;
    /** 0.67.2: the publisher role (not counting whoever runs the server, who publishes anyway). */
    publisher: (userId: string) => boolean;
    setPublisher: (userId: string, publisher: boolean) => void;
    rateKey: (request: FastifyRequest) => string;
    dataDir: string;
    profile: (userId: string) => User | undefined;
    online: (userId: string) => boolean;
    onlineCount: () => number;
    storedBytes: (userId?: string) => number;
    hostQuotaBytes: number;
    registrationMode: () => 'open' | 'invite';
    setRegistrationMode: (mode: 'open' | 'invite') => void;
    signOutEverywhere: (userId: string) => Promise<void>;
    /** Throws a 409 with the reason when the account can't be removed yet. */
    removeAccount: (userId: string) => Promise<void>;
    /** 0.68.2: Clear files — files in messages sent before `before`; bookmarked ones stay. */
    clearableFiles: (before: number) => { files: number; bytes: number; kept: number };
    clearFiles: (before: number) => Promise<{ files: number; freedBytes: number }>;
  },
) {
  const sql = database.sqlite;
  const ownerOnly = (request: FastifyRequest) => {
    const userId = options.user(request);
    if (!options.owner(userId)) fail(403, 'Only the person who runs this server can do this.');
    return userId;
  };
  const limited = {
    config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: options.rateKey } },
  };
  const target = (request: FastifyRequest, actorId: string, what: string) => {
    const { id } = idSchema.parse(request.params);
    if (!options.profile(id) || lockReason(id) === 'removed') fail(404, 'That account doesn’t exist.');
    if (id === actorId) fail(400, `You can’t ${what} your own account here.`);
    return id;
  };
  const twoStep = twoStepStore(database);
  const lockRead = sql.prepare('SELECT reason FROM account_locks WHERE user_id=?');
  const lockReason = (userId: string) => (lockRead.get(userId) as { reason: string } | undefined)?.reason;

  app.get('/api/owner/health', async (request) => {
    ownerOnly(request);
    const fileBytes = (name: string) => {
      try {
        return statSync(join(options.dataDir, name)).size;
      } catch {
        return 0;
      }
    };
    let disk: { free: number; total: number; low: boolean } | null = null;
    try {
      const stats = statfsSync(options.dataDir);
      const free = stats.bavail * stats.bsize,
        total = stats.blocks * stats.bsize;
      disk = { free, total, low: lowDisk(free, total) };
    } catch {
      // Some file systems don't report it; the page says "unknown".
    }
    const accounts = (
      sql
        .prepare(
          `SELECT COUNT(*) AS count FROM users
           WHERE id NOT IN (SELECT user_id FROM account_locks WHERE reason='removed')`,
        )
        .get() as { count: number }
    ).count;
    return {
      version: packageJson.version,
      startedAt,
      node: process.versions.node,
      memoryBytes: process.memoryUsage().rss,
      accounts,
      online: options.onlineCount(),
      databaseBytes: fileBytes('nexus.db') + fileBytes('nexus.db-wal'),
      uploadsBytes: options.storedBytes(),
      uploadsQuotaBytes: options.hostQuotaBytes,
      disk,
      registrationMode: options.registrationMode(),
    };
  });

  // 0.68.2: Clear files frees upload storage. 0 days = every file; files in bookmarked messages always stay.
  const olderThan = z.object({ olderThanDays: z.coerce.number().int().min(0).max(3650) });
  const cutoff = (days: number) => Date.now() - days * 86_400_000;
  app.get('/api/owner/files', async (request) => {
    ownerOnly(request);
    return options.clearableFiles(cutoff(olderThan.parse(request.query).olderThanDays));
  });
  app.post('/api/owner/files/clear', limited, async (request) => {
    ownerOnly(request);
    return options.clearFiles(cutoff(olderThan.parse(request.body).olderThanDays));
  });

  const accountRows = sql.prepare(
    `SELECT u.id, u.created_at AS createdAt, l.reason,
       (SELECT MAX(seen) FROM (SELECT COALESCE(s.last_seen_at, s.created_at) AS seen FROM sessions s WHERE s.user_id=u.id
         UNION ALL SELECT u.last_seen_at)) AS lastSeenAt
     FROM users u LEFT JOIN account_locks l ON l.user_id=u.id
     WHERE l.reason IS NULL OR l.reason <> 'removed'
     ORDER BY u.created_at`,
  );
  app.get('/api/owner/accounts', async (request): Promise<{ accounts: OwnerAccount[] }> => {
    ownerOnly(request);
    const rows = accountRows.all() as {
      id: string;
      createdAt: number;
      reason: string | null;
      lastSeenAt: number | null;
    }[];
    return {
      accounts: rows.flatMap((row) => {
        const user = options.profile(row.id);
        if (!user) return [];
        return [
          {
            user,
            createdAt: row.createdAt,
            lastSeenAt: row.lastSeenAt,
            online: options.online(row.id),
            storageBytes: options.storedBytes(row.id),
            state: row.reason === 'age' ? 'age-locked' : row.reason ? 'off' : 'active',
            runsServer: options.owner(row.id),
            publisher: options.publisher(row.id),
            twoStep: twoStep.on(row.id),
          } satisfies OwnerAccount,
        ];
      }),
    };
  });

  const lockWrite = sql.prepare(
    'INSERT OR REPLACE INTO account_locks (user_id, reason, locked_at) VALUES (?, ?, ?)',
  );
  const ownerLockDelete = sql.prepare("DELETE FROM account_locks WHERE user_id=? AND reason='owner'");
  app.post('/api/owner/accounts/:id/turn-off', limited, async (request) => {
    const id = target(request, ownerOnly(request), 'turn off');
    if (options.owner(id)) fail(400, 'They run this server too. Take them out of NEXUS_OWNER first.');
    if (lockReason(id) === 'age') fail(409, 'That account is already locked (age check).');
    lockWrite.run(id, 'owner', Date.now());
    await options.signOutEverywhere(id);
    return { ok: true };
  });
  app.post('/api/owner/accounts/:id/turn-on', limited, async (request) => {
    const id = target(request, ownerOnly(request), 'turn on');
    if (!ownerLockDelete.run(id).changes) fail(409, 'That account is already on.');
    return { ok: true };
  });

  // A one-time code the person uses with "Forgot password?" (it replaces their own recovery code). The app makes the
  // code and sends only its proof, so the server never sees the code itself.
  const recoveryWrite = sql.prepare('UPDATE users SET recovery_hash=? WHERE id=?');
  // 0.67.2: a publisher may publish app updates. The update file must still be signed with the update key, so the
  // role lets someone hand out an installer the key's holder made — never one of their own.
  app.put('/api/owner/accounts/:id/publisher', limited, async (request) => {
    const id = target(request, ownerOnly(request), 'change the publisher role of');
    const { publisher } = z.object({ publisher: z.boolean() }).strict().parse(request.body);
    options.setPublisher(id, publisher);
    return { ok: true, publisher };
  });
  app.post('/api/owner/accounts/:id/reset-code', limited, async (request) => {
    const id = target(request, ownerOnly(request), 'make a reset code for');
    const { proof } = z
      .object({ proof: z.string().regex(/^[a-f0-9]{64}$/) })
      .strict()
      .parse(request.body);
    recoveryWrite.run(recoveryDigest(id, proof), id);
    return { ok: true };
  });
  // 0.81 (release): for someone who lost the phone with their authenticator app (and their backup codes). Their next
  // sign-in takes only the password; the host's log keeps who did it.
  app.post('/api/owner/accounts/:id/two-step-off', limited, async (request) => {
    const ownerId = ownerOnly(request);
    const id = target(request, ownerId, 'turn off two-step sign-in for');
    if (!twoStep.on(id)) fail(409, 'Two-step sign-in is already off for them.');
    twoStep.off(id);
    request.log.warn({ ownerId, accountId: id }, 'Owner page: two-step sign-in turned off for an account');
    return { ok: true };
  });

  app.delete('/api/owner/accounts/:id', limited, async (request) => {
    const id = target(request, ownerOnly(request), 'remove');
    if (options.owner(id)) fail(400, 'They run this server too. Take them out of NEXUS_OWNER first.');
    await options.removeAccount(id);
    return { ok: true };
  });

  app.put('/api/owner/sign-up', limited, async (request) => {
    ownerOnly(request);
    const { mode } = z
      .object({ mode: z.enum(['open', 'invite']) })
      .strict()
      .parse(request.body);
    options.setRegistrationMode(mode);
    return { mode };
  });

  // Sign-up invite codes (the same codes as scripts/create-registration-invite.mjs). Listed by a short id taken
  // from the hash; the code itself is shown once, when it's made.
  const inviteList = sql.prepare(
    `SELECT token_hash AS hash, created_at AS createdAt, expires_at AS expiresAt FROM registration_invites
     WHERE consumed_at IS NULL AND expires_at>? ORDER BY created_at DESC`,
  );
  const inviteInsert = sql.prepare(
    'INSERT INTO registration_invites (token_hash, created_at, expires_at) VALUES (?, ?, ?)',
  );
  const inviteDelete = sql.prepare(
    'DELETE FROM registration_invites WHERE substr(token_hash, 1, 16)=? AND consumed_at IS NULL',
  );
  app.get('/api/owner/invites', async (request) => {
    ownerOnly(request);
    const rows = inviteList.all(Date.now()) as { hash: string; createdAt: number; expiresAt: number }[];
    return { invites: rows.map(({ hash, ...row }) => ({ id: hash.slice(0, 16), ...row })) };
  });
  app.post('/api/owner/invites', limited, async (request) => {
    ownerOnly(request);
    const { days } = z
      .object({ days: z.number().int().min(1).max(30) })
      .strict()
      .parse(request.body);
    const code = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + days * 24 * 60 * 60 * 1000;
    inviteInsert.run(inviteHash(code), now, expiresAt);
    return { code, expiresAt };
  });
  app.delete('/api/owner/invites/:id', limited, async (request) => {
    ownerOnly(request);
    const { id } = z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }).parse(request.params);
    if (!inviteDelete.run(id).changes) fail(404, 'That code was already used or deleted.');
    return { ok: true };
  });
}
