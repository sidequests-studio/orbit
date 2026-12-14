import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { NexusDatabase } from './db.js';
import { authRepository } from './persistence/authRepository.js';

export const sessionCookie = 'nexus_session';
const month = 30 * 24 * 60 * 60 * 1000;
const deriveKey = (password: string, salt: string, length: number) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, length, (error, key) => (error ? reject(error) : resolve(key)));
  });

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await deriveKey(password, salt, 64)).toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, expected] = stored.split(':');
  if (!salt || !expected || !/^[a-f0-9]{128}$/.test(expected)) return false;
  const actual = await deriveKey(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(expected, 'hex'));
}

export function sessionTokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

/** Day 2 #7: what a sign-in is called in Settings → Security, from the browser's User-Agent (nothing else is kept). */
export function deviceLabel(userAgent: string | undefined) {
  const ua = userAgent ?? '';
  const app = /Electron\//.test(ua)
    ? 'Orbit app'
    : /Edg(e|A|iOS)?\//.test(ua)
      ? 'Edge'
      : /OPR\/|Opera/.test(ua)
        ? 'Opera'
        : /Firefox\/|FxiOS\//.test(ua)
          ? 'Firefox'
          : /Chrome\/|CriOS\//.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : 'A browser';
  const system = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone/.test(ua)
        ? 'iPhone'
        : /iPad/.test(ua)
          ? 'iPad'
          : /CrOS/.test(ua)
            ? 'ChromeOS'
            : /Mac OS X|Macintosh/.test(ua)
              ? 'Mac'
              : /Linux/.test(ua)
                ? 'Linux'
                : '';
  return system ? `${app} on ${system}` : app;
}

export function newSession(userId: string, device = '') {
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  return {
    token,
    record: { tokenHash: sessionTokenHash(token), userId, expiresAt: now + month, createdAt: now, device },
  };
}

export function createSession(database: NexusDatabase, userId: string, device = '') {
  const session = newSession(userId, device);
  authRepository(database).createSession(session.record);
  return session.token;
}

export function revokeSession(database: NexusDatabase, token: string) {
  authRepository(database).revokeSession(sessionTokenHash(token));
}

export function sessionUserIdFromHash(database: NexusDatabase, hash: string | undefined) {
  if (!hash) return null;
  return authRepository(database).activeSessionUser(hash, Date.now());
}

export function sessionUserId(database: NexusDatabase, token: string | undefined) {
  return sessionUserIdFromHash(database, token ? sessionTokenHash(token) : undefined);
}

export function readCookie(cookieHeader: string | undefined) {
  return cookieHeader
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${sessionCookie}=`))
    ?.slice(sessionCookie.length + 1);
}

export function sessionFromRequest(request: FastifyRequest) {
  return readCookie(request.headers.cookie);
}

export function cookieHeader(token: string, secure: boolean) {
  return `${sessionCookie}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${month / 1000}${secure ? '; Secure' : ''}`;
}

export function clearCookieHeader(secure: boolean) {
  return `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
}
