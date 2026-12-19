// 1.1 (Linux app): the .deb's installer, run as root (electron/linux-update.cjs), installs only a copy it checked
// itself: what another program does to the person's files meanwhile changes nothing.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { removeTestTempDirectory } from '../tests/safeCleanup';

const require = createRequire(import.meta.url);
const { installSignedDeb } = require('../electron/linux-update.cjs');
const { LINUX_KINDS, signedLinuxPayload, signedPayload } = require('../electron/updates.cjs');

const keys = generateKeyPairSync('ed25519');
const config = { publicKeys: [keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()] };
const deb = Buffer.from('the new Orbit .deb');
const release = {
  version: '1.2.0',
  sha256: createHash('sha256').update(deb).digest('hex'),
  size: deb.length,
  notes: 'Linux',
};
const signedAs = (kind: string | null) => {
  const payload = kind ? { kind, ...release } : release;
  const bytes = kind ? signedLinuxPayload(payload) : signedPayload(payload);
  return JSON.stringify({ payload, signature: sign(null, bytes, keys.privateKey).toString('base64') });
};

test('1.1 (Linux app): the .deb installer installs its own checked copy, and nothing unsigned or changed', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orbit-linux-update-test-'));
  try {
    const root = join(directory, 'root');
    mkdirSync(root);
    const file = join(directory, 'Orbit-1.2.0.deb');
    const manifest = `${file}.json`;
    writeFileSync(file, deb);
    writeFileSync(manifest, signedAs(LINUX_KINDS.deb));
    const installed: string[] = [];
    const install = (copy: string) => {
      // Someone swaps the person's file once it's been read: the copy that's installed is still the signed one.
      writeFileSync(file, 'something else');
      installed.push(readFileSync(copy, 'utf8'));
      expect(copy.startsWith(root)).toBe(true);
    };
    expect(await installSignedDeb(file, manifest, { config, install, temporaryRoot: root })).toEqual(release);
    expect(installed).toEqual([deb.toString()]);
    expect(readdirSync(root)).toEqual([]);

    const refused = async (debFile: string, manifestText: string, why: RegExp) => {
      writeFileSync(manifest, manifestText);
      await expect(
        installSignedDeb(debFile, manifest, { config, install, temporaryRoot: root }),
      ).rejects.toThrow(why);
      expect(readdirSync(root)).toEqual([]);
    };
    writeFileSync(file, 'something else');
    await refused(file, signedAs(LINUX_KINDS.deb), /check/);
    writeFileSync(file, deb);
    await refused(file, signedAs(LINUX_KINDS.appimage), /another Linux package/);
    await refused(file, signedAs(null), /Linux update/);
    const forged = JSON.parse(signedAs(LINUX_KINDS.deb));
    await refused(
      file,
      JSON.stringify({ ...forged, payload: { ...forged.payload, version: '9.9.9' } }),
      /signature/,
    );
    await refused('Orbit-1.2.0.deb', signedAs(LINUX_KINDS.deb), /full path/);
    await refused(directory, signedAs(LINUX_KINDS.deb), /regular file/);
    await expect(
      installSignedDeb(file, manifest, { config: { publicKeys: [] }, install, temporaryRoot: root }),
    ).rejects.toThrow(/switched off/);
    expect(installed).toHaveLength(1);
  } finally {
    removeTestTempDirectory(directory);
  }
});
