// 0.68.5 (encryption part 5): locks a small secret (the key that seals Orbit's local data) with Windows' protection
// for this account (DPAPI, through Electron's safeStorage). The server address is locked in with it, so a page from
// another address can't get it back.
const MAX_SECRET = 4096;

/** @param {{ isEncryptionAvailable(): boolean; encryptString(text: string): Buffer }} safeStorage */
function protectSecret(safeStorage, origin, text) {
  if (typeof text !== 'string' || !text || text.length > MAX_SECRET) throw new Error('Invalid secret');
  if (!safeStorage.isEncryptionAvailable()) return null;
  return safeStorage.encryptString(`${origin}\n${text}`).toString('base64');
}

/** @param {{ isEncryptionAvailable(): boolean; decryptString(data: Buffer): string }} safeStorage */
function unprotectSecret(safeStorage, origin, blob) {
  if (typeof blob !== 'string' || !blob || blob.length > MAX_SECRET * 2) throw new Error('Invalid secret');
  // Not the same as refusing it: the key isn't lost, Windows just can't be asked now (Orbit tries again later).
  if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows protection isn’t available right now');
  let plain;
  try {
    plain = safeStorage.decryptString(Buffer.from(blob, 'base64'));
  } catch {
    return null; // another PC or Windows account, or damaged
  }
  const cut = plain.indexOf('\n');
  return cut > 0 && plain.slice(0, cut) === origin ? plain.slice(cut + 1) : null;
}

module.exports = { protectSecret, unprotectSecret };
