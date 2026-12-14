import { MAX_ATTACHMENT_BYTES } from '../shared/fileLimits';
import { openDB, type DBSchema } from 'idb';
import type { Bootstrap, MentionRef, Message } from '../shared/types';
import { api, post, ApiError } from './api';
import {
  filesFor,
  forgetE2eeKeys,
  forgetSealedUploads,
  mustSeal,
  settleBeforeSending,
  mustSealFiles,
  sealFor,
  withFreshKey,
} from './e2ee';
import { sealSavedMedia, uploadAttachment } from './e2eeFiles';
import { LOST, openLocal, sealLocal, type SealedLocal } from './localSeal';
import {
  blockStagedAttachmentWrites,
  drainStagedAttachmentWrites,
  DRAFT_STORAGE_PREFIX,
  resumeStagedAttachmentWrites,
} from './drafts';

export const DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB = 100;
export const MAX_CACHED_ATTACHMENT_LIMIT_MIB = 512;
const MIB = 1024 * 1024;
const MEDIA_ENTRY_MAXIMUM = 200;
const MEDIA_FILE_MAXIMUM = MAX_ATTACHMENT_BYTES;
const mediaLimitKey = (userId: string) => `nexus-media-limit:${userId}`;
const mediaCacheName = (userId: string) => `nexus-media-${userId}`;
const LOCAL_SIGN_OUT_KEY = 'nexus-local-sign-out:v1';
const QUEUE_RETRY_INITIAL_MS = 5000;
const QUEUE_RETRY_MAX_MS = 60000;

export type LocalSignOutStatus = 'pending' | 'complete' | 'server-failed' | 'clear-failed' | 'both-failed';
let localSignOutStatus: LocalSignOutStatus | null = null;
const queueRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const queueRetryAttempts = new Map<string, number>();

function cancelQueueRetries() {
  for (const timer of queueRetryTimers.values()) clearTimeout(timer);
  queueRetryTimers.clear();
  queueRetryAttempts.clear();
}

function signOutStorage() {
  const stores: Storage[] = [];
  try {
    stores.push(localStorage);
  } catch {
    // The session store may still be available.
  }
  try {
    stores.push(sessionStorage);
  } catch {
    // Keep the in-memory lock even if browser storage is unavailable.
  }
  return stores;
}

function isSignOutStatus(value: string | null): value is LocalSignOutStatus {
  return ['pending', 'complete', 'server-failed', 'clear-failed', 'both-failed'].includes(value ?? '');
}

export function getLocalSignOutStatus(): LocalSignOutStatus | null {
  if (localSignOutStatus) return localSignOutStatus;
  for (const storage of signOutStorage()) {
    try {
      const value = storage.getItem(LOCAL_SIGN_OUT_KEY);
      if (isSignOutStatus(value)) return value;
    } catch {
      // Check the other store before treating the device as signed in.
    }
  }
  return null;
}

function persistLocalSignOut(status: LocalSignOutStatus) {
  localSignOutStatus = status;
  let durable = false;
  for (const storage of signOutStorage()) {
    try {
      storage.setItem(LOCAL_SIGN_OUT_KEY, status);
      if (storage === localStorage && storage.getItem(LOCAL_SIGN_OUT_KEY) === status) durable = true;
    } catch {
      // One store can be disabled while the other works.
    }
  }
  if (!durable) throw new Error('This device could not save the signed-out state across a restart.');
}

export function beginLocalSignOut() {
  blockStagedAttachmentWrites();
  localDataEpoch++;
  cancelQueueRetries();
  persistLocalSignOut('pending');
}

export function finishLocalSignOut(status: LocalSignOutStatus) {
  persistLocalSignOut(status);
}

export function clearLocalSignOut() {
  if (!getLocalSignOutStatus()) {
    resumeStagedAttachmentWrites();
    return;
  }
  const errors: string[] = [];
  for (const storage of signOutStorage()) {
    try {
      if (isSignOutStatus(storage.getItem(LOCAL_SIGN_OUT_KEY))) {
        storage.removeItem(LOCAL_SIGN_OUT_KEY);
        if (isSignOutStatus(storage.getItem(LOCAL_SIGN_OUT_KEY))) errors.push('signed-out state');
      }
    } catch {
      errors.push('signed-out state');
    }
  }
  if (errors.length)
    throw new Error('Could not remove the local signed-out state. Check browser storage and try again.');
  localSignOutStatus = null;
  resumeStagedAttachmentWrites();
}

function checkedUserId(userId: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(userId)) throw new Error('Invalid account identifier');
  return userId;
}

export function getCachedAttachmentLimitMiB(userId: string): number {
  checkedUserId(userId);
  try {
    const saved = localStorage.getItem(mediaLimitKey(userId));
    if (saved === null) return DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB;
    const value = Number(saved);
    if (Number.isInteger(value) && value >= 0 && value <= MAX_CACHED_ATTACHMENT_LIMIT_MIB) return value;
  } catch {
    // Storage can be unavailable in a restricted browser context.
  }
  return DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB;
}

async function cacheEntries(userId: string) {
  if (!('caches' in globalThis)) return { cache: null, entries: [] as { request: Request; size: number }[] };
  const cache = await caches.open(mediaCacheName(userId));
  const entries: { request: Request; size: number }[] = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    try {
      let size = 0;
      const reader = response.body?.getReader();
      if (reader) {
        try {
          while (true) {
            const chunk = await reader.read();
            if (chunk.done) break;
            size += chunk.value.byteLength;
          }
        } finally {
          reader.releaseLock();
        }
      }
      entries.push({ request, size });
    } catch {
      await cache.delete(request);
    }
  }
  return { cache, entries };
}

export async function getCachedAttachmentUsage(userId: string): Promise<{ bytes: number; entries: number }> {
  checkedUserId(userId);
  const { entries } = await cacheEntries(userId);
  return { bytes: entries.reduce((total, entry) => total + entry.size, 0), entries: entries.length };
}

async function trimCachedAttachments(userId: string, limitBytes: number) {
  const { cache, entries } = await cacheEntries(userId);
  if (!cache) return;
  let total = entries.reduce((sum, entry) => sum + entry.size, 0);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry.size <= MEDIA_FILE_MAXIMUM) continue;
    await cache.delete(entry.request);
    total -= entry.size;
    entries.splice(index--, 1);
  }
  while (entries.length > MEDIA_ENTRY_MAXIMUM || total > limitBytes) {
    const oldest = entries.shift();
    if (!oldest) break;
    await cache.delete(oldest.request);
    total -= oldest.size;
  }
}

async function messageServiceWorker(data: object, timeoutMs: number): Promise<boolean> {
  const controller = navigator.serviceWorker?.controller;
  if (!controller) return false;
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const finish = (ready: boolean) => {
      clearTimeout(timeout);
      channel.port1.close();
      resolve(ready);
    };
    const timeout = setTimeout(() => finish(false), timeoutMs);
    channel.port1.onmessage = (event) => finish(event.data === 'ready');
    try {
      controller.postMessage(data, [channel.port2]);
    } catch {
      finish(false);
    }
  });
}

export async function setCachedAttachmentLimitMiB(userId: string, limitMiB: number): Promise<void> {
  checkedUserId(userId);
  if (!Number.isInteger(limitMiB) || limitMiB < 0 || limitMiB > MAX_CACHED_ATTACHMENT_LIMIT_MIB)
    throw new RangeError(`Cached attachment limit must be 0–${MAX_CACHED_ATTACHMENT_LIMIT_MIB} MiB`);
  localStorage.setItem(mediaLimitKey(userId), String(limitMiB));
  const mediaLimitBytes = limitMiB * MIB;
  if (await messageServiceWorker({ type: 'MEDIA_LIMIT', userId, mediaLimitBytes }, 5000)) return;
  await trimCachedAttachments(userId, mediaLimitBytes);
  if (navigator.serviceWorker?.controller)
    throw new Error(
      'The limit was saved, but the media worker did not confirm it. Reload Orbit to apply it.',
    );
}

/** 0.55: Settings → Clear cache — this account's saved file copies and, in the desktop app, the browser cache.
 *  Messages, drafts and queued uploads are kept; the size limit stays as it was. */
export async function clearCachedAttachments(userId: string): Promise<void> {
  checkedUserId(userId);
  const limitBytes = getCachedAttachmentLimitMiB(userId) * MIB;
  if (await messageServiceWorker({ type: 'MEDIA_LIMIT', userId, mediaLimitBytes: 0 }, 5000))
    await messageServiceWorker({ type: 'MEDIA_LIMIT', userId, mediaLimitBytes: limitBytes }, 5000);
  else await trimCachedAttachments(userId, 0);
  await window.nexusDesktop?.clearCache?.();
}

export type PendingAttachment = { name: string; mime: string; blob: Blob };
export type PendingSavedMedia = { id: string; name: string; kind: 'gif' | 'sticker' };

export type PendingMessage = {
  clientNonce: string;
  userId: string;
  scopeType: 'channel' | 'conversation';
  scopeId: string;
  threadRootId?: string;
  body: string;
  /** 0.59 (#1): a forum post's title. */
  title?: string;
  mentionRefs?: MentionRef[];
  /** 0.81: the keyword bots this channel message wakes (matched before sealing; kept sealed with the words). */
  botTriggers?: string[];
  replyTo?: string | null;
  /** 0.81: a reply sent with "@ Off" (the author it replies to isn't pinged). */
  replyPing?: false;
  forwardedFrom?: string | null;
  attachmentIds: string[];
  attachmentFiles?: PendingAttachment[];
  savedMedia?: PendingSavedMedia[];
  /** 0.80.1: what's already uploaded for it (in attachmentIds), named, so the queued message still shows it. */
  uploadedNames?: string[];
  createdLocal: number;
  state: 'queued' | 'failed';
  error?: string;
};
/** 0.68.5: a cached message as stored — sealed with this device's key; 0.68.4 and before kept it readable. */
type StoredRecord = { cacheKey: string; message?: Message; sealed?: SealedLocal; revision?: number };
/** 0.68.5: a message waiting to be sent, as stored — its words sealed with this device's key. */
type StoredPending = PendingMessage & { sealedText?: SealedLocal };
type PendingText = Pick<PendingMessage, 'body' | 'title' | 'mentionRefs' | 'botTriggers'>;
/** Where a sealed value is kept (it opens only there). */
const recordPlace = ([cacheKey, id]: [string, string]) => `messageRecords|${cacheKey}|${id}`;
const queuePlace = (clientNonce: string) => `queue|${clientNonce}`;
async function storedPending(message: PendingMessage): Promise<StoredPending> {
  const { body, title, mentionRefs, botTriggers, ...outside } = message;
  return {
    ...outside,
    body: '',
    sealedText: await sealLocal(
      { body, title, mentionRefs, botTriggers } satisfies PendingText,
      queuePlace(message.clientNonce),
    ),
  };
}
/**
 * The message as written. LOST when its words were sealed with a device key this device no longer has; null when
 * this device's key can't be loaded just now (it waits).
 */
async function openPending(stored: StoredPending): Promise<PendingMessage | typeof LOST | null> {
  const { sealedText, ...outside } = stored;
  if (!sealedText) return outside;
  const words = await openLocal<PendingText>(sealedText, queuePlace(stored.clientNonce)).catch(() => null);
  return words && words !== LOST ? { ...outside, ...words } : words;
}
const openRecord = (
  record: StoredRecord,
  primary: [string, string],
): Promise<Message | typeof LOST | null> =>
  record.sealed
    ? openLocal<Message>(record.sealed, recordPlace(primary)).catch(() => null)
    : Promise.resolve(record.message ?? null);
interface NexusCache extends DBSchema {
  messages: { key: string; value: Message[] };
  messageRecords: {
    key: [string, string];
    value: StoredRecord;
    indexes: { 'by-scope': string };
  };
  queue: { key: string; value: StoredPending; indexes: { 'by-scope': string } };
  bootstrap: { key: string; value: Bootstrap };
}
const dbPromise = openDB<NexusCache>('nexus-cache-v1', 3, {
  upgrade(db) {
    if (!db.objectStoreNames.contains('messages')) db.createObjectStore('messages');
    if (!db.objectStoreNames.contains('messageRecords')) {
      const records = db.createObjectStore('messageRecords');
      records.createIndex('by-scope', 'cacheKey');
    }
    if (!db.objectStoreNames.contains('queue')) {
      const queue = db.createObjectStore('queue', { keyPath: 'clientNonce' });
      queue.createIndex('by-scope', 'scopeId');
    }
    if (!db.objectStoreNames.contains('bootstrap')) db.createObjectStore('bootstrap');
  },
});
const key = (userId: string, type: string, id: string) => `${userId}:${type}:${id}`;
const flushingUsers = new Set<string>();
const repeatFlushes = new Set<string>();
let localDataEpoch = 0;
function scheduleQueueRetry(userId: string, onChange?: () => void) {
  if (queueRetryTimers.has(userId) || getLocalSignOutStatus()) return;
  const attempt = Math.min((queueRetryAttempts.get(userId) ?? 0) + 1, 6);
  queueRetryAttempts.set(userId, attempt);
  const delay = Math.min(QUEUE_RETRY_INITIAL_MS * 2 ** (attempt - 1), QUEUE_RETRY_MAX_MS);
  const epoch = localDataEpoch;
  queueRetryTimers.set(
    userId,
    setTimeout(() => {
      queueRetryTimers.delete(userId);
      if (epoch !== localDataEpoch || getLocalSignOutStatus()) return;
      void flushQueue(userId, onChange);
    }, delay),
  );
}
export async function cacheBootstrap(bootstrap: Bootstrap) {
  if (getLocalSignOutStatus()) return;
  const db = await dbPromise;
  if (getLocalSignOutStatus()) return;
  await db.put('bootstrap', bootstrap, 'last');
}
export async function cachedBootstrap() {
  return (await dbPromise).get('bootstrap', 'last');
}
export async function cacheMessages(
  userId: string,
  type: string,
  id: string,
  messages: Message[],
  revision?: number,
  force = false,
) {
  if (getLocalSignOutStatus()) return;
  const epoch = localDataEpoch;
  const db = await dbPromise;
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) return;
  const cacheKey = key(userId, type, id);
  // 0.68.5: sealed with this device's key first — an IndexedDB transaction can't wait for anything else.
  const legacy = await db.get('messages', cacheKey);
  const [sealedLegacy, sealed] = await Promise.all([
    Promise.all((legacy ?? []).map((message) => sealLocal(message, recordPlace([cacheKey, message.id])))),
    Promise.all(messages.map((message) => sealLocal(message, recordPlace([cacheKey, message.id])))),
  ]);
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) return;
  const tx = db.transaction(['messages', 'messageRecords'], 'readwrite');
  // Existing array caches migrate atomically on first use of this scope (nothing writes them any more).
  if (legacy && (await tx.objectStore('messages').get(cacheKey))) {
    await Promise.all(
      legacy.map((message, index) =>
        tx
          .objectStore('messageRecords')
          .put({ cacheKey, sealed: sealedLegacy[index] }, [cacheKey, message.id]),
      ),
    );
    await tx.objectStore('messages').delete(cacheKey);
  }
  for (const [index, message] of messages.entries()) {
    const previous = await tx.objectStore('messageRecords').get([cacheKey, message.id]);
    if (force || revision === undefined || previous?.revision === undefined || previous.revision <= revision)
      await tx
        .objectStore('messageRecords')
        .put({ cacheKey, sealed: sealed[index], revision }, [cacheKey, message.id]);
  }
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) {
    tx.abort();
    await tx.done.catch(() => {});
    return;
  }
  await tx.done;
}
/** 0.68.5: seals cached messages kept readable by 0.68.4 and before (unless changed meanwhile); drops lost ones. */
async function resealRecords(
  readable: readonly (readonly [[string, string], StoredRecord])[],
  lost: [string, string][] = [],
) {
  if (getLocalSignOutStatus()) return;
  const epoch = localDataEpoch;
  const sealed = await Promise.all(
    readable.map(([primary, record]) => sealLocal(record.message, recordPlace(primary))),
  );
  const db = await dbPromise;
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) return;
  const tx = db.transaction('messageRecords', 'readwrite');
  for (const [at, [primary, record]] of readable.entries()) {
    const current = await tx.store.get(primary);
    if (current?.message && !current.sealed)
      await tx.store.put(
        { cacheKey: record.cacheKey, sealed: sealed[at], revision: current.revision },
        primary,
      );
  }
  for (const primary of lost) await tx.store.delete(primary);
  await tx.done;
}
/**
 * 0.68.5: seals everything 0.68.4 and before kept readable in the offline copy — cached messages and the words of
 * messages waiting to be sent — for every account on this device.
 */
export async function sealOldOfflineCache() {
  if (getLocalSignOutStatus()) return;
  const db = await dbPromise;
  for (const cacheKey of await db.getAllKeys('messages')) {
    const [userId, type, ...rest] = String(cacheKey).split(':');
    await cacheMessages(userId, type, rest.join(':'), []);
  }
  const [primaries, records] = await Promise.all([
    db.getAllKeys('messageRecords'),
    db.getAll('messageRecords'),
  ]);
  const readable = records.flatMap((record, at) =>
    record.message && !record.sealed ? [[primaries[at], record] as const] : [],
  );
  for (let start = 0; start < readable.length; start += 200)
    await resealRecords(readable.slice(start, start + 200));
  for (const stored of await db.getAll('queue')) {
    if (stored.sealedText || getLocalSignOutStatus()) continue;
    const sealed = await storedPending(stored);
    const tx = db.transaction('queue', 'readwrite');
    const current = await tx.store.get(stored.clientNonce);
    // Only if the send queue hasn't moved it on meanwhile (it writes sealed copies itself).
    if (current && !current.sealedText && current.state === stored.state) await tx.store.put(sealed);
    await tx.done;
  }
}
export async function removeCachedMessages(userId: string, type: string, id: string, ids: string[]) {
  if (!ids.length || getLocalSignOutStatus()) return;
  const epoch = localDataEpoch;
  await cacheMessages(userId, type, id, []);
  const db = await dbPromise;
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) return;
  const tx = db.transaction('messageRecords', 'readwrite');
  const cacheKey = key(userId, type, id);
  await Promise.all(ids.map((id) => tx.store.delete([cacheKey, id])));
  if (getLocalSignOutStatus() || epoch !== localDataEpoch) tx.abort();
  await tx.done.catch((error) => {
    if (epoch === localDataEpoch) throw error;
  });
}
export async function cachedMessages(userId: string, type: string, id: string): Promise<Message[]> {
  const db = await dbPromise;
  const cacheKey = key(userId, type, id);
  const tx = db.transaction(['messages', 'messageRecords'], 'readonly');
  const legacy = (await tx.objectStore('messages').get(cacheKey)) ?? [];
  const index = tx.objectStore('messageRecords').index('by-scope');
  const [records, primaries] = await Promise.all([index.getAll(cacheKey), index.getAllKeys(cacheKey)]);
  await tx.done;
  const byId = new Map(legacy.map((message) => [message.id, message]));
  const opened = await Promise.all(records.map((record, at) => openRecord(record, primaries[at])));
  for (const message of opened) if (message && message !== LOST) byId.set(message.id, message);
  // 0.68.5: what 0.68.4 and before kept readable is sealed now; what a lost device key sealed is dropped.
  const readable = records.flatMap((record, at) =>
    record.message ? [[primaries[at], record] as const] : [],
  );
  const lost = primaries.filter((_, at) => opened[at] === LOST);
  if (legacy.length || readable.length || lost.length)
    void cacheMessages(userId, type, id, [])
      .then(() => resealRecords(readable, lost))
      .catch(() => {});
  const ordered = [...byId.values()].sort(
    (a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const root = type === 'thread' ? byId.get(id) : undefined;
  return root ? [root, ...ordered.filter((message) => message.id !== id)] : ordered;
}
export async function queueMessage(message: PendingMessage) {
  if (getLocalSignOutStatus()) return;
  const stored = await storedPending(message);
  const db = await dbPromise;
  if (getLocalSignOutStatus()) return;
  await db.put('queue', stored);
}
const openedPending = async (stored: StoredPending[]) =>
  (await Promise.all(stored.map(openPending))).filter(
    (message): message is PendingMessage => !!message && message !== LOST,
  );
export async function pendingMessages(userId: string, type: string, id: string) {
  return (
    await openedPending(
      (await (await dbPromise).getAllFromIndex('queue', 'by-scope', id)).filter(
        (m) => m.userId === userId && m.scopeType === type && !m.threadRootId,
      ),
    )
  ).sort((a, b) => a.createdLocal - b.createdLocal || a.clientNonce.localeCompare(b.clientNonce));
}
export async function pendingThreadMessages(userId: string, rootId: string) {
  return (
    await openedPending(
      (await (await dbPromise).getAll('queue')).filter(
        (message) => message.userId === userId && message.threadRootId === rootId,
      ),
    )
  ).sort((a, b) => a.createdLocal - b.createdLocal || a.clientNonce.localeCompare(b.clientNonce));
}
// 0.59 (#28): messages written while offline wait and go out by themselves once you're back (the default), or
// — with this off in Settings → Sending messages — are marked "not sent" at once, to send again by hand.
const sendLaterKey = (userId: string) => `orbit-send-when-online:${userId}`;
export function sendWhenBackOnline(userId: string) {
  try {
    return localStorage.getItem(sendLaterKey(userId)) !== 'off';
  } catch {
    return true;
  }
}
export function setSendWhenBackOnline(userId: string, on: boolean) {
  try {
    localStorage.setItem(sendLaterKey(userId), on ? 'on' : 'off');
  } catch {
    throw new Error('This device could not save that setting.');
  }
}
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const OFFLINE_NOT_SENT = 'You were offline — not sent. Press Retry when you’re back online.';
export async function flushQueue(userId: string, onChange?: () => void) {
  if (getLocalSignOutStatus() || queueRetryTimers.has(userId)) return;
  if (flushingUsers.has(userId)) {
    repeatFlushes.add(userId);
    return;
  }
  flushingUsers.add(userId);
  const epoch = localDataEpoch;
  try {
    do {
      repeatFlushes.delete(userId);
      if (epoch !== localDataEpoch || getLocalSignOutStatus()) return;
      const db = await dbPromise;
      const stored = (await db.getAll('queue')).filter((message) => message.userId === userId);
      const messages: PendingMessage[] = [];
      for (const item of stored) {
        const opened = await openPending(item);
        // Its words were sealed with a device key this device no longer has: nothing left to send. (When the key
        // can't be loaded just now, it waits.)
        if (opened === LOST) await db.delete('queue', item.clientNonce);
        else if (opened) messages.push(opened);
      }
      for (const message of messages.sort((a, b) => a.createdLocal - b.createdLocal)) {
        if (message.state === 'failed') continue;
        let current = message;
        try {
          const upload = (form: FormData) =>
            api<{ id: string }>('/uploads', {
              method: 'POST',
              body: form,
              headers: { 'X-Nexus-Account': userId },
            });
          // 0.80.1: if the encryption check failed while Orbit started offline, it's tried again first — before the
          // files go up, so they're sealed too (else the message couldn't name them sealed and failed).
          await settleBeforeSending();
          // 0.68.1: in an encrypted chat files are sealed here before they're uploaded.
          const sealFiles = mustSealFiles(current.scopeType);
          while (current.attachmentFiles?.length) {
            const [file, ...remaining] = current.attachmentFiles;
            const uploaded = await uploadAttachment(current.scopeType, file.blob, file.name, {
              mime: file.mime,
              upload,
            });
            if (epoch !== localDataEpoch || getLocalSignOutStatus()) return;
            current = {
              ...current,
              attachmentIds: [...current.attachmentIds, uploaded.id],
              attachmentFiles: remaining,
              uploadedNames: [...(current.uploadedNames ?? []), file.name],
            };
            await db.put('queue', await storedPending(current));
            onChange?.();
          }
          // A saved GIF or sticker is readable on the host: an encrypted chat gets a sealed copy instead.
          while (sealFiles && current.savedMedia?.length) {
            const [item, ...remaining] = current.savedMedia;
            const uploaded = await sealSavedMedia(current.scopeType, item, upload);
            if (epoch !== localDataEpoch || getLocalSignOutStatus()) return;
            current = {
              ...current,
              attachmentIds: [...current.attachmentIds, uploaded.id],
              savedMedia: remaining,
              uploadedNames: [...(current.uploadedNames ?? []), `${item.name} (${item.kind})`],
            };
            await db.put('queue', await storedPending(current));
            onChange?.();
          }
          if (epoch !== localDataEpoch || getLocalSignOutStatus()) return;
          const target = current.threadRootId
            ? `/threads/${current.threadRootId}`
            : `/messages/${current.scopeType}/${current.scopeId}`;
          const rest = {
            ...(current.title ? { title: current.title } : {}),
            replyTo: current.replyTo,
            ...(current.replyPing === false ? { replyPing: false } : {}),
            forwardedFrom: current.forwardedFrom,
            attachmentIds: current.attachmentIds,
            mediaLibraryIds: current.savedMedia?.map((item) => item.id) ?? [],
            clientNonce: current.clientNonce,
            // 0.81: beside the sealed envelope, like `everyone` — the host can't read which words were said.
            ...(current.botTriggers?.length ? { botTriggers: current.botTriggers } : {}),
          };
          // 0.68: direct and group chats are sealed here, just before sending (with the chat's key of now).
          if (mustSeal(current.scopeType, current.body)) {
            const sending = current;
            await withFreshKey(sending.scopeId, async (attempt) => {
              const sealed = await filesFor(sending.attachmentIds)
                .then((files) =>
                  sealFor(
                    sending.scopeId,
                    sending.clientNonce,
                    sending.body,
                    sending.mentionRefs,
                    attempt,
                    files,
                  ),
                )
                .catch((error) => {
                  throw error instanceof ApiError ? error : new ApiError(400, errorText(error));
                });
              return post(target, { ...rest, ...sealed }, { 'X-Nexus-Account': userId });
            });
            void forgetSealedUploads(sending.attachmentIds);
          } else
            await post(
              target,
              { ...rest, body: current.body, mentionRefs: current.mentionRefs },
              { 'X-Nexus-Account': userId },
            );
          if (epoch !== localDataEpoch) return;
          await db.delete('queue', current.clientNonce);
          queueRetryAttempts.delete(userId);
          onChange?.();
        } catch (error) {
          if (epoch !== localDataEpoch) return;
          if (error instanceof ApiError && error.status === 0 && !sendWhenBackOnline(userId)) {
            await db.put(
              'queue',
              await storedPending({ ...current, state: 'failed', error: OFFLINE_NOT_SENT }),
            );
            queueRetryAttempts.delete(userId);
            onChange?.();
            continue;
          }
          const permanentMessageFailure =
            error instanceof ApiError &&
            error.status >= 400 &&
            error.status < 500 &&
            ![401, 408, 425, 429].includes(error.status) &&
            !(error.status === 403 && ['Invalid host', 'Invalid origin'].includes(error.message));
          if (!permanentMessageFailure) {
            if (
              error instanceof ApiError &&
              (error.status === 0 || [408, 425, 429].includes(error.status) || error.status >= 500)
            )
              scheduleQueueRetry(userId, onChange);
            return;
          }
          await db.put('queue', await storedPending({ ...current, state: 'failed', error: error.message }));
          queueRetryAttempts.delete(userId);
          onChange?.();
          // A rejected message must not hold later, independently valid messages in the queue.
        }
      }
    } while (repeatFlushes.has(userId));
  } finally {
    repeatFlushes.delete(userId);
    flushingUsers.delete(userId);
  }
}
export function wakeQueue(userId: string, onChange?: () => void) {
  const timer = queueRetryTimers.get(userId);
  if (timer) clearTimeout(timer);
  queueRetryTimers.delete(userId);
  return flushQueue(userId, onChange);
}
export async function retryMessage(clientNonce: string) {
  if (getLocalSignOutStatus()) return;
  const db = await dbPromise;
  const message = await db.get('queue', clientNonce);
  if (message && !getLocalSignOutStatus())
    await db.put('queue', { ...message, state: 'queued', error: undefined });
}
export async function discardMessage(clientNonce: string) {
  await (await dbPromise).delete('queue', clientNonce);
}
export async function clearLocalData() {
  blockStagedAttachmentWrites();
  localDataEpoch++;
  cancelQueueRetries();
  // Let writes already inside Cache.put finish before deleting account caches.
  await drainStagedAttachmentWrites();
  const errors: string[] = [];
  try {
    const confirmed = await messageServiceWorker({ type: 'USER', userId: null }, 500);
    if (navigator.serviceWorker?.controller && !confirmed) errors.push('media worker');
  } catch {
    errors.push('media worker');
  }
  try {
    await forgetE2eeKeys();
  } catch {
    errors.push('encryption keys');
  }
  try {
    const db = await dbPromise;
    for (const store of ['messages', 'messageRecords', 'queue', 'bootstrap'] as const) {
      try {
        await db.clear(store);
      } catch {
        errors.push(
          store === 'queue'
            ? 'queued messages'
            : store === 'bootstrap'
              ? 'account details'
              : 'cached messages',
        );
      }
    }
  } catch {
    errors.push('cached messages, queued messages, and account details');
  }
  if ('caches' in globalThis) {
    try {
      for (const name of await caches.keys()) {
        // Keep the public app shell so an offline browser can still display the locked sign-in screen.
        const publicShell =
          name === 'nexus-shell-v1' ||
          name === 'nexus-shell-meta-v2' ||
          /^nexus-shell-v2-[a-f0-9-]{36}$/.test(name);
        if (!name.startsWith('nexus-') || publicShell) continue;
        try {
          if (!(await caches.delete(name)) && (await caches.has(name))) errors.push('cached files');
        } catch {
          errors.push('cached files');
        }
      }
    } catch {
      errors.push('cached files');
    }
  }
  // 0.56: the desktop app keeps downloaded files across restarts now, so signing out empties that cache too.
  try {
    await globalThis.window?.nexusDesktop?.clearCache?.();
  } catch {
    errors.push('cached files');
  }
  try {
    const names = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter(
      (name): name is string =>
        !!name &&
        (name.startsWith('nexus-media-limit:') ||
          name.startsWith('nexus-ice-servers:') ||
          name.startsWith(DRAFT_STORAGE_PREFIX)),
    );
    for (const name of names) {
      try {
        localStorage.removeItem(name);
        if (localStorage.getItem(name) !== null) throw new Error('Storage kept the key');
      } catch {
        errors.push(
          name.startsWith(DRAFT_STORAGE_PREFIX)
            ? 'saved drafts'
            : name.startsWith('nexus-ice-servers:')
              ? 'saved call credentials'
              : 'cache preferences',
        );
      }
    }
  } catch {
    errors.push('saved drafts, call credentials, and cache preferences');
  }
  if (errors.length) throw new Error(`Could not clear ${[...new Set(errors)].join(', ')} from this device.`);
}
export async function bindMediaUser(userId: string) {
  checkedUserId(userId);
  if (getLocalSignOutStatus()) return;
  void sealOldOfflineCache().catch(() => {});
  await messageServiceWorker(
    { type: 'USER', userId, mediaLimitBytes: getCachedAttachmentLimitMiB(userId) * MIB },
    500,
  );
}
