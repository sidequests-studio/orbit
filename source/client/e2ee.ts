// 0.68 (Day 1, 3 Dec 2026): end-to-end encryption in the app — keys on this device, chat keys, sealing what's
// sent and opening what arrives. The crypto itself is shared/e2ee.ts; the screens are E2eeScreens.tsx.
//
// Where it hooks in: every answer from the host passes `openResponse` (api.ts), so any screen that shows a
// message gets its text without knowing about encryption; every send to a direct or group chat goes through
// `sealFor` (the offline queue, edits, forwards, scheduled messages).
import { openDB, type DBSchema } from 'idb';
import { create } from 'zustand';
import * as E from '../shared/e2ee';
import { parsePoll } from '../shared/pollFormat';
import { storedMime } from '../shared/fileLimits';
import type { Attachment, CallChatLine, E2eeChatState, E2eePoll, LinkPreview, MentionRef } from '../shared/types';
import { api, ApiError, patch, post, setResponseOpener } from './api';
import { isSealedLocal, LOST, openLocal, sealLocal, type SealedLocal } from './localSeal';

export type E2eeStatus = 'off' | 'checking' | 'locked' | 'ready' | 'error';
export type DeviceRequest = {
  id: string;
  publicKey: string;
  device: string;
  createdAt: number;
  expiresAt: number;
};
type E2eeState = {
  status: E2eeStatus;
  userId: string | null;
  /** A recovery key to show once (after setting up or making a new one). Never stored. */
  recoveryToShow: string | null;
  /** People whose keys changed while we knew them (Signal's "safety number changed"). */
  keyChanges: { userId: string; at: number }[];
  /** Other devices of yours asking for the keys. */
  deviceRequests: DeviceRequest[];
  /** The person chose "Not now" on the unlock screen. */
  unlockDismissed: boolean;
  error: string | null;
  /** Bumped whenever chat keys arrive, so screens open what was waiting. */
  revision: number;
};
export const useE2ee = create<E2eeState>(() => ({
  status: 'off',
  userId: null,
  recoveryToShow: null,
  keyChanges: [],
  deviceRequests: [],
  unlockDismissed: false,
  error: null,
  revision: 0,
}));
const set = useE2ee.setState;
const state = () => useE2ee.getState();
/** 0.68.4: a sealed forum post's title, as long as the host allows titles (`MAX_TITLE` in server/channelModes.ts). */
const TITLE_LIMIT = 100;

// ---------- this device's key store ----------
/** A contact's keys as first seen. `confirmedAt`: the person said a change was really them (checked in person). */
type Pin = {
  sign: string;
  dh: string;
  seenAt: number;
  changedAt?: number;
  confirmedAt?: number;
  earlier?: string[];
};
const unconfirmed = (pin: Pin | undefined) => !!pin?.changedAt && (pin.confirmedAt ?? 0) < pin.changedAt;
interface KeyDb extends DBSchema {
  accounts: { key: string; value: E.ExportedAccountKeys | SealedLocal };
  chatKeys: { key: string; value: string | SealedLocal };
  pins: { key: string; value: Pin };
  /** 0.68.1: files sealed and uploaded here, waiting to be sent (upload id → the file's key and real name). */
  files: { key: string; value: E.SealedFile | SealedLocal };
}
/** 0.68.5: private keys, chat keys and file keys are sealed with this device's key; contacts' public keys aren't secret. */
const SEALED_STORES: ReadonlySet<string> = new Set(['accounts', 'chatKeys', 'files']);
const STORES = ['accounts', 'chatKeys', 'pins', 'files'] as const;
type StoreName = (typeof STORES)[number];
const dbPromise =
  typeof indexedDB === 'undefined'
    ? null
    : openDB<KeyDb>('orbit-e2ee', 2, {
        upgrade(db) {
          for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
        },
      }).catch(() => null);
const memory = new Map<string, unknown>(); // tests, and browsers that refuse IndexedDB
/**
 * What's stored, opened: a value kept readable by 0.68.4 and before is sealed on the way; one sealed with a device key
 * this device no longer has (another PC or Windows account) is dropped, as if it had never been here.
 */
async function opened<T>(name: StoreName, key: string, value: unknown): Promise<T | undefined> {
  if (value === undefined || !SEALED_STORES.has(name)) return value as T | undefined;
  if (!isSealedLocal(value)) {
    await sealLocal(value, `${name}|${key}`)
      .then((sealed) => storeSwap(name, key, (now) => now !== undefined && !isSealedLocal(now), sealed))
      .catch(() => {}); // sealed next time
    return value as T;
  }
  // Throws (keeping it) when this device's key can't be loaded just now.
  const item = await openLocal<T>(value, `${name}|${key}`);
  if (item !== LOST) return item;
  await storeSwap(name, key, (now) => isSealedLocal(now) && now.iv === value.iv).catch(() => {});
  return undefined;
}
/** Writes `next` (deletes, when there's none) only if the entry still passes `still`: a migration or clean-up mustn't
 * undo a write made meanwhile. */
async function storeSwap(name: StoreName, key: string, still: (now: unknown) => boolean, next?: unknown) {
  const db = await dbPromise;
  if (!db) {
    if (!still(memory.get(`${name}|${key}`))) return;
    if (next === undefined) memory.delete(`${name}|${key}`);
    else memory.set(`${name}|${key}`, next);
    return;
  }
  const tx = db.transaction(name, 'readwrite');
  if (still(await tx.store.get(key)))
    await (next === undefined ? tx.store.delete(key) : tx.store.put(next as never, key));
  await tx.done;
}
async function storeGet<T>(name: StoreName, key: string): Promise<T | undefined> {
  const db = await dbPromise;
  return opened<T>(name, key, db ? await db.get(name, key) : memory.get(`${name}|${key}`));
}
async function storePut(name: StoreName, key: string, value: unknown) {
  const stored = SEALED_STORES.has(name) ? await sealLocal(value, `${name}|${key}`) : value;
  const db = await dbPromise;
  if (db) await db.put(name, stored as never, key);
  else memory.set(`${name}|${key}`, stored);
}
async function storeEntries<T>(name: StoreName, prefix: string): Promise<[string, T][]> {
  const db = await dbPromise;
  let found: [string, unknown][];
  if (db) {
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    const [keys, values] = await Promise.all([db.getAllKeys(name, range), db.getAll(name, range)]);
    found = keys.map((key, index) => [String(key), values[index]]);
  } else
    found = [...memory.entries()]
      .filter(([key]) => key.startsWith(`${name}|${prefix}`))
      .map(([key, value]) => [key.slice(name.length + 1), value]);
  const result: [string, T][] = [];
  for (const [key, value] of found) {
    const item = await opened<T>(name, key, value);
    if (item !== undefined) result.push([key, item]);
  }
  return result;
}
/** 0.68.5: seals every key 0.68.4 and before kept readable on this device (every account's, not only this one's). */
async function sealOldLocalKeys() {
  for (const name of SEALED_STORES) await storeEntries(name as StoreName, '');
}
async function storeDelete(name: StoreName, key: string) {
  const db = await dbPromise;
  if (db) await db.delete(name, key);
  else memory.delete(`${name}|${key}`);
}
async function storeDeletePrefix(name: StoreName, prefix: string) {
  const db = await dbPromise;
  if (db) {
    const keys = await db.getAllKeys(name, IDBKeyRange.bound(prefix, `${prefix}￿`));
    await Promise.all(keys.map((key) => db.delete(name, key)));
  } else for (const key of [...memory.keys()]) if (key.startsWith(`${name}|${prefix}`)) memory.delete(key);
}
/**
 * Signing out leaves nothing readable on this device: every account's keys, chat keys and remembered contacts go
 * (like the cached messages). Signing in again means the recovery key or approving from another device.
 */
export async function forgetE2eeKeys() {
  stop();
  memory.clear();
  const db = await dbPromise;
  if (db) await Promise.all(STORES.map((name) => db.clear(name)));
}

// ---------- session ----------
let keys: E.AccountKeys | null = null;
let me: string | null = null;
const chatKeyMemo = new Map<string, Uint8Array<ArrayBuffer>>();
const chatStates = new Map<string, { at: number; value: Promise<E2eeChatState> }>();
const publicKeys = new Map<string, Promise<E.PublicAccountKeys | null>>();
const healedAt = new Map<string, number>();
/** 0.80: when this app last asked the members for a chat's key it lacks. */
const askedAt = new Map<string, number>();
/** Messages already opened in this session (envelope → content), so scrolling back doesn't open them again. */
const quickCache = new Map<string, { content: E.SealedContent }>();
/** 0.68.1: files sealed here and not sent yet (upload id → key and real name); also kept on this device. */
const sealedUploads = new Map<string, E.SealedFile>();
/** 0.68.1: the host takes sealed files (and keeps readable ones out of encrypted chats). */
let hostSealsFiles = false;
/** 0.68.3: the host pins calls in encrypted chats to a chat key, so a call this app asked to encrypt must be. */
let hostSealsCalls = false;
/** 0.68.4: server channels are encrypted too (their messages, files and calls). */
let hostSealsChannels = false;
let onKeysArrived: ((chatId: string | null) => void) | null = null;
/** 0.68.1 (bug from 0.68): settles once this device's keys are loaded, so answers that arrive meanwhile wait. */
let starting: Promise<void> = Promise.resolve();

function stop() {
  keys = null;
  me = null;
  chatKeyMemo.clear();
  chatStates.clear();
  publicKeys.clear();
  healedAt.clear();
  quickCache.clear();
  sealedUploads.clear();
  set({ status: 'off', userId: null, recoveryToShow: null, keyChanges: [], deviceRequests: [], error: null });
}
const author = () => ({ userId: me!, keys: keys! });
export const e2eeReady = () => state().status === 'ready' && !!keys;

/**
 * Called when the workspace opens. `hostHasIt`: the host lists the 'e2ee' feature (older hosts don't, and then
 * nothing is encrypted). The first app of an account makes its keys and shows the recovery key once.
 */
/**
 * 0.80.3: what went wrong, in words a person can act on: a browser without X25519 and Ed25519 (iPhones before
 * iOS 17, Chrome before 137) can't do Orbit's encryption at all.
 */
export const problemMessage = (error: unknown) =>
  error instanceof DOMException && error.name === 'NotSupportedError'
    ? 'This browser can’t do Orbit’s encryption: update the iPhone or iPad to iOS 17 or later, or update the browser.'
    : error instanceof Error
      ? error.message
      : String(error);

export async function startE2ee(
  userId: string,
  hostHasIt: boolean,
  refresh: (chatId: string | null) => void,
  /** 0.68.1 hosts: files in encrypted chats are sealed too. */
  hostFilesToo = false,
  /** 0.68.3 hosts: and calls. */
  hostCallsToo = false,
  /** 0.68.4 hosts: and server channels. */
  hostChannelsToo = false,
) {
  onKeysArrived = refresh;
  hostSealsFiles = hostHasIt && hostFilesToo;
  hostSealsCalls = hostHasIt && hostCallsToo;
  hostSealsChannels = hostHasIt && hostChannelsToo;
  if (!hostHasIt) {
    if (state().userId !== userId || state().status !== 'off') stop();
    return;
  }
  if (state().userId === userId && state().status !== 'off' && state().status !== 'error') return;
  stop();
  me = userId;
  set({ status: 'checking', userId });
  void sealOldLocalKeys().catch(() => {});
  let started!: () => void;
  starting = new Promise<void>((resolve) => (started = resolve));
  try {
    const local = await storeGet<E.ExportedAccountKeys>('accounts', userId);
    const published = await api<{ keys: E.PublicAccountKeys | null; backup: E.KeyBackup | null }>('/e2ee/me');
    if (me !== userId) return;
    if (!published.keys) {
      const made = local ? await E.importAccountKeys(local) : await E.generateAccountKeys();
      const recovery = await E.newRecoveryKey();
      try {
        await api('/e2ee/me', {
          method: 'PUT',
          body: JSON.stringify({
            keys: await E.publicAccountKeys(userId, made),
            backup: await E.lockBackup(userId, recovery, made),
          }),
        });
      } catch (error) {
        // Another device of yours made the keys a moment earlier: unlock with those instead.
        if (error instanceof ApiError && error.status === 403) return void set({ status: 'locked' });
        throw error;
      }
      await storePut('accounts', userId, await E.exportAccountKeys(made));
      keys = made;
      set({ status: 'ready', recoveryToShow: recovery });
    } else if (local && local.signPublic === published.keys.sign && local.dhPublic === published.keys.dh) {
      keys = await E.importAccountKeys(local);
      set({ status: 'ready' });
    } else {
      // Keys from before a reset done elsewhere are useless now.
      if (local) await storeDeletePrefix('accounts', userId);
      set({ status: 'locked' });
    }
    if (state().status === 'ready') {
      void loadDeviceRequests();
      void loadKeyChanges();
      void loadSealedUploads();
    }
  } catch (error) {
    if (me === userId) set({ status: 'error', error: problemMessage(error) });
  } finally {
    started();
    // Chats loaded before this check finished (when Orbit starts) are loaded again: opened, or shown locked.
    if (me === userId && (state().status === 'ready' || state().status === 'locked')) onKeysArrived?.(null);
  }
}

async function becomeReady(made: E.AccountKeys) {
  const published = await api<{ keys: E.PublicAccountKeys | null }>('/e2ee/me');
  if (!published.keys || published.keys.sign !== made.signPublic || published.keys.dh !== made.dhPublic)
    throw new E.E2eeError('Those keys aren’t this account’s current keys.');
  await storePut('accounts', me!, await E.exportAccountKeys(made));
  keys = made;
  chatKeyMemo.clear();
  chatStates.clear();
  set({ status: 'ready', unlockDismissed: false, error: null, revision: state().revision + 1 });
  onKeysArrived?.(null);
  void loadDeviceRequests();
  void loadKeyChanges();
  void loadSealedUploads();
}

export async function unlockWithRecoveryKey(typed: string) {
  if (!me) throw new E.E2eeError('Sign in first.');
  const published = await api<{ backup: E.KeyBackup | null }>('/e2ee/me');
  if (!published.backup) throw new E.E2eeError('This account has no encryption keys yet.');
  await becomeReady(await E.openBackup(me, typed, published.backup));
}

/** A new device asks a device with the keys. Resolves once approved; `onCode` gets the code to show. */
export async function askAnotherDevice(device: string, onCode: (code: string) => void, signal: AbortSignal) {
  if (!me) throw new E.E2eeError('Sign in first.');
  const userId = me;
  const request = await E.newDeviceRequestKey();
  const asked = await api<DeviceRequest>('/e2ee/devices', {
    method: 'POST',
    body: JSON.stringify({ publicKey: request.publicKey, device }),
  });
  onCode(await E.approvalCode(asked.id, request.publicKey));
  signal.addEventListener(
    'abort',
    () => void api(`/e2ee/devices/${asked.id}`, { method: 'DELETE' }).catch(() => {}),
  );
  while (!signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    if (signal.aborted || me !== userId) return;
    const answer = await api<{ grant: E.DeviceGrant | null; expired: boolean }>(`/e2ee/devices/${asked.id}`);
    if (answer.grant) return becomeReady(await E.openGrant(userId, asked.id, request, answer.grant));
    if (answer.expired) throw new E.E2eeError('Nobody approved this device in 15 minutes. Try again.');
  }
}

export async function loadDeviceRequests() {
  if (!e2eeReady()) return;
  try {
    set({ deviceRequests: await api<DeviceRequest[]>('/e2ee/devices') });
  } catch {
    // shown again on the next request event
  }
}
/** Approves a waiting device once the code typed here matches the one it shows. */
export async function approveDevice(request: DeviceRequest, typedCode: string) {
  if (!keys || !me) throw new E.E2eeError('This device doesn’t have the keys.');
  if (!E.sameCode(typedCode, await E.approvalCode(request.id, request.publicKey)))
    throw new E.E2eeError(
      'That code doesn’t match. Check the code on the new device — if it really is yours.',
    );
  const grant = await E.grantDevice(me, request.id, request.publicKey, keys);
  await api(`/e2ee/devices/${request.id}/grant`, { method: 'POST', body: JSON.stringify({ grant }) });
  set({ deviceRequests: state().deviceRequests.filter((item) => item.id !== request.id) });
}
export async function declineDevice(id: string) {
  await api(`/e2ee/devices/${id}`, { method: 'DELETE' });
  set({ deviceRequests: state().deviceRequests.filter((item) => item.id !== id) });
}

/** A new recovery key (the old one stops working). Shown once. */
export async function makeNewRecoveryKey() {
  if (!keys || !me) throw new E.E2eeError('This device doesn’t have the keys.');
  const recovery = await E.newRecoveryKey();
  const backup = await E.lockBackup(me, recovery, keys);
  await api('/e2ee/me/backup', {
    method: 'PUT',
    body: JSON.stringify({ backup, signature: await E.signBackupUpdate(me, backup, keys) }),
  });
  set({ recoveryToShow: recovery });
}
/** Lost every device and the recovery key: new keys. Earlier encrypted messages stay unreadable to you. */
export async function resetEncryption(password: string) {
  if (!me) throw new E.E2eeError('Sign in first.');
  const made = await E.generateAccountKeys();
  const recovery = await E.newRecoveryKey();
  await api('/e2ee/me', {
    method: 'PUT',
    body: JSON.stringify({
      keys: await E.publicAccountKeys(me, made),
      backup: await E.lockBackup(me, recovery, made),
      password,
    }),
  });
  await storeDeletePrefix('chatKeys', `${me}|`);
  await becomeReady(made);
  set({ recoveryToShow: recovery });
}
export const myFingerprint = () => keys?.signPublic ?? null;
export async function safetyNumberWith(userId: string) {
  if (!keys || !me) return null;
  const theirs = (await keysOf([userId]))[userId];
  return theirs ? E.safetyNumber({ userId: me, sign: keys.signPublic }, { userId, sign: theirs.sign }) : null;
}

// ---------- other people's keys ----------
/** Changes not yet confirmed, remembered from earlier runs too. */
async function loadKeyChanges() {
  if (!me) return;
  const pins = await storeEntries<Pin>('pins', `${me}|`);
  const changes = pins
    .filter(([, pin]) => unconfirmed(pin))
    .map(([key, pin]) => ({ userId: key.slice(key.indexOf('|') + 1), at: pin.changedAt! }));
  const known = new Set(changes.map((change) => change.userId));
  set({ keyChanges: [...state().keyChanges.filter((change) => !known.has(change.userId)), ...changes] });
}
/**
 * The person checked (in person, or on a call) that the new keys really are their contact's. Until then this app
 * still sends new messages to them (like Signal) but doesn't share older chat keys — so a host that swapped
 * someone's keys can't collect the history.
 */
export async function confirmKeyChange(userId: string) {
  if (!me) return;
  const pinKey = `${me}|${userId}`;
  const pin = await storeGet<Pin>('pins', pinKey);
  if (pin) await storePut('pins', pinKey, { ...pin, confirmedAt: Date.now() });
  set({ keyChanges: state().keyChanges.filter((change) => change.userId !== userId) });
  healedAt.clear();
}
/** Checks published keys (proof) and remembers them; a change is shown as a warning, like a new safety number. */
async function checked(userId: string, published: E.PublicAccountKeys | null) {
  if (!published || !(await E.verifyPublicAccountKeys(userId, published))) return null;
  if (userId === me || !me) return published;
  const pinKey = `${me}|${userId}`;
  const pin = await storeGet<Pin>('pins', pinKey);
  if (!pin) await storePut('pins', pinKey, { sign: published.sign, dh: published.dh, seenAt: Date.now() });
  else if (pin.sign !== published.sign || pin.dh !== published.dh) {
    const at = Date.now();
    await storePut('pins', pinKey, {
      sign: published.sign,
      dh: published.dh,
      seenAt: at,
      changedAt: at,
      earlier: [...new Set([pin.sign, ...(pin.earlier ?? [])])].slice(0, 5),
    });
    set({ keyChanges: [...state().keyChanges.filter((change) => change.userId !== userId), { userId, at }] });
  }
  return published;
}
async function keysOf(userIds: string[]): Promise<Record<string, E.PublicAccountKeys | null>> {
  const wanted = [...new Set(userIds)].filter((id) => !publicKeys.has(id));
  if (wanted.length) {
    const batch = api<Record<string, E.PublicAccountKeys | null>>(`/e2ee/users?ids=${wanted.join(',')}`);
    for (const id of wanted)
      publicKeys.set(
        id,
        batch
          .then((all) => checked(id, all[id] ?? null))
          .catch(() => {
            publicKeys.delete(id);
            return null;
          }),
      );
  }
  const result: Record<string, E.PublicAccountKeys | null> = {};
  for (const id of new Set(userIds)) result[id] = await publicKeys.get(id)!;
  return result;
}
/** Signing keys to try for an author: now, then ones they had before (messages from before a reset). */
async function signKeysOf(userId: string) {
  if (userId === me && keys) return [keys.signPublic];
  const current = (await keysOf([userId]))[userId];
  const pin = me ? await storeGet<Pin>('pins', `${me}|${userId}`) : undefined;
  return [
    ...new Set([current?.sign, pin?.sign, ...(pin?.earlier ?? [])].filter((key): key is string => !!key)),
  ];
}

// ---------- chat keys ----------
function loadChat(chatId: string, fresh = false) {
  const cached = chatStates.get(chatId);
  if (cached && !fresh && Date.now() - cached.at < 30_000) return cached.value;
  const value = api<E2eeChatState>(`/e2ee/chats/${chatId}`);
  chatStates.set(chatId, { at: Date.now(), value });
  value.catch(() => chatStates.delete(chatId));
  return value;
}
async function chatKey(chatId: string, epoch: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const memoKey = `${chatId}|${epoch}`;
  const known = chatKeyMemo.get(memoKey);
  if (known) return known;
  if (!keys || !me) return null;
  const stored = await storeGet<string>('chatKeys', `${me}|${memoKey}`);
  if (stored) {
    const raw = E.fromBase64(stored);
    chatKeyMemo.set(memoKey, raw);
    return raw;
  }
  let chat = await loadChat(chatId);
  if (!chat.mine[epoch]) chat = await loadChat(chatId, true);
  const wrapped = chat.mine[epoch];
  if (!wrapped) {
    askForKeys(chatId);
    return null;
  }
  // Whoever locked it must have signed it with their own keys (the host can't make a key we'd accept).
  const signers = await signKeysOf(wrapped.by);
  // 0.81.1 (security): and it must be the key the epoch's maker committed to — a member who locked us a copy of
  // another key (it opens, it's signed) would otherwise have it kept here for good. Older epochs have no commitment.
  const commit = chat.epochs.find((item) => item.epoch === epoch)?.commit;
  for (const signer of signers) {
    try {
      const raw = await E.unwrapChatKey(wrapped, { chatId, epoch }, author(), signer);
      if (commit && (await E.chatKeyCommit(raw, chatId, epoch)) !== commit) break;
      chatKeyMemo.set(memoKey, raw);
      await storePut('chatKeys', `${me}|${memoKey}`, E.toBase64(raw));
      void heal(chatId);
      return raw;
    } catch {
      // try an earlier key of theirs
    }
  }
  // 0.68.5: none of their keys opens it (a broken copy; 0.81.1: or it's the wrong key): it's dropped, so another
  // member's app locks a good one, or this app makes a new key, instead of being stuck on it. Not when their keys couldn't even be looked up, nor when
  // this device's keys aren't this account's current ones (the copy may open on a device that has them).
  if (signers.length && keys && chat.members[me]?.dh === keys.dhPublic) {
    await api(`/e2ee/chats/${chatId}/keys/${epoch}`, { method: 'DELETE' }).catch(() => {});
    chatStates.delete(chatId);
  }
  return null;
}
/** 0.80: new in a server or group: members' apps that hold this chat's keys lock us copies now (keys-wanted). */
function askForKeys(chatId: string) {
  if (Date.now() - (askedAt.get(chatId) ?? 0) < 30_000) return;
  askedAt.set(chatId, Date.now());
  // A refusal (not in the chat, too many asks) waits the 30 s too.
  void post(`/e2ee/chats/${chatId}/wanted`, {}).catch(() => {});
}
/** Locks copies of keys we hold for members who don't have them (new members, someone who reset). */
async function heal(chatId: string) {
  if (Date.now() - (healedAt.get(chatId) ?? 0) < 30_000 || !keys) return;
  healedAt.set(chatId, Date.now());
  try {
    const chat = await loadChat(chatId, true);
    if (!chat.missing.length) return;
    const memberKeys = await keysOf(chat.missing.map((item) => item.userId));
    const items = [];
    for (const item of chat.missing) {
      const published = memberKeys[item.userId];
      // Keys that changed since we first saw them get no history until the change is confirmed.
      if (unconfirmed(await storeGet<Pin>('pins', `${me}|${item.userId}`))) continue;
      const raw = await chatKey(chatId, item.epoch);
      if (!published || !raw) continue;
      items.push({
        epoch: item.epoch,
        userId: item.userId,
        key: await E.wrapChatKey(
          raw,
          { chatId, epoch: item.epoch },
          { userId: item.userId, dh: published.dh },
          author(),
        ),
      });
    }
    if (items.length)
      await api(`/e2ee/chats/${chatId}/keys`, { method: 'POST', body: JSON.stringify({ keys: items }) });
  } catch {
    healedAt.delete(chatId);
  }
}
/** The key to write with: the newest, or a new one when there's none, someone left, or we don't hold it. */
async function sendingKey(
  chatId: string,
  attempt = 0,
): Promise<{ epoch: number; key: Uint8Array<ArrayBuffer> }> {
  const chat = await loadChat(chatId, attempt > 0);
  const current = chat.latest && !chat.stale ? await chatKey(chatId, chat.latest) : null;
  if (current) {
    void heal(chatId);
    return { epoch: chat.latest, key: current };
  }
  const epoch = chat.latest + 1;
  const raw = E.newChatKey();
  const memberKeys = await keysOf(Object.keys(chat.members).filter((id) => chat.members[id]));
  const wrapped: Record<string, E.WrappedChatKey> = {};
  for (const [userId, published] of Object.entries(memberKeys))
    if (published)
      wrapped[userId] = await E.wrapChatKey(raw, { chatId, epoch }, { userId, dh: published.dh }, author());
  try {
    await api(`/e2ee/chats/${chatId}/epochs`, {
      method: 'POST',
      body: JSON.stringify({ epoch, keys: wrapped, commit: await E.chatKeyCommit(raw, chatId, epoch) }),
    });
  } catch (error) {
    // Someone made it a moment before us (409), or the members changed (400): look again, once more.
    if (error instanceof ApiError && (error.status === 409 || error.status === 400) && attempt < 2)
      return sendingKey(chatId, attempt + 1);
    throw error;
  }
  chatKeyMemo.set(`${chatId}|${epoch}`, raw);
  await storePut('chatKeys', `${me}|${chatId}|${epoch}`, E.toBase64(raw));
  chatStates.delete(chatId);
  return { epoch, key: raw };
}

// ---------- calls (0.68.3) ----------
/**
 * Before asking for a call ticket: whether this app will encrypt the call. In a chat it first makes sure the chat
 * has a fresh key (the host pins the call to the newest one). Throws like `mustSeal` when this device is locked.
 */
export async function prepareCall(scopeType: 'channel' | 'conversation', chatId: string): Promise<boolean> {
  if (!mustSeal(scopeType)) return false;
  // 0.68.4: a fresh look (not the 30-second copy): the host refuses to start a call on a key someone who left holds.
  await sendingKey(chatId, 1);
  return true;
}
/**
 * The keys and check code of a call, from the chat key and random value the host pinned it to (its ticket or join
 * answer); null for a call that isn't encrypted. `asked`: this app asked to encrypt it (`prepareCall`). A host that
 * encrypts calls never answers that with an unencrypted one, so that is refused, never fallen back to.
 */
export async function callKeys(
  chatId: string,
  pin: { e2eeEpoch?: unknown; e2eeNonce?: unknown },
  asked: boolean,
): Promise<E.CallSecrets | null> {
  const { e2eeEpoch: epoch, e2eeNonce: nonce } = pin;
  if (!epoch) {
    if (asked && hostSealsCalls) throw new ApiError(409, E.E2EE_CALL_NOT_SEALED);
    return null;
  }
  if (
    !Number.isSafeInteger(epoch) ||
    (epoch as number) < 1 ||
    typeof nonce !== 'string' ||
    !E.CALL_NONCE.test(nonce)
  )
    throw new ApiError(502, 'The host sent a damaged call key. Try again.');
  const key = await chatKey(chatId, epoch as number);
  if (!key) throw new ApiError(409, 'This call’s key hasn’t reached this device yet. Try again in a moment.');
  return E.callSecrets(key, { chatId, epoch: epoch as number, nonce });
}

// ---------- sending ----------
/** Whether a send to this place must be sealed. Throws when it must and can't be (locked on this device). */
export function mustSeal(scopeType: 'channel' | 'conversation', text = '') {
  if (scopeType === 'channel' && !hostSealsChannels) return false;
  if (state().status === 'off' || state().status === 'error') return false;
  if (E.isHostRoll(text)) return false;
  if (state().status === 'checking') throw new ApiError(425, 'Getting encryption ready…');
  if (!e2eeReady())
    throw new ApiError(400, 'Unlock encryption on this device to send in chats (Settings → Encryption).');
  return true;
}
/** 0.68.1: whether a file for this place must be sealed before it's uploaded (throws like `mustSeal`). */
export function mustSealFiles(scopeType: 'channel' | 'conversation') {
  return hostSealsFiles && mustSeal(scopeType);
}
/** 0.68.1: remembers a sealed upload's key and real name until the message that carries them is sent. */
export async function rememberSealedUpload(id: string, file: E.SealedFile) {
  sealedUploads.set(id, file);
  if (me) await storePut('files', `${me}|${id}`, file);
}
/** Whether an upload was sealed here (its bytes on the host are unreadable). */
export const isSealedUpload = (id: string) => sealedUploads.has(id);
async function loadSealedUploads() {
  if (!me) return;
  for (const [key, file] of await storeEntries<E.SealedFile>('files', `${me}|`))
    sealedUploads.set(key.slice(key.indexOf('|') + 1), file);
}
export async function forgetSealedUploads(ids: string[]) {
  for (const id of ids) {
    sealedUploads.delete(id);
    if (me) await storeDelete('files', `${me}|${id}`).catch(() => {});
  }
}
/** The keys and real names of uploads about to be sent in an encrypted chat. */
export async function filesFor(ids: string[]): Promise<E.SealedFile[]> {
  if (!hostSealsFiles || !ids.length) return [];
  const files: E.SealedFile[] = [];
  for (const id of ids) {
    const file =
      sealedUploads.get(id) ?? (me ? await storeGet<E.SealedFile>('files', `${me}|${id}`) : undefined);
    if (!file)
      throw new ApiError(
        400,
        'A file in this message wasn’t encrypted on this device. Remove it and add it again.',
      );
    files.push(file);
  }
  return files;
}
export type SealedFields = {
  e2ee: string;
  mentionUserIds: string[];
  everyone: boolean;
  /** 0.81: the @Roles and @here inside (the host checks who may use them). */
  mentionRoleIds?: string[];
  here?: boolean;
  poll?: E2eePoll;
};
/**
 * Seals text for a direct or group chat. `nonce`: the message's client nonce (an edit uses the message's own).
 * Mentions are given as the composer made them (offsets into `text`).
 */
export async function sealFor(
  chatId: string,
  nonce: string,
  text: string,
  mentionRefs: MentionRef[] = [],
  attempt = 0,
  /**
   * 0.68.1: the message's files (their keys and real names). Readers show only the files named here, so a 0.68.1
   * app always says (an empty list for none). `null`: say nothing — an older message with readable files.
   */
  files?: E.SealedFile[] | null,
  /** 0.68.4: a forum post's title, sealed with its text. */
  title?: string | null,
): Promise<SealedFields> {
  if (!keys || !me) throw new ApiError(400, 'Unlock encryption on this device to send in chats.');
  const trimmed = text.trim();
  const lead = text.length - text.trimStart().length;
  const mentions = mentionRefs
    .filter((ref): ref is MentionRef & { kind: 'user' | 'role' } => ref.kind !== 'channel')
    .map((ref) => ({ kind: ref.kind, id: ref.id, start: ref.start - lead, end: ref.end - lead }))
    .filter((ref) => ref.start >= 0 && ref.end <= trimmed.length && ref.end > ref.start);
  const preview = await previewFor(trimmed);
  const poll = parsePoll(trimmed);
  const { epoch, key } = await sendingKey(chatId, attempt);
  const content: E.SealedContent = {
    text: trimmed,
    ...(mentions.length ? { mentions } : {}),
    ...(preview ? { preview } : {}),
    ...(files !== null && (hostSealsFiles || files?.length) ? { files: files ?? [] } : {}),
    ...(title?.trim() ? { title: title.trim().slice(0, TITLE_LIMIT) } : {}),
  };
  const seal = (value: E.SealedContent) =>
    E.sealMessage(value, { chatId, epoch, chatKey: key, nonce }, author());
  let e2ee: string;
  try {
    e2ee = await seal(content);
  } catch (error) {
    if (!(error instanceof E.E2eeError) || (!content.files?.length && !content.preview?.image)) throw error;
    // Too long with the small pictures (the files' and the link's): send it without them.
    e2ee = await seal({
      ...content,
      ...(content.files ? { files: content.files.map((file) => ({ ...file, thumb: undefined })) } : {}),
      ...(content.preview ? { preview: { ...content.preview, image: undefined } } : {}),
    });
  }
  const idsOf = (kind: 'user' | 'role') => [
    ...new Set(mentions.flatMap((mention) => (mention.kind === kind ? [mention.id] : []))),
  ];
  const roleIds = idsOf('role');
  return {
    e2ee,
    mentionUserIds: idsOf('user'),
    everyone: /(^|[^\w@])@everyone\b/.test(trimmed),
    ...(roleIds.length ? { mentionRoleIds: roleIds } : {}),
    ...(/(^|[^\w@])@here\b/.test(trimmed) ? { here: true } : {}),
    ...(poll
      ? { poll: { anonymous: !!poll.anonymous, endsAt: poll.endsAt, choices: poll.choices.length } }
      : {}),
  };
}
/**
 * 0.81.1 (security): a line of a call's own chat, sealed like a message — in an encrypted call the host only checks its
 * outside and passes it on (it used to read and keep the words). Opens like a message too (`openResponse`).
 */
export async function sealCallLine(chatId: string, text: string, attempt = 0) {
  if (!keys || !me) throw new ApiError(400, 'Unlock encryption on this device to send in chats.');
  const clientNonce = crypto.randomUUID();
  const { epoch, key } = await sendingKey(chatId, attempt);
  const e2ee = await E.sealMessage(
    { text: text.trim() },
    { chatId, epoch, chatKey: key, nonce: clientNonce },
    author(),
  );
  return { clientNonce, e2ee };
}
/** Sends, sealing again with a new key once if someone left since (the host answers 409). */
export async function withFreshKey<T>(chatId: string, run: (attempt: number) => Promise<T>): Promise<T> {
  try {
    return await run(0);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.message === E.E2EE_NEW_KEY_NEEDED) {
      chatStates.delete(chatId);
      return run(1);
    }
    throw error;
  }
}

type Scope = { type: 'channel' | 'conversation'; id: string };
/**
 * 0.80.1: the start-up check failed (the host was out of reach when Orbit opened): check again before sending, so a
 * message written meanwhile goes out sealed, not plain (which the host refuses in an encrypted chat).
 */
export async function settleBeforeSending() {
  const { status, userId } = state();
  if (status === 'error' && userId && onKeysArrived)
    await startE2ee(userId, true, onKeysArrived, hostSealsFiles, hostSealsCalls, hostSealsChannels);
  else if (status === 'checking') await starting;
}
/** Sends to a chat or a channel (direct and group chats sealed). `path`: a thread's address instead. */
export async function sendTo<T = unknown>(
  scope: Scope,
  payload: {
    body: string;
    mentionRefs?: MentionRef[];
    clientNonce: string;
    attachmentIds?: string[];
    /** 0.68.1: files already on the host that this message carries (a forward between encrypted chats). */
    sealedFiles?: E.SealedFile[];
  } & Record<string, unknown>,
  path = `/messages/${scope.type}/${scope.id}`,
): Promise<T> {
  await settleBeforeSending();
  const { body, mentionRefs = [], sealedFiles = [], ...rest } = payload;
  if (!mustSeal(scope.type, body)) return post<T>(path, { ...rest, body, mentionRefs });
  // 0.68.4: a forum post's title goes inside the envelope, never beside it.
  const { title, ...outside } = rest;
  return withFreshKey(scope.id, async (attempt) => {
    const files = [...sealedFiles, ...(await filesFor(rest.attachmentIds ?? []))];
    const sealedTitle = typeof title === 'string' ? title : null;
    const sent = await post<T>(path, {
      ...outside,
      ...(await sealFor(scope.id, payload.clientNonce, body, mentionRefs, attempt, files, sealedTitle)),
    });
    void forgetSealedUploads(rest.attachmentIds ?? []);
    return sent;
  });
}
/**
 * Edits a message; an encrypted chat's edit is a new envelope with the message's own nonce. 0.68.1: it names the
 * message's files again (their keys travel in the envelope), or nothing for an older message's readable files.
 */
export async function editMessage<T = unknown>(
  message: {
    id: string;
    scopeType: 'channel' | 'conversation';
    scopeId: string;
    clientNonce: string | null;
    attachments?: Attachment[];
    /** 0.68.4: a forum post keeps its title (sealed again with the edit). */
    title?: string | null;
  },
  body: string,
  mentionRefs: MentionRef[] = [],
): Promise<T> {
  await settleBeforeSending();
  if (!mustSeal(message.scopeType, body)) return patch<T>(`/messages/${message.id}`, { body, mentionRefs });
  const attachments = message.attachments ?? [];
  if (attachments.some((file) => file.locked))
    throw new ApiError(
      400,
      'This message’s files can’t be opened on this device, so it can’t be edited here.',
    );
  const files = attachments.some((file) => !file.sealedFile)
    ? null
    : attachments.map((file) => file.sealedFile!);
  return withFreshKey(message.scopeId, async (attempt) =>
    patch<T>(
      `/messages/${message.id}`,
      await sealFor(
        message.scopeId,
        message.clientNonce ?? message.id,
        body,
        mentionRefs,
        attempt,
        files,
        message.title,
      ),
    ),
  );
}
/** Schedules a message; in an encrypted chat it's sealed now (its id is its nonce) and sent by the host later. */
export async function scheduleTo<T = unknown>(scope: Scope, body: string, sendAt: number) {
  await settleBeforeSending();
  if (!mustSeal(scope.type, body))
    return post<T>('/scheduled', { scopeType: scope.type, scopeId: scope.id, body, sendAt });
  const id = crypto.randomUUID();
  const sealed = await sealFor(scope.id, id, body);
  return post<T>('/scheduled', {
    scopeType: scope.type,
    scopeId: scope.id,
    sendAt,
    id,
    e2ee: sealed.e2ee,
    ...(sealed.poll ? { poll: sealed.poll } : {}),
  });
}

// The sender's app makes the link preview and seals it in (receivers fetch nothing). The picture is made small
// here and carried as a data: URL; a GIF keeps the host's signed picture address (too big to carry).
const LINK = /\bhttps?:\/\/[^\s<>()]+[^\s<>().,!?:;'"]/i;
/** 0.68.5: what the desktop app's own preview maker answers (electron/main.cjs, `nexus-app:link-preview`). */
type DesktopPreview = Omit<LinkPreview, 'image'> & { picture: { type: string; data: string } | null };
async function previewFor(text: string): Promise<E.SealedPreview | undefined> {
  const url = LINK.exec(text)?.[0];
  if (!url) return undefined;
  // 0.68.5: made by this PC, so the host never sees the link (it used to fetch it). A browser can't fetch other
  // sites by itself, so encrypted messages sent from one carry no preview.
  const fetchPreview = (
    globalThis as { nexusDesktop?: { linkPreview?: (url: string) => Promise<DesktopPreview | null> } }
  ).nexusDesktop?.linkPreview;
  if (!fetchPreview) return undefined;
  try {
    const found = await fetchPreview(url);
    if (!found) return undefined;
    // A GIF is too big to carry, and pointing at it would make every reader's app fetch it through the host:
    // it travels as a still picture.
    const image = found.picture
      ? await smallPicture(new Blob([E.fromBase64(found.picture.data)], { type: found.picture.type })).catch(
          () => undefined,
        )
      : undefined;
    const kind = found.kind === 'gif' ? 'image' : found.kind;
    return {
      url: found.url,
      ...(kind ? { kind } : {}),
      ...(found.title ? { title: found.title.slice(0, 300) } : {}),
      ...(found.description ? { description: found.description.slice(0, 500) } : {}),
      ...(found.siteName ? { site: found.siteName.slice(0, 100) } : {}),
      ...(image ? { image } : {}),
    };
  } catch {
    return undefined;
  }
}
async function smallPicture(picture: Blob) {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return undefined;
  const bitmap = await createImageBitmap(picture);
  const scale = Math.min(1, 480 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const data = canvas.toDataURL('image/jpeg', 0.72);
  return data.length < 60_000 ? data : undefined;
}

// ---------- opening what arrives ----------
export const LOCKED_TEXT = '🔒 Encrypted message — unlock encryption on this device to read it.';
export const WAITING_TEXT = '🔒 Encrypted message — waiting for its key from someone in the chat.';
export const BROKEN_TEXT = '⚠️ This encrypted message couldn’t be verified, so it isn’t shown.';

type Sealed = {
  e2ee: string;
  attachments?: Attachment[] | number;
  body?: string;
  sealed?: 'ok' | 'locked' | 'waiting' | 'broken';
  sealedPreview?: E.SealedPreview;
  mentions?: unknown[];
  author?: { id?: string };
  scopeId?: string;
  clientNonce?: string | null;
  id?: string;
  sendAt?: number;
  createdAt?: number;
};
/** A file listed apart from its message (the chat's shared files): it follows what opening the message found. */
type FilePair = { message: Sealed; attachment: Attachment };
function findSealed(value: unknown, found: Sealed[], seen: Set<unknown>, pairs: FilePair[] = [], depth = 0) {
  if (!value || typeof value !== 'object' || seen.has(value) || depth > 12) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) findSealed(item, found, seen, pairs, depth + 1);
    return;
  }
  const record = value as Record<string, unknown>;
  if (typeof record.e2ee === 'string') found.push(record as Sealed);
  const message = record.message as Sealed | undefined;
  if (
    message &&
    typeof message.e2ee === 'string' &&
    record.attachment &&
    typeof record.attachment === 'object'
  )
    pairs.push(record as FilePair);
  for (const key in record) if (key !== 'e2ee') findSealed(record[key], found, seen, pairs, depth + 1);
}
/**
 * 0.68.1: a message's files get their real names, and what opens them, from its envelope. A sealed message that
 * names its files shows only those (the host can't slip another file under someone's message).
 */
function openFiles(item: Sealed, content: E.SealedContent) {
  if (!Array.isArray(item.attachments) || content.files === undefined) return;
  const named = new Map(E.readSealedFiles(content.files).map((file) => [file.tag, file]));
  item.attachments = item.attachments.flatMap((attachment): Attachment[] => {
    if (attachment.sealedFile) return [attachment];
    const file = named.get(attachment.name);
    if (!file) return [];
    return [
      {
        ...attachment,
        name: file.name,
        mime: storedMime(file.mime),
        size: file.size,
        mediaKind: file.kind ?? null,
        provenance: file.provenance,
        sealedFile: file,
      },
    ];
  });
}
function lockFiles(item: Sealed) {
  if (Array.isArray(item.attachments))
    for (const attachment of item.attachments)
      if (attachment.mime === E.SEALED_MIME) attachment.locked = true;
}
async function openOne(item: Sealed) {
  const show = (status: 'locked' | 'waiting' | 'broken', text: string) => {
    item.body = text;
    item.sealed = status;
    if (Array.isArray(item.mentions)) item.mentions = [];
    lockFiles(item);
  };
  const envelope = E.readEnvelope(item.e2ee);
  if (!envelope) return show('broken', BROKEN_TEXT);
  // The outside must match where the host put it: author, chat and the message's own nonce.
  if (item.author?.id && item.author.id !== envelope.a) return show('broken', BROKEN_TEXT);
  if (typeof item.scopeId === 'string' && item.scopeId !== envelope.c) return show('broken', BROKEN_TEXT);
  if ('clientNonce' in item && envelope.n !== (item.clientNonce ?? item.id))
    return show('broken', BROKEN_TEXT);
  if ('sendAt' in item && envelope.n !== item.id) return show('broken', BROKEN_TEXT);
  let content = quickCache.get(item.e2ee)?.content;
  if (!content) {
    if (!keys) return show('locked', LOCKED_TEXT);
    const key = await chatKey(envelope.c, envelope.k).catch(() => null);
    if (!key) return show('waiting', WAITING_TEXT);
    for (const signer of await signKeysOf(envelope.a).catch(() => [] as string[])) {
      try {
        content = await E.openMessage(envelope, key, signer);
        break;
      } catch {
        // an earlier key of theirs, or not theirs at all
      }
    }
    if (!content) return show('broken', BROKEN_TEXT);
    if (quickCache.size > 2000) quickCache.clear();
    quickCache.set(item.e2ee, { content });
  }
  const isReplyPreview = !('clientNonce' in item) && !('sendAt' in item) && 'deleted' in item;
  item.body = isReplyPreview ? content.text.slice(0, 300) : content.text;
  item.sealed = 'ok';
  if (content.preview) item.sealedPreview = content.preview;
  if (typeof content.title === 'string') Object.assign(item, { title: content.title.slice(0, TITLE_LIMIT) });
  openFiles(item, content);
  if (Array.isArray(item.mentions))
    item.mentions = (content.mentions ?? [])
      .filter(
        (mention) => mention.start >= 0 && mention.end <= content!.text.length && mention.end > mention.start,
      )
      .map((mention) => ({ ...mention, label: content!.text.slice(mention.start, mention.end) }));
}
/** Opens every encrypted message in an answer from the host, in place. */
export async function openResponse(data: unknown) {
  // While this device's keys are still loading, wait for them (instead of showing everything as locked).
  if (state().status === 'checking') await starting;
  if (state().status === 'off') return;
  const found: Sealed[] = [];
  const pairs: FilePair[] = [];
  findSealed(data, found, new Set(), pairs);
  await Promise.all(found.map((item) => openOne(item).catch(() => undefined)));
  for (const pair of pairs) {
    const opened = Array.isArray(pair.message.attachments)
      ? pair.message.attachments.find((file) => file.id === pair.attachment.id)
      : undefined;
    if (opened) Object.assign(pair.attachment, opened);
    else if (pair.attachment.mime === E.SEALED_MIME || pair.message.sealed === 'ok')
      pair.attachment.locked = true;
  }
}
setResponseOpener(openResponse);
/**
 * 0.81.1 (security): opens a sealed call-chat line; one the host filed under someone else, or brought from another
 * chat, isn't shown.
 */
export async function openCallLine(chatId: string, line: CallChatLine): Promise<CallChatLine> {
  if (!line.e2ee) return line;
  const opened = { ...line };
  await openResponse(opened);
  const outside = E.readEnvelope(line.e2ee);
  return outside?.a === line.authorId && outside.c === chatId ? opened : { ...opened, body: BROKEN_TEXT };
}

/** Live updates: keys for a chat arrived, or someone's keys changed. */
export function e2eeEvent(
  event: 'chat-keys' | 'keys-wanted' | 'account-changed' | 'device-request' | 'device-granted',
  payload: {
    chatId?: string;
    userId?: string;
  },
) {
  if (event === 'chat-keys' && payload.chatId) {
    chatStates.delete(payload.chatId);
    healedAt.delete(payload.chatId);
    set({ revision: state().revision + 1 });
    onKeysArrived?.(payload.chatId);
  } else if (event === 'keys-wanted' && payload.chatId) {
    healedAt.delete(payload.chatId);
    void heal(payload.chatId);
  } else if (event === 'account-changed' && payload.userId) {
    publicKeys.delete(payload.userId);
    if (payload.userId === me && state().status === 'ready')
      // Our keys changed on another device (a reset): check whether this device's still count.
      void api<{ keys: E.PublicAccountKeys | null }>('/e2ee/me').then((published) => {
        if (keys && published.keys?.sign !== keys.signPublic) {
          keys = null;
          chatKeyMemo.clear();
          quickCache.clear();
          void storeDeletePrefix('accounts', me!);
          set({ status: 'locked' });
        }
      });
    else {
      // 0.76.0: their new keys get the keys of the chats this app has keys for, now (heal skips keys that changed
      // unconfirmed, and chats they aren't missing anything in).
      const chats = new Set([
        ...chatStates.keys(),
        ...[...chatKeyMemo.keys()].map((memo) => memo.split('|')[0]),
      ]);
      for (const chatId of chats) {
        healedAt.delete(chatId);
        void heal(chatId);
      }
      onKeysArrived?.(null);
    }
  } else if (event === 'device-request') void loadDeviceRequests();
}
