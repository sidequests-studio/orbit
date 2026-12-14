import { and, desc, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import type { NexusDatabase } from '../db.js';
import { registrationInvites, sessions, userSettings, users } from '../schema.js';

export type StoredSession = {
  tokenHash: string;
  userId: string;
  createdAt: number;
  expiresAt: number;
  /** Day 2 #7: "Orbit app on Windows" …; empty for sign-ins made before it was kept. */
  device?: string;
};
/** Day 2 #7: one signed-in device as Settings → Security lists it. */
export type DeviceSession = { tokenHash: string; device: string; createdAt: number; lastSeenAt: number | null };
export type RegisterAccount = {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  createdAt: number;
  session: Omit<StoredSession, 'userId'>;
  inviteHash?: string;
  /** 0.81.1 (security): the name is kept for someone else (an owner name), so it counts as taken. */
  reserved?: boolean;
};

export interface AuthRepository {
  credentials(username: string): { id: string; passwordHash: string } | undefined;
  credentialForId(id: string): { passwordHash: string; recoveryHash: string | null } | undefined;
  replacePassword(
    id: string,
    expectedPasswordHash: string,
    passwordHash: string,
    session: StoredSession,
    authorizedSessionHash: string,
  ): boolean;
  replaceRecovery(
    id: string,
    expectedPasswordHash: string,
    expectedRecoveryHash: string | null,
    recoveryHash: string,
    authorizedSessionHash: string,
  ): boolean;
  recoverPassword(id: string, expectedRecoveryHash: string, passwordHash: string): boolean;
  registerAccount(account: RegisterAccount): void;
  createSession(session: StoredSession): void;
  revokeSession(hash: string): void;
  activeSessionUser(hash: string, now: number): string | null;
  activeSessionHashes(userId: string, now: number): string[];
  /** Day 2 #7: the account's signed-in devices, newest sign-in first. */
  deviceSessions(userId: string, now: number): DeviceSession[];
  /** Signs one of the account's devices out; false if it isn't one of theirs. */
  revokeUserSession(userId: string, hash: string): boolean;
  /** Signs out every other device of the account; returns the sign-ins that ended. */
  revokeOtherSessions(userId: string, keepHash: string): string[];
  /** Notes that a sign-in was used (written at most every few minutes per sign-in). */
  sessionSeen(hash: string, now: number): void;
}

const SEEN_EVERY_MS = 5 * 60_000;

export class RegistrationError extends Error {
  constructor(readonly reason: 'invalid-invite' | 'username-taken') {
    super(reason);
    this.name = 'RegistrationError';
  }
}

const repositories = new WeakMap<NexusDatabase, AuthRepository>();

/** This adapter uses SQLite's synchronous transaction; callers never hold it across an await. */
export function authRepository(database: NexusDatabase): AuthRepository {
  const existing = repositories.get(database);
  if (existing) return existing;
  const { orm } = database;
  const credentialQuery = orm
    .select({ id: users.id, passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.username, sql.placeholder('username')))
    .prepare();
  const sessionQuery = orm
    .select({ userId: sessions.userId })
    .from(sessions)
    .where(
      and(eq(sessions.tokenHash, sql.placeholder('hash')), gt(sessions.expiresAt, sql.placeholder('now'))),
    )
    .prepare();
  const sessionHashesQuery = orm
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(
      and(eq(sessions.userId, sql.placeholder('userId')), gt(sessions.expiresAt, sql.placeholder('now'))),
    )
    .prepare();
  const deleteSession = orm
    .delete(sessions)
    .where(eq(sessions.tokenHash, sql.placeholder('hash')))
    .prepare();
  const lastSeenWrites = new Map<string, number>();
  const repository: AuthRepository = {
    credentials(username) {
      return credentialQuery.get({ username });
    },
    credentialForId(id) {
      return orm
        .select({ passwordHash: users.passwordHash, recoveryHash: users.recoveryHash })
        .from(users)
        .where(eq(users.id, id))
        .get();
    },
    replacePassword(id, expectedPasswordHash, passwordHash, session, authorizedSessionHash) {
      return orm.transaction(
        (tx) => {
          if (
            !tx
              .select({ id: sessions.userId })
              .from(sessions)
              .where(
                and(
                  eq(sessions.tokenHash, authorizedSessionHash),
                  eq(sessions.userId, id),
                  gt(sessions.expiresAt, Date.now()),
                ),
              )
              .get()
          )
            return false;
          const changed = tx
            .update(users)
            .set({ passwordHash })
            .where(and(eq(users.id, id), eq(users.passwordHash, expectedPasswordHash)))
            .run();
          if (changed.changes !== 1) return false;
          tx.delete(sessions).where(eq(sessions.userId, id)).run();
          tx.insert(sessions).values(session).run();
          return true;
        },
        { behavior: 'immediate' },
      );
    },
    replaceRecovery(id, expectedPasswordHash, expectedRecoveryHash, recoveryHash, authorizedSessionHash) {
      return orm.transaction(
        (tx) => {
          if (
            !tx
              .select({ id: sessions.userId })
              .from(sessions)
              .where(
                and(
                  eq(sessions.tokenHash, authorizedSessionHash),
                  eq(sessions.userId, id),
                  gt(sessions.expiresAt, Date.now()),
                ),
              )
              .get()
          )
            return false;
          return (
            tx
              .update(users)
              .set({ recoveryHash })
              .where(
                and(
                  eq(users.id, id),
                  eq(users.passwordHash, expectedPasswordHash),
                  expectedRecoveryHash === null
                    ? isNull(users.recoveryHash)
                    : eq(users.recoveryHash, expectedRecoveryHash),
                ),
              )
              .run().changes === 1
          );
        },
        { behavior: 'immediate' },
      );
    },
    recoverPassword(id, expectedRecoveryHash, passwordHash) {
      return orm.transaction(
        (tx) => {
          const changed = tx
            .update(users)
            .set({ passwordHash, recoveryHash: null })
            .where(and(eq(users.id, id), eq(users.recoveryHash, expectedRecoveryHash)))
            .run();
          if (changed.changes !== 1) return false;
          tx.delete(sessions).where(eq(sessions.userId, id)).run();
          return true;
        },
        { behavior: 'immediate' },
      );
    },
    registerAccount(account) {
      orm.transaction(
        (tx) => {
          const validInvite = () =>
            and(
              eq(registrationInvites.tokenHash, account.inviteHash!),
              isNull(registrationInvites.consumedAt),
              gt(registrationInvites.expiresAt, account.createdAt),
            );
          if (
            account.inviteHash &&
            !tx
              .select({ hash: registrationInvites.tokenHash })
              .from(registrationInvites)
              .where(validInvite())
              .get()
          )
            throw new RegistrationError('invalid-invite');
          if (
            account.reserved ||
            tx.select({ id: users.id }).from(users).where(eq(users.username, account.username)).get()
          )
            throw new RegistrationError('username-taken');
          tx.insert(users)
            .values({
              id: account.id,
              username: account.username,
              displayName: account.displayName,
              passwordHash: account.passwordHash,
              createdAt: account.createdAt,
            })
            .run();
          if (account.inviteHash) {
            const result = tx
              .update(registrationInvites)
              .set({
                consumedAt: account.createdAt,
                consumedBy: account.id,
              })
              .where(validInvite())
              .run();
            if (result.changes !== 1) throw new RegistrationError('invalid-invite');
          }
          tx.insert(userSettings).values({ userId: account.id }).run();
          tx.insert(sessions)
            .values({ ...account.session, userId: account.id })
            .run();
        },
        { behavior: 'immediate' },
      );
    },
    createSession(session) {
      orm.insert(sessions).values(session).run();
    },
    revokeSession(hash) {
      deleteSession.run({ hash });
    },
    activeSessionUser(hash, now) {
      return sessionQuery.get({ hash, now })?.userId ?? null;
    },
    activeSessionHashes(userId, now) {
      return sessionHashesQuery.all({ userId, now }).map((row) => row.tokenHash);
    },
    deviceSessions(userId, now) {
      return orm
        .select({
          tokenHash: sessions.tokenHash,
          device: sessions.device,
          createdAt: sessions.createdAt,
          lastSeenAt: sessions.lastSeenAt,
        })
        .from(sessions)
        .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
        .orderBy(desc(sessions.createdAt))
        .all();
    },
    revokeUserSession(userId, hash) {
      lastSeenWrites.delete(hash);
      return (
        orm
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), eq(sessions.tokenHash, hash)))
          .run().changes === 1
      );
    },
    revokeOtherSessions(userId, keepHash) {
      return orm
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, keepHash)))
        .returning({ tokenHash: sessions.tokenHash })
        .all()
        .map((row) => {
          lastSeenWrites.delete(row.tokenHash);
          return row.tokenHash;
        });
    },
    sessionSeen(hash, now) {
      // Every request passes here; a write per request would be wasted work, so only every few minutes.
      if (now - (lastSeenWrites.get(hash) ?? 0) < SEEN_EVERY_MS) return;
      lastSeenWrites.set(hash, now);
      orm.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.tokenHash, hash)).run();
    },
  };
  repositories.set(database, repository);
  return repository;
}
