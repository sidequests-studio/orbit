// 0.68.5 (encryption part 5): what Orbit keeps on this device — its encryption keys and the offline copy of messages —
// is sealed with a key of this device. In the desktop app that key is locked by Windows (DPAPI, through Electron's
// safeStorage, tied to the server's address), so the files are no use on another PC or Windows account. In a browser
// it's a key the page can use but never read out (weaker: a copy of the browser profile carries it).
import { openDB, type IDBPDatabase } from 'idb';
import { fromBase64, toBase64 } from '../shared/e2ee';

/** A value sealed with this device's key (AES-256-GCM over its JSON, bound to where it's kept). */
export type SealedLocal = { sealedLocal: 1; key: string; iv: string; data: string };
/** What `openLocal` gives for a value that never opens: sealed with a device key this device no longer has, or damaged. */
export const LOST: unique symbol = Symbol('lost');
type StoredKey = ({ kind: 'os'; blob: string } | { kind: 'browser'; key: CryptoKey }) & { id: string };
type DeviceKey = { key: CryptoKey; id: string };
type DesktopVault = {
  protectSecret?: (text: string) => Promise<string | null>;
  unprotectSecret?: (blob: string) => Promise<string | null>;
};

const SLOT = 'device';
const vault = () => (globalThis as { nexusDesktop?: DesktopVault }).nexusDesktop;
let keyDb: Promise<IDBPDatabase> | null = null;
const memory = new Map<string, StoredKey>(); // tests (no IndexedDB at all)
let keyPromise: Promise<DeviceKey> | null = null;
let replaced = false;

/** The device key's database. Failing to open it is an error (tried again later), never a reason to use a key that
 * would be forgotten on restart — what it sealed would be lost. */
function deviceDb(): Promise<IDBPDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  keyDb ??= openDB('orbit-device', 1, {
    upgrade(db) {
      db.createObjectStore('keys');
    },
  }).catch((error: unknown) => {
    keyDb = null;
    throw error;
  });
  return keyDb;
}
async function readStored(): Promise<StoredKey | undefined> {
  const db = await deviceDb();
  return db ? ((await db.get('keys', SLOT)) as StoredKey | undefined) : memory.get(SLOT);
}
/** Stores `value` if the slot still holds the key `expected` (or none); returns what it holds then — another tab's
 * key, if that tab got there first. */
async function swapStored(expected: string | undefined, value: StoredKey): Promise<StoredKey> {
  const db = await deviceDb();
  if (!db) {
    const current = memory.get(SLOT);
    if (current && current.id !== expected) return current;
    memory.set(SLOT, value);
    return value;
  }
  const tx = db.transaction('keys', 'readwrite');
  const current = (await tx.store.get(SLOT)) as StoredKey | undefined;
  const free = !current || current.id === expected;
  if (free) await tx.store.put(value, SLOT);
  await tx.done;
  return free ? value : current;
}
const importRaw = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function newKey(): Promise<StoredKey & { ready: CryptoKey }> {
  const id = toBase64(crypto.getRandomValues(new Uint8Array(9)));
  const desktop = vault();
  if (desktop?.protectSecret) {
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const blob = await desktop.protectSecret(toBase64(raw)).catch(() => null);
    if (blob) return { kind: 'os', blob, id, ready: await importRaw(raw) };
  }
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  return { kind: 'browser', key, id, ready: key };
}
/** The stored key, opened; null when Windows refuses it (another PC or Windows account, or a reset). Throws when
 * Windows can't be asked just now — the key isn't lost then. */
async function openStored(stored: StoredKey): Promise<CryptoKey | null> {
  if (stored.kind === 'browser') return stored.key;
  const unprotect = vault()?.unprotectSecret;
  if (!unprotect)
    throw new Error('This device’s key is locked by the computer: only Orbit’s desktop app opens it.');
  const raw = await unprotect(stored.blob);
  return raw ? importRaw(fromBase64(raw)) : null;
}

async function loadKey(): Promise<DeviceKey> {
  const stored = await readStored();
  const opened = stored && (await openStored(stored));
  if (stored && opened) return { key: opened, id: stored.id };
  // None yet — or Windows refuses it (another PC or Windows account, or a reset): what it sealed is lost here.
  const { ready, ...value } = await newKey();
  const winner = await swapStored(stored?.id, value as StoredKey);
  if (winner.id === value.id) {
    replaced ||= !!stored;
    return { key: ready, id: value.id };
  }
  const theirs = await openStored(winner);
  if (!theirs) throw new Error('This device’s key can’t be opened.');
  return { key: theirs, id: winner.id };
}

/** This device's key (made the first time). */
export function deviceKey(): Promise<DeviceKey> {
  keyPromise ??= loadKey().catch((error: unknown) => {
    keyPromise = null;
    throw error;
  });
  return keyPromise;
}
/** Whether this device's key had to be made again (what was sealed with the old one can't be opened). */
export const deviceKeyReplaced = () => replaced;

export function isSealedLocal(value: unknown): value is SealedLocal {
  const item = value as Partial<SealedLocal> | null;
  return (
    !!item &&
    item.sealedLocal === 1 &&
    typeof item.key === 'string' &&
    typeof item.iv === 'string' &&
    typeof item.data === 'string'
  );
}
/** `place` says where it's kept (store and key), so a sealed value can't be moved to another place and open there. */
const bound = (place: string) => new TextEncoder().encode(`orbit-local:v1|${place}`);

export async function sealLocal(value: unknown, place: string): Promise<SealedLocal> {
  const { key, id } = await deviceKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: bound(place) },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return { sealedLocal: 1, key: id, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}
/**
 * Opens a sealed value kept at `place`. LOST when it never will: sealed with a device key this device no longer has,
 * or damaged or moved. Throws only when this device's key can't be loaded just now — keep the value then.
 */
export async function openLocal<T>(sealed: SealedLocal, place: string): Promise<T | typeof LOST> {
  const { key, id } = await deviceKey();
  if (sealed.key !== id) return LOST;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(sealed.iv), additionalData: bound(place) },
      key,
      fromBase64(sealed.data),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    return LOST;
  }
}

/** Tests only: forget the loaded key (as if Orbit started again). */
export function resetDeviceKeyForTests() {
  keyPromise = null;
  replaced = false;
}
