// 0.71.2: small desktop updates. Feedback: "it takes so long for me to download the .exe file" → an installed app
// takes a signed app patch (its own code, a few MB) when the server has one for its exact shell, else the installer.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const require = createRequire(import.meta.url);
const {
  downloadUpdate,
  findUpdate,
  removeOldInstallers,
  shellOf,
  signedPatchPayload,
  signedPayload,
  unpackPatch,
  verifyManifest,
  verifyPatchManifest,
} = require('../electron/updates.cjs');

const origin = 'https://orbit.example';
const keys = generateKeyPairSync('ed25519');
const stranger = generateKeyPairSync('ed25519');
const pem = (pair: typeof keys) => pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const config = { publicKeys: [pem(keys)] };
const shell = `electron-44.7.0+livekit-${'a'.repeat(64)}+unpacked-${'b'.repeat(64)}`;
const asar = Buffer.from('the new app.asar '.repeat(200));
const patchBytes = gzipSync(asar);
const patch = {
  version: '1.3.0',
  sha256: createHash('sha256').update(patchBytes).digest('hex'),
  size: patchBytes.length,
  notes: 'Smaller updates',
  shell,
};
const installerBytes = Buffer.from('a whole installer');
const installer = {
  version: '1.3.0',
  sha256: createHash('sha256').update(installerBytes).digest('hex'),
  size: installerBytes.length,
  notes: 'Smaller updates',
};
const signedPatch = (value = patch, pair = keys) => ({
  payload: value,
  signature: sign(null, signedPatchPayload(value), pair.privateKey).toString('base64'),
});
const signedInstaller = (value = installer) => ({
  payload: value,
  signature: sign(null, signedPayload(value), keys.privateKey).toString('base64'),
});
/** A server: the patch manifest (or a status) and the installer manifest. */
const server =
  (patchAnswer: unknown, asked: string[] = []) =>
  async (url: string) => {
    asked.push(url.replace(origin, ''));
    if (url.endsWith('/api/app-update/patch'))
      return typeof patchAnswer === 'number'
        ? new Response('{}', { status: patchAnswer })
        : new Response(JSON.stringify(patchAnswer));
    if (url.endsWith('/api/app-update')) return new Response(JSON.stringify(signedInstaller()));
    if (url.endsWith('/api/app-update/patch/file')) return new Response(patchBytes);
    return new Response('', { status: 404 });
  };
const here = (failed = '') => ({
  shell: async () => shell,
  patchFailed: async (version: string) => version === failed,
});

test('0.71.2: a patch for this exact shell is taken; otherwise the installer, as before', async () => {
  const asked: string[] = [];
  expect(await findUpdate(config, '1.2.0', origin, server(signedPatch(), asked), here())).toEqual({
    status: 'available',
    kind: 'patch',
    release: patch,
  });
  expect(asked).toEqual(['/api/app-update/patch']);
  const installerFound = { status: 'available', kind: 'installer', release: installer };
  // Another shell (a new Electron or call server), a patch that failed here, none on the server, a bad file, a
  // stranger's key, a changed payload: the installer.
  const otherShell = { ...here(), shell: async () => shell.replace('44.7.0', '45.0.0') };
  expect(await findUpdate(config, '1.2.0', origin, server(signedPatch()), otherShell)).toEqual(
    installerFound,
  );
  expect(await findUpdate(config, '1.2.0', origin, server(signedPatch()), here('1.3.0'))).toEqual(
    installerFound,
  );
  expect(await findUpdate(config, '1.2.0', origin, server(404), here())).toEqual(installerFound);
  expect(await findUpdate(config, '1.2.0', origin, server({ nonsense: true }), here())).toEqual(
    installerFound,
  );
  expect(await findUpdate(config, '1.2.0', origin, server(signedPatch(patch, stranger)), here())).toEqual(
    installerFound,
  );
  const tampered = { ...signedPatch(), payload: { ...patch, size: patch.size + 1 } };
  expect(await findUpdate(config, '1.2.0', origin, server(tampered), here())).toEqual(installerFound);
  // Not newer: nothing.
  expect(await findUpdate(config, '1.3.0', origin, server(signedPatch()), here())).toEqual({
    status: 'current',
  });
});

test("0.71.2: a patch's signature and an installer's can't stand in for each other", () => {
  // The installer manifest with the patch's signature (and the other way round) is refused, and older apps refuse a
  // patch manifest outright (its extra `shell` field).
  const { shell: _shell, ...asInstaller } = patch;
  void _shell;
  expect(() =>
    verifyManifest({ payload: asInstaller, signature: signedPatch().signature }, [keys.publicKey]),
  ).toThrow(/signature/);
  expect(() => verifyManifest(signedPatch(), [keys.publicKey])).toThrow(/fields/);
  const installerSignature = sign(null, signedPayload(asInstaller), keys.privateKey).toString('base64');
  expect(() =>
    verifyPatchManifest({ payload: patch, signature: installerSignature }, [keys.publicKey]),
  ).toThrow(/signature/);
  expect(() => verifyPatchManifest(signedPatch({ ...patch, shell: 'anything' }), [keys.publicKey])).toThrow(
    /shell/,
  );
  expect(verifyPatchManifest(signedPatch(), [keys.publicKey])).toEqual(patch);
});

test('0.71.2: the patch is downloaded, kept only if it matches, and unpacks to the new app.asar', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-app-patch-'));
  try {
    const found = { status: 'available', kind: 'patch', release: patch };
    const file = await downloadUpdate(found, directory, origin, server(signedPatch()));
    expect(file).toBe(join(directory, 'Orbit App 1.3.0.asar.gz'));
    const next = await unpackPatch(file, join(directory, 'app-next.asar'));
    expect(readFileSync(next)).toEqual(asar);
    const wrong = async () => new Response(gzipSync(Buffer.from('something else')));
    await expect(
      downloadUpdate({ ...found, release: { ...patch, version: '1.4.0' } }, directory, origin, wrong),
    ).rejects.toThrow(/signed size or SHA-256/);
    // The installer path is unchanged.
    const installerFile = await downloadUpdate(
      { status: 'available', kind: 'installer', release: installer },
      directory,
      origin,
      async () => new Response(installerBytes),
    );
    expect(readFileSync(installerFile)).toEqual(installerBytes);
    await removeOldInstallers(directory, '1.3.0');
    expect(readdirSync(directory).sort()).toEqual(['app-next.asar']);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.71.2: the shell covers Electron, the call server and the unpacked native modules', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-app-shell-'));
  try {
    mkdirSync(join(directory, 'livekit'));
    mkdirSync(join(directory, 'app.asar.unpacked', 'node_modules', 'hook'), { recursive: true });
    writeFileSync(join(directory, 'livekit', 'livekit-server.exe'), 'call server');
    writeFileSync(join(directory, 'app.asar.unpacked', 'node_modules', 'hook', 'hook.node'), 'native');
    const first = await shellOf(directory, '44.7.0');
    expect(first).toMatch(/^electron-44\.7\.0\+livekit-[0-9a-f]{64}\+unpacked-[0-9a-f]{64}$/);
    expect(await shellOf(directory, '44.7.0')).toBe(first);
    expect(await shellOf(directory, '44.7.1')).not.toBe(first);
    writeFileSync(
      join(directory, 'app.asar.unpacked', 'node_modules', 'hook', 'hook.node'),
      'native, rebuilt',
    );
    expect(await shellOf(directory, '44.7.0')).not.toBe(first);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test('0.71.2: the patch script makes a signed patch the app takes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-app-patch-script-'));
  try {
    const resources = join(directory, 'release', 'win-unpacked', 'resources');
    mkdirSync(join(resources, 'livekit'), { recursive: true });
    mkdirSync(join(resources, 'app.asar.unpacked'));
    mkdirSync(join(directory, 'node_modules', 'electron'), { recursive: true });
    writeFileSync(join(resources, 'app.asar'), asar);
    writeFileSync(join(resources, 'livekit', 'livekit-server.exe'), 'call server');
    writeFileSync(join(resources, 'app.asar.unpacked', 'x.node'), 'native');
    writeFileSync(join(directory, 'node_modules', 'electron', 'package.json'), '{"version":"44.7.0"}');
    writeFileSync(join(directory, 'package.json'), '{"version":"1.3.0"}');
    writeFileSync(join(directory, 'notes.txt'), 'Smaller updates\r\n');
    writeFileSync(join(directory, 'key.pem'), keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    const script = resolve('scripts/make-app-patch.mjs');
    execFileSync(process.execPath, [script, '1.3.0', 'notes.txt', 'key.pem'], { cwd: directory });
    // A different version than the app's is refused.
    expect(() =>
      execFileSync(process.execPath, [script, '1.4.0', 'notes.txt', 'key.pem'], {
        cwd: directory,
        stdio: 'pipe',
      }),
    ).toThrow();
    const manifest = JSON.parse(readFileSync(join(directory, 'dist-patch', 'patch.json'), 'utf8'));
    const local = { shell: () => shellOf(resources, '44.7.0'), patchFailed: async () => false };
    const fetchFile = async (url: string) =>
      url.endsWith('/patch')
        ? new Response(JSON.stringify(manifest))
        : new Response(readFileSync(join(directory, 'dist-patch', 'app.asar.gz')));
    const found = await findUpdate(config, '1.2.0', origin, fetchFile, local);
    expect(found).toMatchObject({ kind: 'patch', release: { version: '1.3.0', notes: 'Smaller updates' } });
    const file = await downloadUpdate(found, join(directory, 'updates'), origin, fetchFile);
    expect(readFileSync(await unpackPatch(file, join(directory, 'app-next.asar')))).toEqual(asar);
  } finally {
    removeTestTempDirectory(directory);
  }
});

test("0.82.2: Install now inside Electron, whose fs treats .asar paths as archives (a tester's report)", () => {
  const electron = require('electron') as unknown as string;
  const folder = mkdtempSync(join(tmpdir(), "orbit-patch's-"));
  try {
    // A real asar header is what made Electron open it as an archive: "Invalid package …\app-next.asar".
    const asar = Buffer.concat([
      Buffer.from([4, 0, 0, 0, 12, 0, 0, 0, 8, 0, 0, 0, 2, 0, 0, 0]),
      Buffer.from('{}'),
    ]);
    writeFileSync(join(folder, 'patch.asar.gz'), gzipSync(asar));
    const script = `
      const path = require('node:path');
      const { unpackPatch, sha256Of } = require(${JSON.stringify(resolve('electron/updates.cjs'))});
      (async () => {
        const destination = path.join(${JSON.stringify(folder)}, 'app-next.asar');
        for (let round = 0; round < 2; round++) await unpackPatch(path.join(${JSON.stringify(folder)}, 'patch.asar.gz'), destination);
        process.stdout.write(await sha256Of(destination));
      })().catch((error) => { process.stdout.write('FAILED ' + error.message); });`;
    const output = execFileSync(electron, ['-e', script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(output).toBe(createHash('sha256').update(asar).digest('hex'));
  } finally {
    removeTestTempDirectory(folder);
  }
}, 90_000);
