import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openDatabase } from '../db';
import { newSession } from '../auth';
import { authRepository } from './authRepository';
import { createProfileRepository } from './profileRepository';
import { removeTestTempDirectory } from '../../tests/safeCleanup';

test('prepared session lookups enforce the expiration boundary and observe revocation immediately', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-session-repository-'));
  const database = await openDatabase(dataDir);
  try {
    const repository = authRepository(database);
    const id = randomUUID();
    const session = newSession(id);
    repository.registerAccount({
      id,
      username: 'stored_user',
      displayName: 'Stored User',
      passwordHash: 'private-test-hash',
      createdAt: session.record.createdAt,
      session: session.record,
    });
    const { tokenHash, expiresAt } = session.record;
    expect(repository.activeSessionUser(tokenHash, expiresAt - 1)).toBe(id);
    expect(repository.activeSessionUser(tokenHash, expiresAt)).toBeNull();
    const second = newSession(id);
    repository.createSession(second.record);
    repository.revokeSession(tokenHash);
    expect(repository.activeSessionUser(tokenHash, session.record.createdAt)).toBeNull();
    expect(repository.activeSessionHashes(id, session.record.createdAt)).toEqual([second.record.tokenHash]);
    const profiles = createProfileRepository(database);
    expect(profiles.list()).toHaveLength(1);
    expect(profiles.list()[0]).not.toHaveProperty('passwordHash');
    expect(profiles.settings(id)).toEqual({
      theme: 'midnight',
      accentColor: null,
      reduceMotion: false,
      notifications: true,
    });
    profiles.updateSettings(id, { notifications: false, accentColor: '#ABCDEF' });
    profiles.updateSettings(id, { reduceMotion: true });
    expect(profiles.settings(id)).toEqual({
      theme: 'midnight',
      accentColor: '#ABCDEF',
      reduceMotion: true,
      notifications: false,
    });
  } finally {
    database.sqlite.close();
    removeTestTempDirectory(dataDir);
  }
});
