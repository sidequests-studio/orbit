// 0.71.2: the server offers the desktop app patch its package carries (dist-patch) — only a signed one whose file
// matches, and only to signed-in apps.
import { afterAll, expect, test } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createNexusServer } from './index';

const require = createRequire(import.meta.url);
const { signedPatchPayload } = require('../electron/updates.cjs');
const keys = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const bytes = gzipSync(Buffer.from('the new app.asar'));
const payload = {
  version: '9.9.9',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
  notes: 'Smaller updates',
  shell: `electron-44.7.0+livekit-${'a'.repeat(64)}+unpacked-${'b'.repeat(64)}`,
};
const signed = (key = keys.privateKey, value = payload) => ({
  payload: value,
  signature: sign(null, signedPatchPayload(value), key).toString('base64'),
});
const folders: string[] = [];
const servers: Awaited<ReturnType<typeof createNexusServer>>[] = [];
afterAll(async () => {
  for (const server of servers) await server.stop();
  for (const folder of folders) {
    if (dirname(resolve(folder)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
    rmSync(folder, { recursive: true, force: true });
  }
});

/** A server whose package carries this patch (manifest, file); returns a signed-in GET. */
async function serverWith(manifest: unknown, file = bytes) {
  const dataDir = mkdtempSync(join(tmpdir(), 'nexus-app-patch-route-'));
  folders.push(dataDir);
  const patchDir = join(dataDir, 'dist-patch');
  mkdirSync(patchDir);
  if (manifest) writeFileSync(join(patchDir, 'patch.json'), JSON.stringify(manifest));
  writeFileSync(join(patchDir, 'app.asar.gz'), file);
  const server = await createNexusServer({
    dataDir,
    port: 0,
    patchDir,
    updatePublicKeys: [keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()],
  });
  servers.push(server);
  const registered = await server.app.inject({
    method: 'POST',
    url: '/api/auth/register',
    payload: { username: 'ann', displayName: 'Ann', password: 'test-password-123' },
  });
  const cookie = String(registered.headers['set-cookie']).split(';')[0];
  return (url: string, signedIn = true) =>
    server.app.inject({ method: 'GET', url, headers: signedIn ? { cookie } : {} });
}

test('0.71.2: a signed patch whose file matches is offered to signed-in apps', async () => {
  const get = await serverWith(signed());
  const manifest = await get('/api/app-update/patch');
  expect(manifest.statusCode).toBe(200);
  expect(manifest.json()).toEqual(signed());
  const file = await get('/api/app-update/patch/file');
  expect(file.statusCode).toBe(200);
  expect(file.rawPayload).toEqual(bytes);
  expect((await get('/api/app-update/patch', false)).statusCode).toBe(401);
  expect((await get('/api/app-update/patch/file', false)).statusCode).toBe(401);
});

test("0.71.2: no patch, a stranger's signature or a file that doesn't match: nothing offered", async () => {
  for (const get of [
    await serverWith(null),
    await serverWith(signed(other.privateKey)),
    await serverWith(signed(), gzipSync(Buffer.from('something else'))),
    await serverWith({ payload, signature: 'x' }),
  ]) {
    expect((await get('/api/app-update/patch')).statusCode).toBe(404);
    expect((await get('/api/app-update/patch/file')).statusCode).toBe(404);
  }
});
