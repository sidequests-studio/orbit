// 0.60: makes this PC's update signing key, once. The private key goes to %USERPROFILE%\.orbit-signing (never into the
// project); the public key is added to electron/update-config.json so the app trusts updates signed here.
//   node scripts/make-update-key.mjs
import { generateKeyPairSync } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const folder = join(homedir(), '.orbit-signing');
const privatePath = join(folder, 'orbit-update-key.pem');
await mkdir(folder, { recursive: true });
const keys = generateKeyPairSync('ed25519');
// 'wx': never overwrite an existing key (updates signed with it would stop being accepted).
await writeFile(privatePath, keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
const publicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const configPath = new URL('../electron/update-config.json', import.meta.url);
const config = JSON.parse(await readFile(configPath, 'utf8'));
config.publicKeys = [...(Array.isArray(config.publicKeys) ? config.publicKeys : []), publicPem];
delete config.feedUrl;
delete config.publicKey;
await writeFile(configPath, JSON.stringify(config, null, 2) + '\n');
console.log(`Private key: ${privatePath} (keep it safe, never share it)\nPublic key added to electron/update-config.json`);
