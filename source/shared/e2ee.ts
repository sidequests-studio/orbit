// End-to-end encryption for direct and group chats (0.68). Shared by the app and by the host's tests.
//
// Only the people in a chat can read it; the host stores what this file produces and can't open it.
// Everything here is the platform's own WebCrypto (browsers, Electron and Node have the same API):
//
// - Every account has one key set, made by its first app: X25519 (to receive chat keys) and Ed25519 (to sign
//   what it writes). The host keeps a copy locked with the account's recovery key, which never leaves the
//   person's devices. A new device unlocks with the recovery key or is approved by a device that has the keys.
// - Every chat has numbered chat keys ("epochs", AES-256-GCM). The member who needs one first makes it and
//   locks a copy for every member's X25519 key. When someone leaves, the next message starts a new epoch.
// - A message is sealed with its chat's current key and signed by its author, so the host can neither read
//   nor forge one, nor move it to another chat or author.

import { storedMime } from './fileLimits';
import { isGifProvenance, type GifProvenance } from './gifCatalog';

const subtle = () => globalThis.crypto.subtle;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const E2EE_VERSION = 1;
/** What the host stores as the readable text of an encrypted message (older apps show it). */
export const E2EE_PLACEHOLDER = '🔒 Encrypted message — update Orbit to read it.';
/** An encrypted message's envelope may hold up to this many characters (text + a small link preview). */
export const MAX_ENVELOPE = 96_000;
/** 0.81.1 (security): an opened message's text may be as long as a readable message's body (the host's 4000). */
export const MAX_MESSAGE_TEXT = 4000;
/** The host's answer (409) when a member left since the chat's newest key was made: the app makes a new key. */
export const E2EE_NEW_KEY_NEEDED = 'This chat needs a new key (someone left). Sending again…';
/** 0.68.3: the host's answer to an app that won't encrypt a call in an encrypted chat (0.68.2 and older). */
export const E2EE_CALLS_NEEDED = 'This call is end-to-end encrypted. Update Orbit to join it.';
/** 0.68.3: what the app says when a host that encrypts calls hands it one that isn't (it never falls back). */
export const E2EE_CALL_NOT_SEALED =
  'This call isn’t end-to-end encrypted. Ask everyone to leave it, then call again.';
/** 0.68.3: the host's random value for one call; it makes every call's keys new even on the same chat key. */
export const CALL_NONCE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ENVELOPE_PREFIX = 'e1.';

/**
 * /roll and /coin go to the host as they are (the host rolls, so the result is fair) — the only text an app still
 * sends readable in an encrypted chat. The same patterns as `rollDice` in server/messageExtras.ts.
 */
export function isHostRoll(text: string) {
  const body = text.trim();
  return (
    /^\/coin\s*$/i.test(body) ||
    /^\/roll(?:\s+(?:(\d{1,4})|(\d{1,2})?d(\d{1,4}))\s*([+-]\s*\d{1,4})?)?\s*$/i.test(body)
  );
}

// ---------- bytes ----------

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const normal = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(normal + '='.repeat((4 - (normal.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
const utf8 = (text: string) => encoder.encode(text);
const random = (length: number) => globalThis.crypto.getRandomValues(new Uint8Array(length));
async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await subtle().digest('SHA-256', bytes));
}
function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

// ---------- account keys ----------

export type AccountKeys = {
  dh: CryptoKeyPair;
  sign: CryptoKeyPair;
  /** Raw public keys, base64url (32 bytes each). */
  dhPublic: string;
  signPublic: string;
};
/** What the host publishes for an account: its public keys, with the signing key vouching for the X25519 key. */
export type PublicAccountKeys = { dh: string; sign: string; proof: string };
/** The private halves, as stored on a device and inside the recovery backup. */
export type ExportedAccountKeys = { v: 1; dh: string; sign: string; dhPublic: string; signPublic: string };

const proofText = (userId: string, dhPublic: string) => utf8(`orbit-e2ee-account:v1|${userId}|${dhPublic}`);

export async function generateAccountKeys(): Promise<AccountKeys> {
  const dh = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const sign = (await subtle().generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return {
    dh,
    sign,
    dhPublic: toBase64(new Uint8Array(await subtle().exportKey('raw', dh.publicKey))),
    signPublic: toBase64(new Uint8Array(await subtle().exportKey('raw', sign.publicKey))),
  };
}
export async function publicAccountKeys(userId: string, keys: AccountKeys): Promise<PublicAccountKeys> {
  const proof = await subtle().sign('Ed25519', keys.sign.privateKey, proofText(userId, keys.dhPublic));
  return { dh: keys.dhPublic, sign: keys.signPublic, proof: toBase64(new Uint8Array(proof)) };
}
/** Checks that a published key set belongs together (the signing key vouches for the X25519 key). */
export async function verifyPublicAccountKeys(userId: string, keys: PublicAccountKeys) {
  try {
    const sign = await importSignPublic(keys.sign);
    return await subtle().verify('Ed25519', sign, fromBase64(keys.proof), proofText(userId, keys.dh));
  } catch {
    return false;
  }
}
export async function exportAccountKeys(keys: AccountKeys): Promise<ExportedAccountKeys> {
  return {
    v: 1,
    dh: toBase64(new Uint8Array(await subtle().exportKey('pkcs8', keys.dh.privateKey))),
    sign: toBase64(new Uint8Array(await subtle().exportKey('pkcs8', keys.sign.privateKey))),
    dhPublic: keys.dhPublic,
    signPublic: keys.signPublic,
  };
}
export async function importAccountKeys(exported: ExportedAccountKeys): Promise<AccountKeys> {
  const dhPrivate = await subtle().importKey('pkcs8', fromBase64(exported.dh), { name: 'X25519' }, true, [
    'deriveBits',
  ]);
  const signPrivate = await subtle().importKey(
    'pkcs8',
    fromBase64(exported.sign),
    { name: 'Ed25519' },
    true,
    ['sign'],
  );
  const dhPublic = await importDhPublic(exported.dhPublic);
  const signPublic = await importSignPublic(exported.signPublic);
  // The halves must belong together: sign and verify, and agree with ourselves.
  const probe = random(16);
  const signature = await subtle().sign('Ed25519', signPrivate, probe);
  if (!(await subtle().verify('Ed25519', signPublic, signature, probe)))
    throw new E2eeError('These keys don’t belong together.');
  return {
    dh: { privateKey: dhPrivate, publicKey: dhPublic },
    sign: { privateKey: signPrivate, publicKey: signPublic },
    dhPublic: exported.dhPublic,
    signPublic: exported.signPublic,
  };
}
const publicKeyCache = new Map<string, Promise<CryptoKey>>();
function importDhPublic(raw: string) {
  const key = `dh:${raw}`;
  if (!publicKeyCache.has(key))
    publicKeyCache.set(key, subtle().importKey('raw', fromBase64(raw), { name: 'X25519' }, true, []));
  return publicKeyCache.get(key)!;
}
function importSignPublic(raw: string) {
  const key = `sign:${raw}`;
  if (!publicKeyCache.has(key))
    publicKeyCache.set(
      key,
      subtle().importKey('raw', fromBase64(raw), { name: 'Ed25519' }, true, ['verify']),
    );
  return publicKeyCache.get(key)!;
}

export class E2eeError extends Error {}

// ---------- recovery key ----------
// 30 random bytes + a 2-byte checksum, written as 52 Crockford base32 characters in 13 groups of four:
// "7KQ2-…". Typing mistakes are caught by the checksum; O/I/L are read as 0/1/1.

const BASE32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export async function newRecoveryKey(): Promise<string> {
  const secret = random(30);
  const check = (await sha256(secret)).subarray(0, 2);
  const bytes = concat(secret, check);
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out.match(/.{1,4}/g)!.join('-');
}
/** The 30 secret bytes of a typed recovery key, or null when it isn't one (wrong length or checksum). */
export async function readRecoveryKey(typed: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const clean = typed
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V');
  if (clean.length !== 52 || [...clean].some((character) => !BASE32.includes(character))) return null;
  const bytes = new Uint8Array(32);
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const character of clean) {
    value = (value << 5) | BASE32.indexOf(character);
    bits += 5;
    if (bits >= 8 && index < 32) {
      bytes[index++] = (value >>> (bits - 8)) & 255;
      bits -= 8;
    }
  }
  const secret = bytes.slice(0, 30);
  const check = (await sha256(secret)).subarray(0, 2);
  return check[0] === bytes[30] && check[1] === bytes[31] ? secret : null;
}

async function hkdfKey(secret: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, info: string) {
  const base = await subtle().importKey('raw', secret, 'HKDF', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** The account's private keys locked with its recovery key — what the host keeps (it can't open it). */
export type KeyBackup = { v: 1; iv: string; data: string };
const backupInfo = (userId: string) => `orbit-e2ee-backup:v1|${userId}`;

export async function lockBackup(userId: string, recoveryKey: string, keys: AccountKeys): Promise<KeyBackup> {
  const secret = await readRecoveryKey(recoveryKey);
  if (!secret) throw new E2eeError('That recovery key isn’t valid.');
  const key = await hkdfKey(secret, utf8(userId), backupInfo(userId));
  const iv = random(12);
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8(backupInfo(userId)) },
    key,
    utf8(JSON.stringify(await exportAccountKeys(keys))),
  );
  return { v: 1, iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}
export async function openBackup(
  userId: string,
  recoveryKey: string,
  backup: KeyBackup,
): Promise<AccountKeys> {
  const secret = await readRecoveryKey(recoveryKey);
  if (!secret) throw new E2eeError('That isn’t a recovery key. Check it and try again.');
  const key = await hkdfKey(secret, utf8(userId), backupInfo(userId));
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(backup.iv), additionalData: utf8(backupInfo(userId)) },
      key,
      fromBase64(backup.data),
    );
  } catch {
    throw new E2eeError('That recovery key doesn’t open this account’s keys.');
  }
  return importAccountKeys(JSON.parse(decoder.decode(plain)) as ExportedAccountKeys);
}

/** A new backup (a new recovery key) must be signed by the account's keys, so a stolen sign-in can't replace it. */
const backupUpdateText = (userId: string, backup: KeyBackup) =>
  utf8(`orbit-e2ee-backup-update:v1|${userId}|${backup.iv}|${backup.data}`);
export async function signBackupUpdate(userId: string, backup: KeyBackup, keys: AccountKeys) {
  return toBase64(
    new Uint8Array(await subtle().sign('Ed25519', keys.sign.privateKey, backupUpdateText(userId, backup))),
  );
}
export async function verifyBackupUpdate(
  userId: string,
  backup: KeyBackup,
  signature: string,
  signKey: string,
) {
  try {
    return await subtle().verify(
      'Ed25519',
      await importSignPublic(signKey),
      fromBase64(signature),
      backupUpdateText(userId, backup),
    );
  } catch {
    return false;
  }
}

// ---------- chat keys ----------

/** A chat key locked for one member: an ephemeral X25519 key, the locked key, and who locked it (signed). */
export type WrappedChatKey = { eph: string; iv: string; data: string; by: string; sig: string };
const wrapInfo = (chatId: string, epoch: number, recipientId: string) =>
  `orbit-e2ee-chat-key:v1|${chatId}|${epoch}|${recipientId}`;
const wrapSigned = (
  chatId: string,
  epoch: number,
  recipientId: string,
  wrapped: Omit<WrappedChatKey, 'sig'>,
) =>
  utf8(`${wrapInfo(chatId, epoch, recipientId)}|${wrapped.by}|${wrapped.eph}|${wrapped.iv}|${wrapped.data}`);

export function newChatKey(): Uint8Array<ArrayBuffer> {
  return random(32);
}

/**
 * 0.81.1 (security): what an epoch's maker commits to when making it (the host keeps it beside the epoch). A copy that
 * opens to any other key — a member who locked someone a different one — is dropped like a broken copy.
 */
export async function chatKeyCommit(chatKey: Uint8Array<ArrayBuffer>, chatId: string, epoch: number) {
  return toBase64(await sha256(concat(utf8(`orbit-e2ee-key-commit:v1|${chatId}|${epoch}|`), chatKey)));
}

async function agree(privateKey: CryptoKey, publicKey: CryptoKey) {
  return new Uint8Array(await subtle().deriveBits({ name: 'X25519', public: publicKey }, privateKey, 256));
}

export async function wrapChatKey(
  chatKey: Uint8Array<ArrayBuffer>,
  chat: { chatId: string; epoch: number },
  recipient: { userId: string; dh: string },
  author: { userId: string; keys: AccountKeys },
): Promise<WrappedChatKey> {
  const eph = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const ephRaw = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const shared = await agree(eph.privateKey, await importDhPublic(recipient.dh));
  const info = wrapInfo(chat.chatId, chat.epoch, recipient.userId);
  const key = await hkdfKey(shared, ephRaw, info);
  const iv = random(12);
  const data = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: utf8(info) }, key, chatKey);
  const wrapped = {
    eph: toBase64(ephRaw),
    iv: toBase64(iv),
    data: toBase64(new Uint8Array(data)),
    by: author.userId,
  };
  const sig = await subtle().sign(
    'Ed25519',
    author.keys.sign.privateKey,
    wrapSigned(chat.chatId, chat.epoch, recipient.userId, wrapped),
  );
  return { ...wrapped, sig: toBase64(new Uint8Array(sig)) };
}

/** Opens a chat key locked for us. `signerKey` is the published signing key of `wrapped.by`. */
export async function unwrapChatKey(
  wrapped: WrappedChatKey,
  chat: { chatId: string; epoch: number },
  me: { userId: string; keys: AccountKeys },
  signerKey: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const valid = await subtle()
    .verify(
      'Ed25519',
      await importSignPublic(signerKey),
      fromBase64(wrapped.sig),
      wrapSigned(chat.chatId, chat.epoch, me.userId, wrapped),
    )
    .catch(() => false);
  if (!valid) throw new E2eeError('A chat key wasn’t signed by a member of the chat.');
  const ephRaw = fromBase64(wrapped.eph);
  const shared = await agree(me.keys.dh.privateKey, await importDhPublic(wrapped.eph));
  const info = wrapInfo(chat.chatId, chat.epoch, me.userId);
  const key = await hkdfKey(shared, ephRaw, info);
  try {
    return new Uint8Array(
      await subtle().decrypt(
        { name: 'AES-GCM', iv: fromBase64(wrapped.iv), additionalData: utf8(info) },
        key,
        fromBase64(wrapped.data),
      ),
    );
  } catch {
    throw new E2eeError('A chat key couldn’t be opened with this account’s keys.');
  }
}

// ---------- messages ----------

/** What an encrypted message carries inside. */
export type SealedContent = {
  /** The text, as the author wrote it. */
  text: string;
  /** Mentions, with offsets into `text` (the same shape the host used to work out). */
  mentions?: { kind: 'user' | 'role'; id: string; start: number; end: number }[];
  /** A link preview the author's app made, so readers fetch nothing (title, site, a small picture). */
  preview?: SealedPreview;
  /** 0.68.1: the message's files — each one's key and real name (the host holds only sealed bytes). */
  files?: SealedFile[];
  /** 0.68.4: a forum post's title (server channels). */
  title?: string;
};
export type SealedPreview = {
  url: string;
  kind?: 'page' | 'gif' | 'video' | 'image';
  title?: string;
  description?: string;
  site?: string;
  /** A small picture as a data: URL (made by the author's app), or the host's signed picture address. */
  image?: string;
};
export type Envelope = {
  /** Chat id. */
  c: string;
  /** Epoch of the chat key. */
  k: number;
  /** Author's user id. */
  a: string;
  /** The message's client nonce (its idempotency key), so the host can't replay it as another message. */
  n: string;
  iv: string;
  x: string;
  /** Ed25519 signature by the author over everything above. */
  s: string;
};
const envelopeAad = (envelope: Pick<Envelope, 'c' | 'k' | 'a' | 'n'>) =>
  utf8(`orbit-e2ee-message:v1|${envelope.c}|${envelope.k}|${envelope.a}|${envelope.n}`);
const envelopeSigned = (envelope: Omit<Envelope, 's'>) =>
  concat(envelopeAad(envelope), utf8(`|${envelope.iv}|${envelope.x}`));

const chatKeyCache = new WeakMap<Uint8Array, Promise<CryptoKey>>();
function aesKey(raw: Uint8Array<ArrayBuffer>) {
  let key = chatKeyCache.get(raw);
  if (!key) {
    key = subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
    chatKeyCache.set(raw, key);
  }
  return key;
}

export async function sealMessage(
  content: SealedContent,
  context: { chatId: string; epoch: number; chatKey: Uint8Array<ArrayBuffer>; nonce: string },
  author: { userId: string; keys: AccountKeys },
): Promise<string> {
  const header = { c: context.chatId, k: context.epoch, a: author.userId, n: context.nonce };
  const iv = random(12);
  const x = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: envelopeAad(header) },
    await aesKey(context.chatKey),
    utf8(JSON.stringify(content)),
  );
  const unsigned = { ...header, iv: toBase64(iv), x: toBase64(new Uint8Array(x)) };
  const s = await subtle().sign('Ed25519', author.keys.sign.privateKey, envelopeSigned(unsigned));
  const text =
    ENVELOPE_PREFIX + toBase64(utf8(JSON.stringify({ ...unsigned, s: toBase64(new Uint8Array(s)) })));
  if (text.length > MAX_ENVELOPE) throw new E2eeError('This message is too long to encrypt.');
  return text;
}

/** Reads an envelope's header without opening it (null when it isn't one). */
export function readEnvelope(text: unknown): Envelope | null {
  if (typeof text !== 'string' || !text.startsWith(ENVELOPE_PREFIX) || text.length > MAX_ENVELOPE)
    return null;
  try {
    const value = JSON.parse(decoder.decode(fromBase64(text.slice(ENVELOPE_PREFIX.length)))) as Envelope;
    if (
      typeof value.c !== 'string' ||
      !Number.isSafeInteger(value.k) ||
      value.k < 1 ||
      typeof value.a !== 'string' ||
      typeof value.n !== 'string' ||
      typeof value.iv !== 'string' ||
      typeof value.x !== 'string' ||
      typeof value.s !== 'string'
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

/** Opens a message. `authorKey` is the author's published signing key. Throws when anything doesn't match. */
export async function openMessage(
  envelope: Envelope,
  chatKey: Uint8Array<ArrayBuffer>,
  authorKey: string,
): Promise<SealedContent> {
  const { s, ...unsigned } = envelope;
  const valid = await subtle()
    .verify('Ed25519', await importSignPublic(authorKey), fromBase64(s), envelopeSigned(unsigned))
    .catch(() => false);
  if (!valid) throw new E2eeError('This message’s signature doesn’t match its author.');
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(envelope.iv), additionalData: envelopeAad(envelope) },
      await aesKey(chatKey),
      fromBase64(envelope.x),
    );
  } catch {
    throw new E2eeError('This message couldn’t be opened with its chat key.');
  }
  const content = JSON.parse(decoder.decode(plain)) as SealedContent;
  if (typeof content.text !== 'string') throw new E2eeError('This message is damaged.');
  // 0.81.1 (security): the host can't hold sealed text to a readable message's limit (Orbit's composer keeps to it);
  // ~70,000 characters of `*_` held every reader's app in Markdown for tens of seconds, each time it was shown.
  if (content.text.length > MAX_MESSAGE_TEXT) throw new E2eeError('This message is too long to show.');
  // 0.81.1 (security): the host can't check what's sealed, and the preview is shown as it comes — a title that was
  // an object broke the whole app of everyone in the chat.
  if (content.preview !== undefined) content.preview = readSealedPreview(content.preview);
  return content;
}

const PREVIEW_KINDS: unknown[] = ['page', 'gif', 'video', 'image'];
/** 0.81.1 (security): a sealed link preview with only its well-formed fields; none without an address. */
function readSealedPreview(value: unknown): SealedPreview | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  if (typeof item.url !== 'string') return undefined;
  // 0.81.1 (security): words cut to what the author's app sends (client/e2ee.ts previewFor), however long a changed
  // app made them.
  const text = (field: unknown, max: number) => (typeof field === 'string' ? field.slice(0, max) : undefined);
  return {
    url: item.url,
    kind: PREVIEW_KINDS.includes(item.kind) ? (item.kind as SealedPreview['kind']) : undefined,
    title: text(item.title, 300),
    description: text(item.description, 500),
    site: text(item.site, 100),
    image: text(item.image, MAX_ENVELOPE),
  };
}

// ---------- files (0.68.1) ----------
// A file sent in an encrypted chat is sealed on the sender's device with a key of its own (AES-256-GCM, made for
// that one file) and uploaded as unreadable bytes under a random name. The key and the file's real name, type and
// size travel inside the message's envelope (`SealedContent.files`), so only the chat's members can open it.
// A file is sealed in pieces of 1 MiB, each numbered and the last one marked, so the host can't cut, reorder or
// swap pieces without the app noticing — and a big file never has to sit in memory whole.

/** The type the host stores a sealed upload under (it can't tell a picture from a document). */
export const SEALED_MIME = 'application/vnd.orbit.sealed';
/** The host's answer to an app that sends a readable file into an encrypted chat. */
export const E2EE_FILES_NEEDED = 'This chat is end-to-end encrypted. Update Orbit to send files in it.';
export const FILE_PIECE = 1024 * 1024;
const PIECE_SEAL = 16;
/** A sealed upload's name on the host: random, says nothing about the file. */
export const SEALED_TAG = /^[A-Za-z0-9_-]{22}$/;

export type SealedFile = {
  /** The name the host knows the sealed upload by. */
  tag: string;
  /** The file's own key (32 bytes, base64url). */
  key: string;
  name: string;
  mime: string;
  /** The real size in bytes. */
  size: number;
  /** A picture's or video's size on screen, so its space is kept before it's opened. */
  width?: number;
  height?: number;
  /** A tiny blurred picture (a data: URL) shown until the file is opened. */
  thumb?: string;
  /** Sent from the saved GIFs and stickers. */
  kind?: 'gif' | 'sticker';
  /** 0.80.1: a catalog GIF's credit (author, licence, source), shown under it as in a readable chat. */
  provenance?: GifProvenance;
};

export const filePieces = (size: number) => Math.max(1, Math.ceil(size / FILE_PIECE));
/** How many bytes a file of `size` takes once sealed (what the host stores). */
export const sealedSize = (size: number) => size + PIECE_SEAL * filePieces(size);
export function newFileKey() {
  return { tag: toBase64(random(16)), key: toBase64(random(32)) };
}
const DAMAGED_FILE = 'This file was changed or cut on the way, so it isn’t opened.';
function pieceNonce(index: number) {
  // A key seals one file only, so counting the pieces is a safe nonce.
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setUint32(8, index);
  return nonce;
}
const pieceAad = (index: number, last: boolean) => utf8(`orbit-e2ee-file:v1|${index}|${last ? 1 : 0}`);
function importFileKey(key: string) {
  const raw = fromBase64(key);
  if (raw.length !== 32) throw new E2eeError(DAMAGED_FILE);
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Seals a file with its own key. The result is what's uploaded. */
export async function sealFile(
  file: Blob,
  key: string,
  onProgress?: (fraction: number) => void,
): Promise<Blob> {
  const aes = await importFileKey(key);
  const count = filePieces(file.size);
  const parts: Blob[] = [];
  for (let index = 0; index < count; index += 1) {
    const plain = await file.slice(index * FILE_PIECE, (index + 1) * FILE_PIECE).arrayBuffer();
    const sealed = await subtle().encrypt(
      { name: 'AES-GCM', iv: pieceNonce(index), additionalData: pieceAad(index, index === count - 1) },
      aes,
      plain,
    );
    parts.push(new Blob([sealed]));
    onProgress?.((index + 1) / count);
  }
  return new Blob(parts, { type: SEALED_MIME });
}

async function* blobPieces(blob: Blob) {
  const step = FILE_PIECE + PIECE_SEAL;
  for (let offset = 0; offset < blob.size; offset += step)
    yield new Uint8Array(await blob.slice(offset, offset + step).arrayBuffer());
}
/**
 * Opens a sealed file as its bytes arrive (a download's stream, or a Blob). Returns the file in pieces, ready
 * for `new Blob(pieces)`. Throws when a piece was changed, moved or is missing.
 */
export async function openFile(
  sealed: AsyncIterable<Uint8Array> | Blob,
  file: Pick<SealedFile, 'key' | 'size'>,
  onProgress?: (fraction: number) => void,
): Promise<Blob[]> {
  if (!Number.isSafeInteger(file.size) || file.size < 0) throw new E2eeError(DAMAGED_FILE);
  const aes = await importFileKey(file.key);
  const count = filePieces(file.size);
  const total = sealedSize(file.size);
  const lengthOf = (index: number) =>
    (index === count - 1 ? file.size - index * FILE_PIECE : FILE_PIECE) + PIECE_SEAL;
  const pieces: Blob[] = [];
  let index = 0;
  let received = 0;
  let pending = new Uint8Array(lengthOf(0));
  let filled = 0;
  for await (const bytes of sealed instanceof Blob ? blobPieces(sealed) : sealed) {
    received += bytes.length;
    if (received > total) throw new E2eeError(DAMAGED_FILE);
    let offset = 0;
    while (offset < bytes.length) {
      const take = Math.min(pending.length - filled, bytes.length - offset);
      pending.set(bytes.subarray(offset, offset + take), filled);
      filled += take;
      offset += take;
      if (filled < pending.length) continue;
      let plain: ArrayBuffer;
      try {
        plain = await subtle().decrypt(
          { name: 'AES-GCM', iv: pieceNonce(index), additionalData: pieceAad(index, index === count - 1) },
          aes,
          pending,
        );
      } catch {
        throw new E2eeError(DAMAGED_FILE);
      }
      pieces.push(new Blob([plain]));
      index += 1;
      filled = 0;
      if (index < count) pending = new Uint8Array(lengthOf(index));
    }
    onProgress?.(received / total);
  }
  if (index !== count || received !== total) throw new E2eeError(DAMAGED_FILE);
  return pieces;
}

const THUMB = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$/;
/** A file name as another person's app sent it, made safe to show and to save under. */
export function safeFileName(name: unknown) {
  const cleaned = (typeof name === 'string' ? name : '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩/\\]/g, '')
    .trim();
  const characters = Array.from(cleaned);
  if (characters.length <= 180) return cleaned || 'file';
  const extension = cleaned.match(/\.[a-zA-Z0-9]{1,16}$/)?.[0] ?? '';
  return characters.slice(0, 180 - extension.length).join('') + extension;
}
/** The files an opened message names, checked (they come from someone else's app). Bad entries are dropped. */
export function readSealedFiles(value: unknown): SealedFile[] {
  if (!Array.isArray(value)) return [];
  const files: SealedFile[] = [];
  for (const item of value.slice(0, 10) as Partial<SealedFile>[]) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.tag !== 'string' || !SEALED_TAG.test(item.tag)) continue;
    if (typeof item.key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(item.key)) continue;
    if (!Number.isSafeInteger(item.size) || item.size! <= 0) continue;
    const side = (length: unknown) =>
      Number.isSafeInteger(length) && (length as number) > 0 && (length as number) <= 65_536
        ? (length as number)
        : undefined;
    const width = side(item.width);
    const height = side(item.height);
    files.push({
      tag: item.tag,
      key: item.key,
      name: safeFileName(item.name),
      // Only the types a readable upload keeps (never a web page or SVG that could run in Orbit).
      mime: storedMime(item.mime),
      size: item.size!,
      ...(width && height ? { width, height } : {}),
      ...(typeof item.thumb === 'string' && item.thumb.length <= 12_000 && THUMB.test(item.thumb)
        ? { thumb: item.thumb }
        : {}),
      ...(item.kind === 'gif' || item.kind === 'sticker' ? { kind: item.kind } : {}),
      ...(isGifProvenance(item.provenance) ? { provenance: item.provenance } : {}),
    });
  }
  return files;
}

// ---------- approving a new device ----------
// The new device makes a one-time X25519 key and shows a code made from it. The person types that code on a device
// that has the keys; that device checks it against the key the host passed on (so a key swapped by the host is
// caught), then locks the account keys for it.

export type DeviceRequestKey = { pair: CryptoKeyPair; publicKey: string };
export async function newDeviceRequestKey(): Promise<DeviceRequestKey> {
  const pair = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  return { pair, publicKey: toBase64(new Uint8Array(await subtle().exportKey('raw', pair.publicKey))) };
}
const APPROVAL_CODE_LENGTH = 16;
export async function approvalCode(requestId: string, publicKey: string): Promise<string> {
  // 0.68.5: 16 base32 characters (80 bits), like the recovery key's. The host chooses the request id, so with the
  // 12 digits before (about 40 bits) a dishonest host could search for an id that gives its own key the same code
  // (minutes on a graphics card); 80 bits is out of reach.
  const hash = await sha256(utf8(`orbit-e2ee-approve:v2|${requestId}|${publicKey}`));
  let value = 0n;
  for (const byte of hash.subarray(0, 10)) value = (value << 8n) | BigInt(byte);
  let out = '';
  for (let at = 0; at < APPROVAL_CODE_LENGTH; at++) {
    out = BASE32[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out.match(/.{4}/g)!.join('-');
}
/** A typed code as compared: case, spaces and dashes don't matter; O/I/L/U read as 0/1/1/V. */
const codeText = (code: string) =>
  code.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
export const approvalCodeReady = (typed: string) => codeText(typed).length === APPROVAL_CODE_LENGTH;
export const sameCode = (a: string, b: string) =>
  codeText(a).length === APPROVAL_CODE_LENGTH && codeText(a) === codeText(b);

export type DeviceGrant = { eph: string; iv: string; data: string };
const grantInfo = (userId: string, requestId: string) => `orbit-e2ee-grant:v1|${userId}|${requestId}`;
export async function grantDevice(
  userId: string,
  requestId: string,
  requestPublicKey: string,
  keys: AccountKeys,
): Promise<DeviceGrant> {
  const eph = (await subtle().generateKey({ name: 'X25519' }, true, ['deriveBits'])) as CryptoKeyPair;
  const ephRaw = new Uint8Array(await subtle().exportKey('raw', eph.publicKey));
  const shared = await agree(eph.privateKey, await importDhPublic(requestPublicKey));
  const key = await hkdfKey(shared, ephRaw, grantInfo(userId, requestId));
  const iv = random(12);
  const data = await subtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: utf8(grantInfo(userId, requestId)) },
    key,
    utf8(JSON.stringify(await exportAccountKeys(keys))),
  );
  return { eph: toBase64(ephRaw), iv: toBase64(iv), data: toBase64(new Uint8Array(data)) };
}
export async function openGrant(
  userId: string,
  requestId: string,
  request: DeviceRequestKey,
  grant: DeviceGrant,
): Promise<AccountKeys> {
  const ephRaw = fromBase64(grant.eph);
  const shared = await agree(request.pair.privateKey, await importDhPublic(grant.eph));
  const key = await hkdfKey(shared, ephRaw, grantInfo(userId, requestId));
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: fromBase64(grant.iv), additionalData: utf8(grantInfo(userId, requestId)) },
      key,
      fromBase64(grant.data),
    );
  } catch {
    throw new E2eeError('The approval couldn’t be opened on this device.');
  }
  return importAccountKeys(JSON.parse(decoder.decode(plain)) as ExportedAccountKeys);
}

// ---------- safety numbers ----------
/** 60 digits two people can compare to know nobody swapped their keys (the same on both sides). */
export async function safetyNumber(a: { userId: string; sign: string }, b: { userId: string; sign: string }) {
  const [first, second] = [a, b].sort((x, y) => (x.userId < y.userId ? -1 : 1));
  const hash = await sha256(
    utf8(`orbit-e2ee-safety:v1|${first.userId}|${first.sign}|${second.userId}|${second.sign}`),
  );
  const digits: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const chunk = (hash[index * 2] << 8) | hash[index * 2 + 1];
    digits.push(String(chunk % 100000).padStart(5, '0'));
  }
  return digits.join(' ');
}

// ---------- calls (0.68.3) ----------
/**
 * What a call in an encrypted chat is sealed with, all from the chat key the call is pinned to (the host names that
 * key's number and the call's random value in the call ticket, so everyone in the call derives the same): LiveKit's
 * frame key, the key that proves a direct call's connection fingerprints, and the 8-digit code everyone in it sees.
 */
export type CallSecrets = { media: ArrayBuffer; proof: CryptoKey; code: string };
export async function callSecrets(
  chatKey: Uint8Array<ArrayBuffer>,
  at: { chatId: string; epoch: number; nonce: string },
): Promise<CallSecrets> {
  const base = await subtle().importKey('raw', chatKey, 'HKDF', false, ['deriveBits', 'deriveKey']);
  const salt = utf8(`orbit-e2ee-call:v1|${at.chatId}|${at.epoch}|${at.nonce}`);
  const step = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) });
  const media = await subtle().deriveBits(step('media'), base, 256);
  const proof = await subtle().deriveKey(
    step('proof'),
    base,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
  // 48 bits stay exact in a JS number; the remainder's bias over 10^8 is negligible.
  let value = 0;
  for (const byte of new Uint8Array(await subtle().deriveBits(step('code'), base, 48)))
    value = value * 256 + byte;
  const digits = String(value % 100_000_000).padStart(8, '0');
  return { media, proof, code: `${digits.slice(0, 4)} ${digits.slice(4)}` };
}
/** A direct call's encryption rests on the DTLS fingerprints in its connection setup (SDP), which the host relays. */
export const sdpFingerprints = (sdp: string) =>
  [...sdp.matchAll(/^a=fingerprint:(.+)$/gm)]
    .map((match) => match[1].trim().toLowerCase())
    .sort()
    .join('|');
const descriptionText = (type: string, sdp: string) =>
  utf8(`orbit-e2ee-call-sdp:v1|${type}|${sdpFingerprints(sdp)}`);
/** Proves a connection setup came from someone holding the call's key, so the host can't swap in its own fingerprint. */
export async function proveDescription(proof: CryptoKey, description: { type: string; sdp?: string }) {
  const signature = await subtle().sign(
    'HMAC',
    proof,
    descriptionText(description.type, description.sdp ?? ''),
  );
  return toBase64(new Uint8Array(signature));
}
export async function checkDescription(
  proof: CryptoKey,
  description: { type: string; sdp?: string },
  signature: unknown,
): Promise<boolean> {
  if (typeof signature !== 'string' || !sdpFingerprints(description.sdp ?? '')) return false;
  try {
    return await subtle().verify(
      'HMAC',
      proof,
      fromBase64(signature),
      descriptionText(description.type, description.sdp ?? ''),
    );
  } catch {
    return false;
  }
}
