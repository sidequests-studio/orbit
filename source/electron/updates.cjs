// Verified Windows updates. 0.60 (Day 2 #2): the update lives on the Orbit server the app is connected to
// (`/api/app-update`, uploaded by whoever runs it) and is signed on the PC that builds the installer; the app only
// accepts an update whose signature matches a key built into it (`update-config.json`), whatever the server says.
// 0.82.2 (a tester: "clicking install now does nothing"): Electron's fs looks inside any path ending in .asar, so the
// unpacked patch (app-next.asar) was "Invalid package" and Install now failed for everyone; original-fs doesn't.
const plainFs = process.versions.electron ? require('original-fs') : require('node:fs');
const fs = plainFs.promises;
const path = require('node:path');
const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const { createReadStream, createWriteStream } = plainFs;
const { pipeline } = require('node:stream/promises');
const { createGunzip } = require('node:zlib');

const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const MAX_NOTES = 2000;
/** 0.71.2: an app patch (Orbit's own code, gzipped) and what it may grow to unpacked. */
const MAX_PATCH_BYTES = 256 * 1024 * 1024;
const MAX_UNPACKED_PATCH_BYTES = 1024 * 1024 * 1024;
const shellPattern = /^electron-\d+\.\d+\.\d+\+livekit-[0-9a-f]{64}\+unpacked-[0-9a-f]{64}$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(dev|alpha|beta|rc)\.(0|[1-9]\d*))?$/;
function parts(value) {
  const match = versionPattern.exec(value);
  if (!match) throw new Error('Invalid update version');
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] || '', Number(match[5] || 0)];
}
function compareVersions(left, right) {
  const a = parts(left), b = parts(right);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return Math.sign(a[index] - b[index]);
  if (a[3] === b[3]) return Math.sign(a[4] - b[4]);
  if (!a[3]) return 1;
  if (!b[3]) return -1;
  const order = { dev: 0, alpha: 1, beta: 2, rc: 3 };
  return Math.sign(order[a[3]] - order[b[3]]);
}
/** The exact bytes that are signed: version, the installer's SHA-256 and size, and the "what's new" text. */
function signedPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid update manifest');
  if (Object.keys(payload).sort().join(',') !== 'notes,sha256,size,version')
    throw new Error('Invalid update manifest fields');
  const { version, sha256, size, notes } = payload;
  parts(version);
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid update manifest');
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_INSTALLER_BYTES) throw new Error('Invalid installer size');
  if (typeof notes !== 'string' || notes.length > MAX_NOTES) throw new Error('Invalid update notes');
  return Buffer.from(JSON.stringify({ version, sha256, size, notes }));
}
/** Checks a signed manifest ({ payload, signature }) against the trusted keys; returns the payload. */
function verifyManifest(raw, keys) {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).sort().join(',') !== 'payload,signature')
    throw new Error('Invalid signed update manifest');
  const bytes = signedPayload(raw.payload);
  const signature = typeof raw.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(raw.signature)
    ? Buffer.from(raw.signature, 'base64')
    : null;
  if (!signature || !keys.some((key) => verify(null, bytes, key, signature)))
    throw new Error('Update signature is invalid');
  const { version, sha256, size, notes } = raw.payload;
  return { version, sha256, size, notes };
}
/**
 * 0.71.2: the signed bytes of an app patch — a new app.asar for an installed Orbit whose "shell" (Electron, the call
 * server, the unpacked native modules) is exactly `shell`. `kind` keeps an installer's signature from passing as a
 * patch's and the other way round (an installer manifest has no `shell`; older apps refuse a manifest that has one).
 */
function signedPatchPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Invalid app patch manifest');
  if (Object.keys(payload).sort().join(',') !== 'notes,sha256,shell,size,version')
    throw new Error('Invalid app patch manifest fields');
  const { version, sha256, size, notes, shell } = payload;
  parts(version);
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error('Invalid app patch manifest');
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_PATCH_BYTES) throw new Error('Invalid app patch size');
  if (typeof notes !== 'string' || notes.length > MAX_NOTES) throw new Error('Invalid update notes');
  if (typeof shell !== 'string' || !shellPattern.test(shell)) throw new Error('Invalid app patch shell');
  return Buffer.from(JSON.stringify({ kind: 'app-patch', version, sha256, size, notes, shell }));
}
function verifyPatchManifest(raw, keys) {
  if (!raw || typeof raw !== 'object' || Object.keys(raw).sort().join(',') !== 'payload,signature')
    throw new Error('Invalid signed app patch');
  const bytes = signedPatchPayload(raw.payload);
  const signature = typeof raw.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(raw.signature)
    ? Buffer.from(raw.signature, 'base64')
    : null;
  if (!signature || !keys.some((key) => verify(null, bytes, key, signature))) throw new Error('App patch signature is invalid');
  const { version, sha256, size, notes, shell } = raw.payload;
  return { version, sha256, size, notes, shell };
}
/** A file's SHA-256 (hex), read as a stream. */
async function sha256Of(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function hashFiles(root, base = root, hash = createHash('sha256')) {
  const entries = (await fs.readdir(root, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) await hashFiles(full, base, hash);
    else if (entry.isFile()) {
      hash.update(path.relative(base, full).split(path.sep).join('/') + '\0');
      hash.update(await fs.readFile(full));
      hash.update('\0');
    }
  }
  return hash;
}
/** What an app patch must match: Electron's version, the call server's SHA-256, and the unpacked native modules. */
async function shellOf(resourcesDir, electronVersion) {
  const livekit = await sha256Of(path.join(resourcesDir, 'livekit', 'livekit-server.exe'));
  const unpacked = (await hashFiles(path.join(resourcesDir, 'app.asar.unpacked'))).digest('hex');
  return `electron-${electronVersion}+livekit-${livekit}+unpacked-${unpacked}`;
}
async function limitedText(response, maximum) {
  if (!response.body) throw new Error('Empty update response');
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > maximum) throw new Error('Update response is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
/** The trusted public keys (Ed25519, PEM) from update-config.json; [] means updates are switched off. */
function trustedKeys(config) {
  if (!Array.isArray(config?.publicKeys)) throw new Error('Update configuration is incomplete');
  return config.publicKeys.map((pem) => {
    const key = createPublicKey(pem);
    if (key.asymmetricKeyType !== 'ed25519') throw new Error('Update key must use Ed25519');
    return key;
  });
}
function serverOrigin(origin) {
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw new Error('Updates come only from an HTTPS Orbit server');
  return url.origin;
}
/** Asks the server for its update. `fetchImpl` carries the app's sign-in (the routes need it). */
async function checkForUpdate(config, currentVersion, origin, fetchImpl = fetch) {
  const keys = trustedKeys(config);
  if (!keys.length) return { status: 'unconfigured' };
  const feed = `${serverOrigin(origin)}/api/app-update`;
  const response = await fetchImpl(feed, { redirect: 'error', signal: AbortSignal.timeout(15_000), cache: 'no-store' });
  // No update published (or a server older than 0.60): nothing to do.
  if (response.status === 404) return { status: 'current' };
  if (!response.ok) throw new Error('Could not ask the server for updates');
  const release = verifyManifest(JSON.parse(await limitedText(response, MAX_MANIFEST_BYTES)), keys);
  return compareVersions(release.version, currentVersion) > 0 ? { status: 'available', release } : { status: 'current' };
}
async function verifyFile(file, release) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== release.size) return false;
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    for (let offset = 0; offset < release.size;) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, release.size - offset), offset);
      if (!bytesRead) return false;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    return hash.digest('hex') === release.sha256;
  } finally {
    await handle.close();
  }
}
const installerName = (version) => `Orbit Setup ${version}.exe`;
/** Downloads the installer into `directory`; it's only kept (and returned) if its size and SHA-256 match. */
async function downloadVerifiedUpdate(release, directory, origin, fetchImpl = fetch, onProgress = () => {}) {
  signedPayload(release);
  return downloadVerified(release, path.join(directory, installerName(release.version)), `${serverOrigin(origin)}/api/app-update/installer`, fetchImpl, onProgress);
}
async function downloadVerified(release, destination, url, fetchImpl, onProgress) {
  const directory = path.dirname(destination);
  await fs.mkdir(directory, { recursive: true });
  try {
    if (await verifyFile(destination, release)) return destination;
    await fs.rm(destination, { force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = path.join(directory, `.${randomUUID()}.part`);
  const handle = await fs.open(temporary, 'wx', 0o600);
  try {
    const response = await fetchImpl(url, { redirect: 'error', signal: AbortSignal.timeout(30 * 60_000), cache: 'no-store' });
    if (!response.ok || !response.body) throw new Error(`Could not download the update (the server answered ${response.status})`);
    const hash = createHash('sha256');
    let total = 0;
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > release.size) throw new Error('The update is larger than its signed size');
      hash.update(chunk);
      await handle.writeFile(chunk);
      onProgress(total / release.size);
    }
    if (total !== release.size || hash.digest('hex') !== release.sha256)
      throw new Error('The update failed its signed size or SHA-256 check');
    await handle.sync();
    await handle.close();
    try {
      await fs.link(temporary, destination);
    } catch (error) {
      if (error.code !== 'EEXIST' || !(await verifyFile(destination, release))) throw error;
    }
  } finally {
    await handle.close().catch(() => {});
    await fs.rm(temporary, { force: true });
  }
  return destination;
}
const patchName = (version) => `Orbit App ${version}.asar.gz`;
/**
 * 0.71.2: what to update with. An app patch (a few MB) when the server has one for a newer version that fits this
 * app's shell and hasn't failed here before; otherwise the installer (~140 MB), as before.
 * `local.shell()` gives this app's shell; `local.patchFailed(version)` whether that patch didn't go in.
 */
async function findUpdate(config, currentVersion, origin, fetchImpl, local) {
  const keys = trustedKeys(config);
  if (!keys.length) return { status: 'unconfigured' };
  try {
    const response = await fetchImpl(`${serverOrigin(origin)}/api/app-update/patch`, {
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    });
    if (response.ok) {
      const release = verifyPatchManifest(JSON.parse(await limitedText(response, MAX_MANIFEST_BYTES)), keys);
      if (
        compareVersions(release.version, currentVersion) > 0 &&
        release.shell === (await local.shell()) &&
        !(await local.patchFailed(release.version))
      )
        return { status: 'available', kind: 'patch', release };
    }
  } catch {
    // No patch (an older server, a bad file, another shell): the installer still works.
  }
  const installer = await checkForUpdate(config, currentVersion, origin, fetchImpl);
  return installer.status === 'available' ? { ...installer, kind: 'installer' } : installer;
}
/** Downloads what `findUpdate` found; returns the verified file. */
async function downloadUpdate(found, directory, origin, fetchImpl = fetch, onProgress = () => {}) {
  if (found.kind !== 'patch') return downloadVerifiedUpdate(found.release, directory, origin, fetchImpl, onProgress);
  signedPatchPayload(found.release);
  const url = `${serverOrigin(origin)}/api/app-update/patch/file`;
  return downloadVerified(found.release, path.join(directory, patchName(found.release.version)), url, fetchImpl, onProgress);
}
/** Unpacks a verified patch into `destination` (the new app.asar), refusing one that grows past the limit. */
async function unpackPatch(file, destination) {
  let total = 0;
  const temporary = `${destination}.${randomUUID()}.part`;
  try {
    await pipeline(
      createReadStream(file),
      createGunzip(),
      async function* (source) {
        for await (const chunk of source) {
          total += chunk.length;
          if (total > MAX_UNPACKED_PATCH_BYTES) throw new Error('The app patch is too large unpacked');
          yield chunk;
        }
      },
      createWriteStream(temporary, { flags: 'wx' }),
    );
    await fs.rm(destination, { force: true });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return destination;
}
/** Removes downloaded installers that aren't newer than the running version (after an update went in). */
async function removeOldInstallers(directory, currentVersion) {
  const names = await fs.readdir(directory).catch(() => []);
  for (const name of names) {
    const version = /^Orbit Setup (.+)\.exe$/.exec(name)?.[1] ?? /^Orbit App (.+)\.asar\.gz$/.exec(name)?.[1];
    if (version && versionPattern.test(version) && compareVersions(version, currentVersion) <= 0)
      await fs.rm(path.join(directory, name), { force: true });
  }
}
module.exports = {
  compareVersions,
  checkForUpdate,
  downloadVerifiedUpdate,
  downloadUpdate,
  findUpdate,
  patchName,
  removeOldInstallers,
  sha256Of,
  shellOf,
  signedPatchPayload,
  unpackPatch,
  verifyPatchManifest,
  signedPayload,
  verifyFile,
  verifyManifest,
  installerName,
};
