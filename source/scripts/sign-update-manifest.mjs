// 0.60: signs an installer as an Orbit update (the owner uploads both files in Settings → Help → App updates).
//   node scripts/sign-update-manifest.mjs <installer.exe> <version> <notes.txt> <update.json> [private-key.pem]
// The private key defaults to ORBIT_UPDATE_KEY or %USERPROFILE%\.orbit-signing\orbit-update-key.pem — it never goes
// into the project, an archive or the app. Create it once with scripts/make-update-key.mjs.
import { createReadStream } from 'node:fs';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import updates from '../electron/updates.cjs';

const [installerPath, version, notesPath, outputPath, keyArgument] = process.argv.slice(2);
if (!installerPath || !version || !notesPath || !outputPath)
  throw new Error('Usage: node scripts/sign-update-manifest.mjs <installer.exe> <version> <notes.txt> <update.json> [private-key.pem]');
const keyPath = keyArgument ?? process.env.ORBIT_UPDATE_KEY ?? join(homedir(), '.orbit-signing', 'orbit-update-key.pem');
const info = await stat(installerPath);
if (!info.isFile()) throw new Error('Installer path is not a file');
const hash = createHash('sha256');
for await (const chunk of createReadStream(installerPath)) hash.update(chunk);
const notes = (await readFile(notesPath, 'utf8')).replace(/\r\n/g, '\n').trim();
const payload = { version, sha256: hash.digest('hex'), size: info.size, notes };
const key = createPrivateKey(await readFile(keyPath));
if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update signing key must use Ed25519');
const signature = sign(null, updates.signedPayload(payload), key).toString('base64');
await writeFile(outputPath, JSON.stringify({ payload, signature }, null, 2) + '\n', { flag: 'wx' });
console.log(`Signed update for Orbit ${version}: ${outputPath}`);
