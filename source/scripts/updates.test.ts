import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const require = createRequire(import.meta.url);
const { checkForUpdate, compareVersions, downloadVerifiedUpdate, removeOldInstallers, signedPayload } =
  require('../electron/updates.cjs');
const origin = 'https://orbit.example';
const bytes = Buffer.from('installer fixture');
const keys = generateKeyPairSync('ed25519');
const second = generateKeyPairSync('ed25519');
const pem = (pair: typeof keys) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const payload = {
  version: '1.2.0',
  sha256: createHash('sha256').update(bytes).digest('hex'),
  size: bytes.length,
  notes: 'Automatic updates\nA new look',
};
const signed = (value = payload, pair = keys) => ({
  payload: value,
  signature: sign(null, signedPayload(value), pair.privateKey).toString('base64'),
});
const answer = (body: string | Buffer, status = 200) => async () => new Response(body, { status });

test('0.60: an update is accepted only with a trusted signature, from the connected server, and only if newer', async () => {
  const config = { publicKeys: [pem(keys)] };
  expect(compareVersions('1.2.0-rc.1', '1.2.0')).toBe(-1);
  expect(compareVersions('0.60.0', '0.59.5')).toBe(1);
  const asked: string[] = [];
  const result = await checkForUpdate(config, '1.1.9', origin, async (url: string) => {
    asked.push(url);
    return new Response(JSON.stringify(signed()));
  });
  expect(result).toEqual({ status: 'available', release: payload });
  expect(asked).toEqual(['https://orbit.example/api/app-update']);
  expect(await checkForUpdate(config, '1.2.0', origin, answer(JSON.stringify(signed())))).toEqual({ status: 'current' });
  // Nothing published (or an older server): nothing to do.
  expect(await checkForUpdate(config, '1.1.9', origin, answer('{"error":"none"}', 404))).toEqual({ status: 'current' });
  // A changed payload, a stranger's key, extra fields: refused.
  await expect(checkForUpdate(config, '1.1.9', origin, answer(JSON.stringify({ ...signed(), payload: { ...payload, size: 1 } }))))
    .rejects.toThrow(/signature/);
  await expect(checkForUpdate(config, '1.1.9', origin, answer(JSON.stringify(signed(payload, second))))).rejects.toThrow(/signature/);
  await expect(checkForUpdate(config, '1.1.9', origin, answer(JSON.stringify({ ...signed(), extra: 1 })))).rejects.toThrow(/manifest/);
  // Any of the built-in keys may sign; no keys = switched off; only HTTPS servers.
  expect(await checkForUpdate({ publicKeys: [pem(second), pem(keys)] }, '1.1.9', origin, answer(JSON.stringify(signed()))))
    .toMatchObject({ status: 'available' });
  expect(await checkForUpdate({ publicKeys: [] }, '1.1.9', origin)).toEqual({ status: 'unconfigured' });
  await expect(checkForUpdate(config, '1.1.9', 'http://orbit.example', answer(''))).rejects.toThrow(/HTTPS/);
});

test('0.60: the installer is kept only if its size and SHA-256 match; old installers are cleaned up', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-update-test-'));
  try {
    const progress: number[] = [];
    const downloaded = await downloadVerifiedUpdate(payload, directory, origin, answer(bytes), (value: number) => progress.push(value));
    expect(readFileSync(downloaded)).toEqual(bytes);
    expect(progress.at(-1)).toBe(1);
    expect(await downloadVerifiedUpdate(payload, directory, origin, async () => { throw new Error('No repeat download'); }))
      .toBe(downloaded);
    await expect(downloadVerifiedUpdate({ ...payload, version: '1.3.0' }, directory, origin, answer(Buffer.from('tampered!!!!!!!!!'))))
      .rejects.toThrow(/signed size or SHA-256/);
    expect(readdirSync(directory)).toEqual(['Orbit Setup 1.2.0.exe']);
    await removeOldInstallers(directory, '1.2.0');
    expect(readdirSync(directory)).toEqual([]);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.60: the signing script writes an update the app accepts', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-update-sign-'));
  try {
    const installer = join(directory, 'installer.exe');
    const notes = join(directory, 'notes.txt');
    const privateKey = join(directory, 'private.pem');
    const manifest = join(directory, 'update.json');
    writeFileSync(installer, bytes);
    writeFileSync(notes, 'Automatic updates\r\nA new look\r\n');
    writeFileSync(privateKey, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    execFileSync(process.execPath, ['scripts/sign-update-manifest.mjs', installer, payload.version, notes, manifest, privateKey], {
      cwd: process.cwd(),
    });
    const result = await checkForUpdate({ publicKeys: [pem(keys)] }, '1.1.9', origin, answer(readFileSync(manifest, 'utf8')));
    expect(result).toEqual({ status: 'available', release: payload });
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('1.1 (Linux app): a Linux update is signed as one and never passes as a Windows installer, or the other way', async () => {
  const { LINUX_KINDS, signedLinuxPayload, verifyLinuxManifest, verifyManifest, findUpdate, downloadUpdate, installAppImage } =
    require('../electron/updates.cjs');
  const config = { publicKeys: [pem(keys)] };
  const signedLinux = (kind: string) => {
    const value = { kind, ...payload };
    return { payload: value, signature: sign(null, signedLinuxPayload(value), keys.privateKey).toString('base64') };
  };
  const appImage = signedLinux(LINUX_KINDS.appimage);
  expect(verifyLinuxManifest(appImage, [keys.publicKey], 'appimage')).toEqual(payload);
  // Not for the other Linux package; a Windows installer's file isn't a Linux one (an older Windows app refuses a
  // Linux one by its `kind`), and a Linux signature doesn't carry over to a Windows payload.
  expect(() => verifyLinuxManifest(appImage, [keys.publicKey], 'deb')).toThrow(/another Linux package/);
  expect(() => verifyLinuxManifest({ ...appImage, payload: { ...appImage.payload, kind: LINUX_KINDS.deb } }, [keys.publicKey], 'deb'))
    .toThrow(/signature/);
  expect(() => verifyLinuxManifest(signed(), [keys.publicKey], 'appimage')).toThrow();
  expect(() => verifyManifest(appImage, [keys.publicKey])).toThrow(/fields/);
  expect(() => verifyManifest({ payload, signature: appImage.signature }, [keys.publicKey])).toThrow(/signature/);

  const asked: string[] = [];
  const server = async (url: string) => {
    asked.push(url);
    if (url.endsWith('/api/app-update/appimage')) return new Response(JSON.stringify(appImage));
    if (url.endsWith('/api/app-update/deb')) return new Response(JSON.stringify(signedLinux(LINUX_KINDS.deb)));
    return new Response(bytes);
  };
  const local = (linuxPackage: string) => ({
    linuxPackage,
    shell: async () => {
      throw new Error('No app patch for the Linux app');
    },
    patchFailed: async () => false,
  });
  const found = await findUpdate(config, '1.1.9', origin, server, local('appimage'));
  expect(found).toEqual({ status: 'available', release: payload, kind: 'appimage' });
  expect(asked).toEqual(['https://orbit.example/api/app-update/appimage']);
  expect(await findUpdate(config, '1.2.0', origin, server, local('appimage'))).toEqual({ status: 'current' });
  // The .deb's keeps its signed update file, for the system's installer to check again (linux-update.cjs).
  const debFound = await findUpdate(config, '1.1.9', origin, server, local('deb'));
  expect(debFound).toEqual({ status: 'available', release: payload, kind: 'deb', manifest: signedLinux(LINUX_KINDS.deb) });

  const directory = mkdtempSync(join(tmpdir(), 'nexus-appimage-test-'));
  try {
    const file = await downloadUpdate(found, directory, origin, server);
    expect(asked.at(-1)).toBe('https://orbit.example/api/app-update/appimage/file');
    expect(readFileSync(file)).toEqual(bytes);
    const deb = await downloadUpdate(debFound, directory, origin, server);
    expect(asked.at(-1)).toBe('https://orbit.example/api/app-update/deb/file');
    expect(JSON.parse(readFileSync(`${deb}.json`, 'utf8'))).toEqual(signedLinux(LINUX_KINDS.deb));
    // The AppImage takes the old one's place, runnable, and leaves no half-copied file behind.
    const target = join(directory, 'Orbit.AppImage');
    writeFileSync(target, 'the old version');
    await installAppImage(file, target, payload);
    expect(readFileSync(target)).toEqual(bytes);
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o111).toBeTruthy();
    await expect(installAppImage(file, target, { ...payload, size: 3 })).rejects.toThrow(/check/);
    expect(readdirSync(directory).sort()).toEqual(['Orbit-1.2.0.AppImage', 'Orbit-1.2.0.deb', 'Orbit-1.2.0.deb.json', 'Orbit.AppImage']);
    expect(deb).toBe(join(directory, 'Orbit-1.2.0.deb'));
    await removeOldInstallers(directory, '1.2.0');
    expect(readdirSync(directory)).toEqual(['Orbit.AppImage']);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('1.1 (Linux app): the signing script signs an AppImage or a .deb as that Linux update', async () => {
  const { verifyLinuxManifest } = require('../electron/updates.cjs');
  const directory = mkdtempSync(join(tmpdir(), 'nexus-update-sign-linux-'));
  try {
    const appImage = join(directory, 'Orbit-1.2.0-linux-x86_64.AppImage');
    const notes = join(directory, 'notes.txt');
    const privateKey = join(directory, 'private.pem');
    const manifest = join(directory, 'update.json');
    writeFileSync(appImage, bytes);
    writeFileSync(notes, 'Automatic updates\nA new look\n');
    writeFileSync(privateKey, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    execFileSync(process.execPath, ['scripts/sign-update-manifest.mjs', appImage, payload.version, notes, manifest, privateKey], {
      cwd: process.cwd(),
    });
    expect(verifyLinuxManifest(JSON.parse(readFileSync(manifest, 'utf8')), [keys.publicKey], 'appimage')).toEqual(payload);
    // A .deb is signed as the .deb.
    const debFile = join(directory, 'Orbit-1.2.0-linux-amd64.deb');
    const debManifest = join(directory, 'deb-update.json');
    writeFileSync(debFile, bytes);
    execFileSync(process.execPath, ['scripts/sign-update-manifest.mjs', debFile, payload.version, notes, debManifest, privateKey], {
      cwd: process.cwd(),
    });
    expect(verifyLinuxManifest(JSON.parse(readFileSync(debManifest, 'utf8')), [keys.publicKey], 'deb')).toEqual(payload);
  } finally {
    removeTestTempDirectory(directory);
  }
});
