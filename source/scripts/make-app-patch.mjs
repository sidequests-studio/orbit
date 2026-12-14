// 0.71.2: makes the signed app patch that lets installed desktop apps update with a few MB instead of the whole
// installer. Run after `pnpm package:win` (it reads release/win-unpacked) and before `pnpm package:cloud-server` (the
// server package carries dist-patch/, and the server offers it at /api/app-update/patch).
//   node scripts/make-app-patch.mjs <version> <notes.txt> [private-key.pem]
// The patch is Orbit's own code (resources/app.asar, gzipped). It only fits an installed app with the same "shell" —
// Electron's version, the call server and the unpacked native modules — which is signed into it; any other app keeps
// using the installer. The private key is the update key (see sign-update-manifest.mjs); it is only read here.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip, constants } from 'node:zlib';
import updates from '../electron/updates.cjs';

const [version, notesPath, keyArgument] = process.argv.slice(2);
if (!version || !notesPath)
  throw new Error('Usage: node scripts/make-app-patch.mjs <version> <notes.txt> [private-key.pem]');
const packageVersion = JSON.parse(await readFile('package.json', 'utf8')).version;
if (version !== packageVersion) throw new Error(`The app is ${packageVersion}, not ${version}`);
const resources = join('release', 'win-unpacked', 'resources');
const electron = JSON.parse(await readFile(join('node_modules', 'electron', 'package.json'), 'utf8')).version;
const shell = await updates.shellOf(resources, electron);

const output = 'dist-patch';
await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
const patchFile = join(output, 'app.asar.gz');
await pipeline(
  createReadStream(join(resources, 'app.asar')),
  createGzip({ level: constants.Z_BEST_COMPRESSION }),
  createWriteStream(patchFile, { flags: 'wx' }),
);
const hash = createHash('sha256');
for await (const chunk of createReadStream(patchFile)) hash.update(chunk);
const notes = (await readFile(notesPath, 'utf8')).replace(/\r\n/g, '\n').trim();
const payload = { version, sha256: hash.digest('hex'), size: (await stat(patchFile)).size, notes, shell };
const keyPath =
  keyArgument ?? process.env.ORBIT_UPDATE_KEY ?? join(homedir(), '.orbit-signing', 'orbit-update-key.pem');
const key = createPrivateKey(await readFile(keyPath));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update signing key must use Ed25519');
const signature = sign(null, updates.signedPatchPayload(payload), key).toString('base64');
await writeFile(join(output, 'patch.json'), JSON.stringify({ payload, signature }, null, 2) + '\n', {
  flag: 'wx',
});
console.log(
  `App patch for Orbit ${version}: ${(payload.size / 1e6).toFixed(1)} MB, shell ${shell.slice(0, 40)}…`,
);
