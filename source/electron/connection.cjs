const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

class ConnectionInputError extends Error {}

function normalizeRemoteUrl(value) {
  if (typeof value !== 'string') throw new ConnectionInputError('Enter an HTTPS server address.');
  const input = value.trim();
  if (input.length === 0 || input.length > 2048 || !/^https:\/\//i.test(input)) {
    throw new ConnectionInputError('Enter an HTTPS address, such as https://chat.example.com.');
  }
  if (input.includes('?') || input.includes('#')) {
    throw new ConnectionInputError('Enter only the server address, without a path, query, or fragment.');
  }
  const authority = input.match(/^https:\/\/([^/?#]*)/i)?.[1] || '';
  if (!authority || authority.includes('@') || authority.includes('\\') || /\s/.test(authority)) {
    throw new ConnectionInputError('The server address must not contain sign-in details or spaces.');
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new ConnectionInputError('Enter a valid HTTPS server address.');
  }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname) {
    throw new ConnectionInputError('Remote Orbit requires HTTPS without sign-in details in the address.');
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new ConnectionInputError('Enter only the server address, without a path, query, or fragment.');
  }
  return url.origin;
}

/** 0.62 (#23): slot 0 is the first account on a server (the storage it always had); 1–9 are more accounts there. */
function remotePartition(origin, slot = 0) {
  const normalized = normalizeRemoteUrl(origin);
  const base = `persist:nexus-remote-${createHash('sha256').update(normalized).digest('hex').slice(0, 24)}`;
  return slot ? `${base}-a${slot}` : base;
}
const validSlot = (slot) => (Number.isInteger(slot) && slot >= 0 && slot <= 9 ? slot : 0);

function normalizeChoice(value) {
  if (!value || value.version !== 1) return null;
  if (value.mode === 'local') return { mode: 'local' };
  if (value.mode === 'remote') {
    try {
      const slot = validSlot(value.slot);
      return { mode: 'remote', url: normalizeRemoteUrl(value.url), ...(slot ? { slot } : {}) };
    } catch {
      return null;
    }
  }
  return null;
}

async function readConnectionChoice(userDataDir) {
  const filePath = path.join(userDataDir, 'connection-choice.json');
  try {
    const stats = await fs.lstat(filePath);
    if (!stats.isFile() || stats.isSymbolicLink()) return null;
    return normalizeChoice(JSON.parse(await fs.readFile(filePath, 'utf8')));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function saveConnectionChoice(userDataDir, choice) {
  const normalized = normalizeChoice({ version: 1, ...choice });
  if (!normalized) throw new Error('Invalid connection choice');
  await fs.mkdir(userDataDir, { recursive: true });
  const destination = path.join(userDataDir, 'connection-choice.json');
  const temporary = `${destination}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ version: 1, ...normalized }), {
      flag: 'wx',
      mode: 0o600,
    });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return normalized;
}

module.exports = {
  ConnectionInputError,
  normalizeRemoteUrl,
  remotePartition,
  readConnectionChoice,
  saveConnectionChoice,
  validSlot,
};
