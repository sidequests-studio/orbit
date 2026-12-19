import { afterAll, beforeAll, expect, test } from 'vitest';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createNexusServer } from './index';

const require = createRequire(import.meta.url);
const { signedPayload, signedLinuxPayload, LINUX_KINDS } = require('../electron/updates.cjs');
function removeTestDirectory(path: string) {
  if (dirname(resolve(path)) !== resolve(tmpdir())) throw new Error('Unsafe test directory');
  rmSync(path, { recursive: true, force: true });
}
const keys = generateKeyPairSync('ed25519');
const other = generateKeyPairSync('ed25519');
const installer = Buffer.from('a pretend installer');
const payload = {
  version: '9.9.9',
  sha256: createHash('sha256').update(installer).digest('hex'),
  size: installer.length,
  notes: 'Automatic updates',
};
const signedWith = (key: typeof keys.privateKey, value = payload) =>
  JSON.stringify({ payload: value, signature: sign(null, signedPayload(value), key).toString('base64') });
function multipart(manifest: string, file: Buffer) {
  const boundary = 'orbit-test-boundary';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="manifest"\r\n\r\n${manifest}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="installer"; filename="Orbit Setup 9.9.9.exe"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return { body, type: `multipart/form-data; boundary=${boundary}` };
}

const dataDir = mkdtempSync(join(tmpdir(), 'nexus-app-update-'));
let server: Awaited<ReturnType<typeof createNexusServer>>;
const cookies: Record<string, string> = {};
const call = async (who: string | null, method: 'GET' | 'POST' | 'DELETE', url: string, upload?: ReturnType<typeof multipart>) => {
  const response = await server.app.inject({
    method,
    url,
    headers: { ...(who ? { cookie: cookies[who] } : {}), ...(upload ? { 'content-type': upload.type } : {}) },
    payload: upload?.body,
  });
  return response;
};

beforeAll(async () => {
  server = await createNexusServer({
    dataDir,
    port: 0,
    owners: ['alice'],
    updatePublicKeys: [keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()],
  });
  for (const name of ['alice', 'bob']) {
    const response = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: name, displayName: name, password: 'test-password-123' },
    });
    cookies[name] = String(response.headers['set-cookie']).split(';')[0];
  }
});
afterAll(async () => {
  await server?.stop();
  removeTestDirectory(dataDir);
});

test('0.60: only the owner publishes; the update must be signed with a trusted key and match its installer', async () => {
  expect((await call('alice', 'GET', '/api/app-update')).statusCode).toBe(404);
  expect((await call('bob', 'POST', '/api/app-update', multipart(signedWith(keys.privateKey), installer))).statusCode).toBe(403);
  const untrusted = await call('alice', 'POST', '/api/app-update', multipart(signedWith(other.privateKey), installer));
  expect(untrusted.statusCode).toBe(400);
  expect(untrusted.json().error).toMatch(/signature/);
  const wrongFile = await call('alice', 'POST', '/api/app-update', multipart(signedWith(keys.privateKey), Buffer.from('another program!!!!')));
  expect(wrongFile.statusCode).toBe(400);
  expect((await call('alice', 'GET', '/api/app-update')).statusCode).toBe(404);

  const published = await call('alice', 'POST', '/api/app-update', multipart(signedWith(keys.privateKey), installer));
  expect(published.statusCode).toBe(200);
  expect(published.json()).toEqual({ version: '9.9.9' });

  // Any signed-in app gets the signed file and the installer; nobody signed out does.
  const manifest = await call('bob', 'GET', '/api/app-update');
  expect(manifest.statusCode).toBe(200);
  expect(manifest.json().payload).toEqual(payload);
  const download = await call('bob', 'GET', '/api/app-update/installer');
  expect(download.statusCode).toBe(200);
  expect(download.rawPayload.equals(installer)).toBe(true);
  expect((await call(null, 'GET', '/api/app-update')).statusCode).toBe(401);
  expect((await call(null, 'GET', '/api/app-update/installer')).statusCode).toBe(401);

  expect((await call('bob', 'DELETE', '/api/app-update')).statusCode).toBe(403);
  expect((await call('alice', 'DELETE', '/api/app-update')).statusCode).toBe(200);
  expect((await call('bob', 'GET', '/api/app-update')).statusCode).toBe(404);
  const boot = (await call('bob', 'GET', '/api/bootstrap')).json();
  expect(boot.features).toContain('app-updates');
});

test('0.67.2: an account the owner makes a publisher publishes updates; only the owner hands out the role', async () => {
  const json = (who: string, method: 'GET' | 'PUT', url: string, payload?: object) =>
    server.app.inject({ method, url, payload, headers: { cookie: cookies[who] } });
  const boot = async (who: string) => (await json(who, 'GET', '/api/bootstrap')).json();
  const bobId = (await boot('bob')).me.id;
  const update = () => multipart(signedWith(keys.privateKey), installer);
  expect((await boot('bob')).publisher).toBe(false);
  expect((await boot('alice')).publisher).toBe(true);
  expect((await call('bob', 'POST', '/api/app-update', update())).statusCode).toBe(403);
  // Bob can't make himself (or anyone) a publisher.
  expect((await json('bob', 'PUT', `/api/owner/accounts/${bobId}/publisher`, { publisher: true })).statusCode).toBe(403);
  expect((await json('alice', 'PUT', `/api/owner/accounts/${bobId}/publisher`, { publisher: true })).statusCode).toBe(200);
  expect((await boot('bob')).publisher).toBe(true);
  const accounts = (await json('alice', 'GET', '/api/owner/accounts')).json().accounts;
  expect(accounts.find((entry: { user: { id: string } }) => entry.user.id === bobId).publisher).toBe(true);
  // A publisher's update still has to carry a trusted signature.
  expect((await call('bob', 'POST', '/api/app-update', multipart(signedWith(other.privateKey), installer))).statusCode).toBe(400);
  expect((await call('bob', 'POST', '/api/app-update', update())).statusCode).toBe(200);
  expect((await call('bob', 'DELETE', '/api/app-update')).statusCode).toBe(200);
  // The role comes off again.
  expect((await json('alice', 'PUT', `/api/owner/accounts/${bobId}/publisher`, { publisher: false })).statusCode).toBe(200);
  expect((await boot('bob')).publisher).toBe(false);
  expect((await call('bob', 'POST', '/api/app-update', update())).statusCode).toBe(403);
});

test('0.81.1 (security): an update upload takes just its update file and installer', async () => {
  const update = multipart(signedWith(keys.privateKey), installer);
  const pad = Buffer.from(`--orbit-test-boundary\r\nContent-Disposition: form-data; name="pad"\r\n\r\n${'x'.repeat(1024)}\r\n`);
  const padded = await call('alice', 'POST', '/api/app-update', { ...update, body: Buffer.concat([pad, update.body]) });
  expect(padded.statusCode).toBe(413);
  expect((await call('alice', 'GET', '/api/app-update')).statusCode).toBe(404);
  // An update file over the limit still gets its own message.
  const big = await call('alice', 'POST', '/api/app-update', multipart(signedWith(keys.privateKey) + ' '.repeat(20 * 1024), installer));
  expect(big.statusCode).toBe(400);
  expect(big.json().error).toMatch(/too large/);
  expect((await call('alice', 'POST', '/api/app-update', update)).statusCode).toBe(200);
  expect((await call('alice', 'DELETE', '/api/app-update')).statusCode).toBe(200);
});

test('1.1 (Linux app): the AppImage and the .deb have their own slots, chosen by their signed update files', async () => {
  const signedLinux = (kind: string) => {
    const value = { kind, ...payload };
    return JSON.stringify({ payload: value, signature: sign(null, signedLinuxPayload(value), keys.privateKey).toString('base64') });
  };
  expect((await call('alice', 'GET', '/api/app-update/appimage')).statusCode).toBe(404);
  expect((await call('alice', 'POST', '/api/app-update', multipart(signedLinux(LINUX_KINDS.appimage), installer))).statusCode).toBe(200);
  // It's the AppImage's, not the Windows installer's or the .deb's.
  expect((await call('bob', 'GET', '/api/app-update')).statusCode).toBe(404);
  expect((await call('bob', 'GET', '/api/app-update/deb')).statusCode).toBe(404);
  expect((await call('bob', 'GET', '/api/app-update/appimage')).json().payload).toEqual({ kind: LINUX_KINDS.appimage, ...payload });
  const download = await call('bob', 'GET', '/api/app-update/appimage/file');
  expect(download.rawPayload.equals(installer)).toBe(true);
  expect(download.headers['content-disposition']).toContain('Orbit-9.9.9-linux-x86_64.AppImage');
  expect((await call(null, 'GET', '/api/app-update/appimage/file')).statusCode).toBe(401);
  expect((await call('alice', 'POST', '/api/app-update', multipart(signedLinux(LINUX_KINDS.deb), installer))).statusCode).toBe(200);
  expect((await call('bob', 'GET', '/api/app-update/deb/file')).headers['content-disposition']).toContain('Orbit-9.9.9-linux-amd64.deb');
  // A Linux kind on a Windows signature, or one Linux package's on the other's, is refused.
  const relabelled = (raw: string, kind: string) => JSON.stringify({ ...JSON.parse(raw), payload: { kind, ...payload } });
  expect((await call('alice', 'POST', '/api/app-update', multipart(relabelled(signedWith(keys.privateKey), LINUX_KINDS.deb), installer))).statusCode).toBe(400);
  expect((await call('alice', 'POST', '/api/app-update', multipart(relabelled(signedLinux(LINUX_KINDS.appimage), LINUX_KINDS.deb), installer))).statusCode).toBe(400);
  // Each is published and withdrawn apart.
  expect((await call('alice', 'POST', '/api/app-update', multipart(signedWith(keys.privateKey), installer))).statusCode).toBe(200);
  expect((await call('bob', 'DELETE', '/api/app-update/appimage')).statusCode).toBe(403);
  expect((await call('alice', 'DELETE', '/api/app-update/appimage')).statusCode).toBe(200);
  expect((await call('bob', 'GET', '/api/app-update/appimage')).statusCode).toBe(404);
  expect((await call('bob', 'GET', '/api/app-update/deb')).statusCode).toBe(200);
  expect((await call('bob', 'GET', '/api/app-update')).statusCode).toBe(200);
  expect((await call('alice', 'DELETE', '/api/app-update/deb')).statusCode).toBe(200);
  expect((await call('alice', 'DELETE', '/api/app-update')).statusCode).toBe(200);
});
