import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_SIZE_LABEL } from '../shared/fileLimits';
import { validMentionRefs, type MentionInputRef } from './mentionRefs';

export type DraftScope = { type: 'channel' | 'conversation' | 'thread'; id: string };

export const DRAFT_STORAGE_PREFIX = 'nexus-draft:v1:';
const DRAFT_REF_STORAGE_PREFIX = `${DRAFT_STORAGE_PREFIX}refs:`;
// clearLocalData removes every nexus-* Cache Storage entry when an account is switched.
const STAGED_ATTACHMENT_CACHE = 'nexus-staged-attachments-v1';
const pendingAttachmentWrites = new Map<string, Promise<void>>();
let stagedWritesBlocked = false;
export const MAX_STAGED_ATTACHMENTS = 10;
export const MAX_STAGED_ATTACHMENT_BYTES = MAX_ATTACHMENT_BYTES;

export type StagedDraftAttachment = {
  key: string;
  name: string;
  mime: string;
  order: number;
  id?: string;
  mediaId?: string;
  kind?: 'gif' | 'sticker';
  blob?: File;
};

type StoredAttachment = Omit<StagedDraftAttachment, 'blob'> & {
  version: 1;
  hasBlob: boolean;
  lastModified?: number;
};

function attachmentPrefix(userId: string, scope: DraftScope) {
  return new URL(
    `/__nexus_staged_attachments_v1/${encodeURIComponent(userId)}/${scope.type}/${encodeURIComponent(scope.id)}/`,
    location.origin,
  ).href;
}

function attachmentRequest(userId: string, scope: DraftScope, key: string) {
  return new Request(`${attachmentPrefix(userId, scope)}${encodeURIComponent(key)}`);
}

async function attachmentCache() {
  if (!('caches' in globalThis)) throw new Error('Local attachment storage is unavailable.');
  return caches.open(STAGED_ATTACHMENT_CACHE);
}

function serializeAttachmentWrite(userId: string, scope: DraftScope, task: () => Promise<void>) {
  const prefix = attachmentPrefix(userId, scope);
  const previous = pendingAttachmentWrites.get(prefix);
  const current = (previous?.catch(() => {}) ?? Promise.resolve()).then(task);
  pendingAttachmentWrites.set(prefix, current);
  void current
    .finally(() => {
      if (pendingAttachmentWrites.get(prefix) === current) pendingAttachmentWrites.delete(prefix);
    })
    .catch(() => {});
  return current;
}

export function blockStagedAttachmentWrites() {
  stagedWritesBlocked = true;
}

export function resumeStagedAttachmentWrites() {
  stagedWritesBlocked = false;
}

export async function drainStagedAttachmentWrites() {
  while (pendingAttachmentWrites.size) await Promise.allSettled([...pendingAttachmentWrites.values()]);
}

function validStoredAttachment(value: unknown): value is StoredAttachment {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<StoredAttachment>;
  return (
    item.version === 1 &&
    typeof item.key === 'string' &&
    item.key.length > 0 &&
    typeof item.name === 'string' &&
    typeof item.mime === 'string' &&
    typeof item.order === 'number' &&
    Number.isFinite(item.order) &&
    typeof item.hasBlob === 'boolean' &&
    (item.id === undefined || typeof item.id === 'string') &&
    (item.mediaId === undefined || typeof item.mediaId === 'string') &&
    (item.kind === undefined || item.kind === 'gif' || item.kind === 'sticker') &&
    (item.lastModified === undefined || typeof item.lastModified === 'number') &&
    (item.hasBlob || !!item.id || !!item.mediaId)
  );
}

export async function readStagedAttachments(
  userId: string,
  scope: DraftScope,
): Promise<StagedDraftAttachment[]> {
  await pendingAttachmentWrites.get(attachmentPrefix(userId, scope))?.catch(() => {});
  const cache = await attachmentCache();
  const prefix = attachmentPrefix(userId, scope);
  const items: StagedDraftAttachment[] = [];
  for (const request of await cache.keys()) {
    if (!request.url.startsWith(prefix)) continue;
    const response = await cache.match(request);
    const encoded = response?.headers.get('x-nexus-attachment');
    if (!response || !encoded) throw new Error('A staged attachment could not be restored.');
    let value: unknown;
    try {
      value = JSON.parse(decodeURIComponent(encoded));
    } catch {
      throw new Error('A staged attachment could not be restored.');
    }
    if (!validStoredAttachment(value) || request.url !== attachmentRequest(userId, scope, value.key).url)
      throw new Error('A staged attachment could not be restored.');
    const blob = value.hasBlob ? await response.blob() : undefined;
    if (blob && blob.size > MAX_STAGED_ATTACHMENT_BYTES)
      throw new Error('A staged attachment exceeds the upload limit.');
    items.push({
      key: value.key,
      name: value.name,
      mime: value.mime,
      order: value.order,
      id: value.id,
      mediaId: value.mediaId,
      kind: value.kind,
      blob: blob
        ? new File([blob], value.name, { type: value.mime, lastModified: value.lastModified })
        : undefined,
    });
  }
  if (items.length > MAX_STAGED_ATTACHMENTS)
    throw new Error('Too many staged attachments were found on this device.');
  return items.sort((left, right) => left.order - right.order);
}

export async function saveStagedAttachment(
  userId: string,
  scope: DraftScope,
  item: StagedDraftAttachment,
): Promise<void> {
  if (item.blob && item.blob.size > MAX_STAGED_ATTACHMENT_BYTES)
    throw new Error(`${item.name} is larger than the ${MAX_ATTACHMENT_SIZE_LABEL} upload limit.`);
  if (stagedWritesBlocked) throw new Error('The account is being switched. This attachment was not saved.');
  await serializeAttachmentWrite(userId, scope, async () => {
    if (stagedWritesBlocked || localStorage.getItem('nexus-local-sign-out:v1'))
      throw new Error('The account is being switched. This attachment was not saved.');
    const cache = await attachmentCache();
    const request = attachmentRequest(userId, scope, item.key);
    if (!(await cache.match(request))) {
      if (item.id) throw new Error('This attachment is no longer staged.');
      const count = (await cache.keys()).filter((entry) =>
        entry.url.startsWith(attachmentPrefix(userId, scope)),
      ).length;
      if (count >= MAX_STAGED_ATTACHMENTS) throw new Error('A message can have at most 10 attachments.');
    }
    if (stagedWritesBlocked || localStorage.getItem('nexus-local-sign-out:v1'))
      throw new Error('The account is being switched. This attachment was not saved.');
    const metadata: StoredAttachment = {
      version: 1,
      key: item.key,
      name: item.name,
      mime: item.mime,
      order: item.order,
      id: item.id,
      mediaId: item.mediaId,
      kind: item.kind,
      hasBlob: !!item.blob,
      lastModified: item.blob?.lastModified,
    };
    const response = new Response(item.blob ?? new Blob([]), {
      headers: { 'x-nexus-attachment': encodeURIComponent(JSON.stringify(metadata)) },
    });
    await cache.put(request, response);
  });
}

export async function deleteStagedAttachment(userId: string, scope: DraftScope, key: string): Promise<void> {
  await serializeAttachmentWrite(userId, scope, async () => {
    const cache = await attachmentCache();
    await cache.delete(attachmentRequest(userId, scope, key));
  });
}

export async function clearStagedAttachments(userId: string, scope: DraftScope): Promise<void> {
  await serializeAttachmentWrite(userId, scope, async () => {
    const cache = await attachmentCache();
    const prefix = attachmentPrefix(userId, scope);
    for (const request of await cache.keys()) {
      if (request.url.startsWith(prefix)) await cache.delete(request);
    }
  });
}

function draftKey(userId: string, scope: DraftScope) {
  return `${DRAFT_STORAGE_PREFIX}${encodeURIComponent(userId)}:${scope.type}:${encodeURIComponent(scope.id)}`;
}

function draftRefKey(userId: string, scope: DraftScope) {
  return `${DRAFT_REF_STORAGE_PREFIX}${encodeURIComponent(userId)}:${scope.type}:${encodeURIComponent(scope.id)}`;
}

export function readDraft(userId: string, scope: DraftScope): string {
  try {
    return localStorage.getItem(draftKey(userId, scope)) ?? '';
  } catch {
    return '';
  }
}

export function readDraftMentions(userId: string, scope: DraftScope, text: string): MentionInputRef[] {
  try {
    const saved = localStorage.getItem(draftRefKey(userId, scope));
    if (!saved) return [];
    const value: unknown = JSON.parse(saved);
    if (!value || typeof value !== 'object' || !('body' in value) || !('refs' in value)) return [];
    if (value.body !== text || !Array.isArray(value.refs) || value.refs.length > 32) return [];
    return validMentionRefs(text, value.refs as MentionInputRef[]);
  } catch {
    return [];
  }
}

export function writeDraft(
  userId: string,
  scope: DraftScope,
  text: string,
  refs: MentionInputRef[] = [],
): boolean {
  try {
    const key = draftKey(userId, scope);
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    const refKey = draftRefKey(userId, scope);
    const validRefs = validMentionRefs(text, refs);
    if (text && validRefs.length)
      localStorage.setItem(refKey, JSON.stringify({ body: text, refs: validRefs }));
    else localStorage.removeItem(refKey);
    return true;
  } catch {
    return false;
  }
}
