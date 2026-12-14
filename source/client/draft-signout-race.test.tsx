import { afterEach, expect, it, vi } from 'vitest';

vi.mock('idb', () => ({
  openDB: async () => ({ clear: async () => {} }),
}));

import { resumeStagedAttachmentWrites, saveStagedAttachment, type StagedDraftAttachment } from './drafts';
import { beginLocalSignOut, clearLocalData, clearLocalSignOut } from './offline';

function fakeStorage() {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

afterEach(() => {
  resumeStagedAttachmentWrites();
  vi.unstubAllGlobals();
});

it('drains an in-flight staged file write before account cache deletion', async () => {
  let releasePut = () => {};
  const putGate = new Promise<void>((resolve) => {
    releasePut = resolve;
  });
  let putEntered = () => {};
  const putStarted = new Promise<void>((resolve) => {
    putEntered = resolve;
  });
  const entries = new Map<string, Response>();
  const cachesByName = new Map<string, Map<string, Response>>();
  let cacheDeleted = false;
  vi.stubGlobal('location', { origin: 'http://nexus.test' });
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
  vi.stubGlobal('navigator', { serviceWorker: undefined });
  vi.stubGlobal('caches', {
    open: async (name: string) => {
      cachesByName.set(name, entries);
      return {
        match: async (request: Request) => entries.get(request.url)?.clone(),
        keys: async () => [...entries.keys()].map((url) => new Request(url)),
        put: async (request: Request, response: Response) => {
          putEntered();
          await putGate;
          cachesByName.set(name, entries);
          entries.set(request.url, response.clone());
        },
        delete: async (request: Request) => entries.delete(request.url),
      };
    },
    keys: async () => [...cachesByName.keys()],
    has: async (name: string) => cachesByName.has(name),
    delete: async (name: string) => {
      cacheDeleted = true;
      entries.clear();
      return cachesByName.delete(name);
    },
  });

  const scope = { type: 'channel' as const, id: 'general' };
  const file: StagedDraftAttachment = {
    key: 'pending-file',
    name: 'private.txt',
    mime: 'text/plain',
    order: 1,
    blob: Object.assign(new Blob(['private bytes'], { type: 'text/plain' }), {
      name: 'private.txt',
      lastModified: 1,
    }) as File,
  };
  const save = saveStagedAttachment('old-account', scope, file);
  await putStarted;
  beginLocalSignOut();
  const clear = clearLocalData();
  await expect(saveStagedAttachment('old-account', scope, { ...file, key: 'late-file' })).rejects.toThrow(
    /account is being switched/,
  );
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(cacheDeleted).toBe(false);

  releasePut();
  await save;
  await clear;
  expect(cacheDeleted).toBe(true);
  expect(cachesByName.has('nexus-staged-attachments-v1')).toBe(false);
  expect(entries.size).toBe(0);

  clearLocalSignOut();
  await expect(
    saveStagedAttachment('old-account', scope, { ...file, id: 'late-upload', blob: undefined }),
  ).rejects.toThrow('This attachment is no longer staged.');
});

it('0.56: signing out also empties the desktop app file cache', async () => {
  const clearCache = vi.fn(async () => true);
  vi.stubGlobal('window', { nexusDesktop: { clearCache } });
  vi.stubGlobal('location', { origin: 'http://nexus.test' });
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
  vi.stubGlobal('navigator', { serviceWorker: undefined });
  vi.stubGlobal('caches', { keys: async () => [], has: async () => false, delete: async () => true });
  await clearLocalData();
  expect(clearCache).toHaveBeenCalledOnce();
});
