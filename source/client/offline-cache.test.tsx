import { afterEach, describe, expect, it, vi } from 'vitest';

const queue = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb', () => ({
  openDB: async () => ({
    put: async (store: string, value: { clientNonce: string }) => {
      if (store === 'queue') queue.set(value.clientNonce, value);
    },
  }),
}));

import {
  DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB,
  getCachedAttachmentLimitMiB,
  getCachedAttachmentUsage,
  queueMessage,
  setCachedAttachmentLimitMiB,
} from './offline';

function fakeCacheStorage() {
  const all = new Map<string, Map<string, Response>>();
  return {
    all,
    open: async (name: string) => {
      if (!all.has(name)) all.set(name, new Map());
      const values = all.get(name)!;
      return {
        keys: async () => [...values.keys()].map((url) => new Request(url)),
        match: async (request: Request) => values.get(request.url)?.clone(),
        delete: async (request: Request) => values.delete(request.url),
      };
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  queue.clear();
});

describe('cached attachment limit setting', () => {
  it('trims only the selected account and leaves queued upload Blobs intact', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    });
    vi.stubGlobal('navigator', { serviceWorker: undefined });
    const cacheStorage = fakeCacheStorage();
    vi.stubGlobal('caches', cacheStorage);
    const url = 'http://nexus.test/api/attachments/file';
    cacheStorage.all.set('nexus-media-user-a', new Map([[url, new Response('saved for A')]]));
    cacheStorage.all.set('nexus-media-user-b', new Map([[url, new Response('saved for B')]]));
    const queuedBlob = new Blob(['unsent upload']);
    await queueMessage({
      clientNonce: 'pending-1',
      userId: 'user-a',
      scopeType: 'conversation',
      scopeId: 'conversation-1',
      body: '',
      attachmentIds: [],
      attachmentFiles: [{ name: 'unsent.txt', mime: 'text/plain', blob: queuedBlob }],
      createdLocal: 1,
      state: 'queued',
    });

    expect(getCachedAttachmentLimitMiB('user-a')).toBe(DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB);
    expect(await getCachedAttachmentUsage('user-a')).toEqual({ bytes: 11, entries: 1 });
    await setCachedAttachmentLimitMiB('user-a', 0);
    expect(getCachedAttachmentLimitMiB('user-a')).toBe(0);
    expect(getCachedAttachmentLimitMiB('user-b')).toBe(DEFAULT_CACHED_ATTACHMENT_LIMIT_MIB);
    expect(await getCachedAttachmentUsage('user-a')).toEqual({ bytes: 0, entries: 0 });
    expect(await getCachedAttachmentUsage('user-b')).toEqual({ bytes: 11, entries: 1 });
    expect((queue.get('pending-1') as { attachmentFiles: { blob: Blob }[] }).attachmentFiles[0].blob).toBe(
      queuedBlob,
    );
  });

  it('rejects fractional and oversized limits', async () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
    vi.stubGlobal('navigator', { serviceWorker: undefined });
    await expect(setCachedAttachmentLimitMiB('user-a', 1.5)).rejects.toThrow(RangeError);
    await expect(setCachedAttachmentLimitMiB('user-a', 513)).rejects.toThrow(RangeError);
  });
});
