import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { createNexusServer } from './index';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const passwordJobs = vi.hoisted(() => [] as ((error: Error | null, key: Buffer) => void)[]);
vi.mock('node:crypto', async (original) => ({
  ...(await original<typeof import('node:crypto')>()),
  scrypt: (
    _password: string,
    _salt: string,
    _length: number,
    done: (error: Error | null, key: Buffer) => void,
  ) => {
    passwordJobs.push(done);
  },
}));

test('a pending password derivation leaves the host responsive and opens no registration transaction', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-password-responsiveness-'));
  const server = await createNexusServer({ dataDir, port: 0 });
  let registration: Promise<{ statusCode: number }> | undefined;
  try {
    registration = Promise.resolve(
      server.app.inject({
        method: 'POST',
        url: '/api/auth/register',
        payload: {
          username: 'pending_account',
          displayName: 'Pending Account',
          password: 'pending-password-123',
        },
      }),
    );
    await vi.waitFor(() => expect(passwordJobs).toHaveLength(1));
    expect((await server.app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
    expect(server.database.sqlite.prepare('SELECT count(*) AS n FROM users').get()).toEqual({ n: 0 });
    expect(server.database.sqlite.isTransaction).toBe(false);
    passwordJobs.shift()!(null, Buffer.alloc(64, 3));
    expect((await registration).statusCode).toBe(200);
  } finally {
    for (const finish of passwordJobs.splice(0)) finish(null, Buffer.alloc(64, 3));
    if (registration) await registration;
    await server.stop();
    removeTestTempDirectory(dataDir);
  }
});
