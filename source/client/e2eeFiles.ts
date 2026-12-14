// 0.68.1 (Day 2, 4 Dec 2026): files, pictures and voice messages in end-to-end encrypted chats.
//
// Sending: a file for a direct or group chat is sealed here with a key of its own and uploaded under a random name
// (`uploadAttachment`); its key and real name wait in this device's key store until the message that carries them
// is sent (client/e2ee.ts `filesFor`). Seeing: opening a message gives each file its real name and key; the
// sealed bytes are downloaded and opened here (`openSealedFile`) into a blob: address the screens use like any
// file's. The crypto is shared/e2ee.ts.
import * as E from '../shared/e2ee';
import { storedMime } from '../shared/fileLimits';
import type { GifProvenance } from '../shared/gifCatalog';
import type { Attachment, Message, SavedMedia } from '../shared/types';
import { api, ApiError, uploadFile } from './api';
import { mustSealFiles, rememberSealedUpload, settleBeforeSending, useE2ee } from './e2ee';
import { rememberImageSize } from './imageSizes';
import { forgetOpenedBlob, openedBlob, rememberOpenedBlob } from './openedBlobs';

type ScopeType = 'channel' | 'conversation';
type Upload = (
  form: FormData,
  options: { signal?: AbortSignal; onProgress?: (fraction: number) => void },
) => Promise<{ id: string }>;
export type UploadOptions = {
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  /** The file's type when the blob doesn't say (a queued file). */
  mime?: string;
  /** Sent from the saved GIFs and stickers. */
  kind?: 'gif' | 'sticker';
  /** 0.80.1: a catalog GIF's credit, sealed with it. */
  provenance?: GifProvenance;
  /** How to upload (the offline queue uses its own, with the account header). */
  upload?: Upload;
};

/**
 * Uploads a file for a chat or a channel. In an end-to-end encrypted chat it's sealed here first and the host gets
 * unreadable bytes under a random name. Throws like `mustSeal` when it must be sealed and can't be (locked).
 */
export async function uploadAttachment(
  scopeType: ScopeType,
  file: Blob,
  name: string,
  options: UploadOptions = {},
): Promise<{ id: string; sealed?: E.SealedFile }> {
  const upload = options.upload ?? ((form, extra) => uploadFile<{ id: string }>(form, extra));
  const mime = options.mime || file.type || 'application/octet-stream';
  // 0.80.1: a failed start-up check (Orbit opened offline) is tried again first, so the file isn't sent unsealed
  // into a chat whose message then has to name it sealed.
  await settleBeforeSending();
  if (!mustSealFiles(scopeType)) {
    const form = new FormData();
    form.append('file', file.type === mime ? file : new Blob([file], { type: mime }), name);
    return { id: (await upload(form, options)).id };
  }
  const { tag, key } = E.newFileKey();
  const looks = await describe(file, mime).catch(() => ({}));
  const sealed = await E.sealFile(file, key);
  if (options.signal?.aborted) throw new DOMException('Upload cancelled', 'AbortError');
  const form = new FormData();
  form.append('file', sealed, tag);
  const { id } = await upload(form, options);
  const meta: E.SealedFile = {
    tag,
    key,
    name: E.safeFileName(name),
    mime,
    size: file.size,
    ...looks,
    ...(options.kind ? { kind: options.kind } : {}),
    ...(options.provenance ? { provenance: options.provenance } : {}),
  };
  await rememberSealedUpload(id, meta);
  return { id, sealed: meta };
}

// ---------- how a picture or video looks (kept inside the message, so its space is kept before it opens) ----------
const THUMB_SIDE = 40;
const THUMB_MAX = 4000;
async function describe(file: Blob, mime: string): Promise<Pick<E.SealedFile, 'width' | 'height' | 'thumb'>> {
  if (typeof document === 'undefined') return {};
  if (mime.startsWith('image/') && typeof createImageBitmap === 'function' && file.size <= 50 * 1024 * 1024) {
    const bitmap = await createImageBitmap(file);
    try {
      return { width: bitmap.width, height: bitmap.height, ...thumbOf(bitmap, bitmap.width, bitmap.height) };
    } finally {
      bitmap.close();
    }
  }
  if (mime.startsWith('video/')) return videoLooks(file);
  return {};
}
function thumbOf(source: CanvasImageSource, width: number, height: number) {
  if (!width || !height) return {};
  const scale = Math.min(1, THUMB_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return {};
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const thumb = canvas.toDataURL('image/jpeg', 0.6);
  return thumb.startsWith('data:image/jpeg;base64,') && thumb.length <= THUMB_MAX ? { thumb } : {};
}
async function videoLooks(file: Blob): Promise<Pick<E.SealedFile, 'width' | 'height' | 'thumb'>> {
  const url = URL.createObjectURL(file);
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error('slow')), 4000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error('unreadable'));
      };
      video.src = url;
    });
    const { videoWidth: width, videoHeight: height } = video;
    if (!width || !height) return {};
    return { width, height, ...thumbOf(video, width, height) };
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

// ---------- opening ----------
/** Opened files kept in memory (as blob: addresses), the oldest let go past this much. */
const OPENED_LIMIT = 400 * 1024 * 1024;
const opened = new Map<string, { url: string; bytes: number }>();
const opening = new Map<string, Promise<string>>();
const progressOf = new Map<string, number>();
const failures = new Map<string, string>();
let openedBytes = 0;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());
export function subscribeOpened(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const openedUrl = (id: string) => opened.get(id)?.url ?? null;
export const openingProgress = (id: string) => progressOf.get(id) ?? null;
export const openFailure = (id: string) => failures.get(id) ?? null;
export const isOpening = (id: string) => opening.has(id);

function keep(id: string, url: string, blob: Blob) {
  opened.set(id, { url, bytes: blob.size });
  rememberOpenedBlob(url, blob);
  openedBytes += blob.size;
  for (const [oldId, entry] of opened) {
    if (openedBytes <= OPENED_LIMIT || oldId === id) break;
    URL.revokeObjectURL(entry.url);
    forgetOpenedBlob(entry.url);
    opened.delete(oldId);
    openedBytes -= entry.bytes;
  }
}
/** Signing out (or another account) lets go of every opened file. */
export function forgetOpenedFiles() {
  for (const entry of opened.values()) {
    URL.revokeObjectURL(entry.url);
    forgetOpenedBlob(entry.url);
  }
  opened.clear();
  progressOf.clear();
  failures.clear();
  openedBytes = 0;
  changed();
}
useE2ee.subscribe((now, before) => {
  if (now.userId !== before.userId || (now.status === 'off' && before.status !== 'off')) forgetOpenedFiles();
});

async function* streamOf(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/**
 * Downloads a sealed file and opens it here. Resolves to a blob: address of the real file (the same one for
 * everyone who asks). Throws when it can't be downloaded or was changed on the way.
 */
export function openSealedFile(file: Pick<Attachment, 'id' | 'url' | 'sealedFile'>): Promise<string> {
  const meta = file.sealedFile;
  if (!meta) return Promise.resolve(file.url);
  const known = opened.get(file.id);
  if (known) return Promise.resolve(known.url);
  const running = opening.get(file.id);
  if (running) return running;
  const user = useE2ee.getState().userId;
  const task = (async () => {
    failures.delete(file.id);
    progressOf.set(file.id, 0);
    changed();
    let response: Response;
    try {
      response = await fetch(file.url, { credentials: 'include' });
    } catch {
      throw new Error('Can’t reach the server to download this file.');
    }
    if (!response.ok)
      throw new Error(
        response.status === 404 || response.status === 403
          ? 'This file isn’t on the server any more.'
          : 'This file couldn’t be downloaded.',
      );
    let shown = 0;
    const pieces = await E.openFile(
      response.body ? streamOf(response.body) : await response.blob(),
      meta,
      (fraction) => {
        const percent = Math.floor(fraction * 100);
        if (percent === shown) return;
        shown = percent;
        progressOf.set(file.id, fraction);
        changed();
      },
    );
    const blob = new Blob(pieces, { type: storedMime(meta.mime) });
    const url = URL.createObjectURL(blob);
    if (useE2ee.getState().userId !== user) {
      URL.revokeObjectURL(url);
      throw new Error('Signed out.');
    }
    if (meta.width && meta.height) rememberImageSize(url, meta.width, meta.height);
    keep(file.id, url, blob);
    return url;
  })();
  opening.set(file.id, task);
  task
    .catch((error: unknown) => {
      failures.set(file.id, error instanceof Error ? error.message : 'This file couldn’t be opened.');
    })
    .finally(() => {
      opening.delete(file.id);
      progressOf.delete(file.id);
      changed();
    });
  return task;
}

/** The file itself (opened when sealed), for sending it on. */
async function fileBlob(file: Attachment): Promise<Blob> {
  const url = await openSealedFile(file);
  let blob = openedBlob(url);
  if (!blob) {
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) throw new ApiError(response.status, `${file.name} couldn’t be downloaded.`);
    blob = await response.blob();
  }
  return blob.type === file.mime ? blob : new Blob([blob], { type: file.mime });
}

/**
 * What a forward needs for its files. The host copies a file along only when it stays as it is (sealed into an
 * encrypted chat, readable into a readable one); for the other cases this device sends its own copy — opened from
 * an encrypted chat, or sealed for one.
 */
export async function forwardFiles(
  message: Pick<Message, 'attachments'>,
  target: { type: ScopeType; id: string },
): Promise<{ attachmentIds: string[]; sealedFiles: E.SealedFile[] }> {
  if (message.attachments.some((file) => file.locked))
    throw new ApiError(400, 'Unlock this message before forwarding it.');
  const sealHere = mustSealFiles(target.type);
  const result = { attachmentIds: [] as string[], sealedFiles: [] as E.SealedFile[] };
  for (const file of message.attachments) {
    if (file.sealedFile && sealHere) result.sealedFiles.push(file.sealedFile);
    else if (!file.sealedFile && !sealHere) continue;
    else {
      const copy = await uploadAttachment(target.type, await fileBlob(file), file.name, {
        mime: file.mime,
        ...(file.mediaKind ? { kind: file.mediaKind } : {}),
      });
      result.attachmentIds.push(copy.id);
    }
  }
  return result;
}

/**
 * A saved GIF or sticker for an encrypted chat: the saved one is readable on the host, so a sealed copy is sent
 * instead (the host can't tell which one it was).
 */
export async function sealSavedMedia(
  scopeType: ScopeType,
  item: { id: string; name: string; kind: 'gif' | 'sticker' },
  upload?: Upload,
) {
  const saved = (await api<SavedMedia[]>('/media-library')).find((entry) => entry.id === item.id);
  if (!saved) throw new ApiError(400, 'Saved media is unavailable');
  const response = await fetch(saved.url, { credentials: 'include' });
  if (!response.ok) throw new ApiError(response.status, 'Saved media is unavailable');
  return uploadAttachment(scopeType, await response.blob(), saved.name, {
    mime: saved.mime,
    kind: saved.kind,
    ...(saved.provenance ? { provenance: saved.provenance } : {}),
    ...(upload ? { upload } : {}),
  });
}
