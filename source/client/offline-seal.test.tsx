// 0.68.5: the offline copy of messages and the words of messages waiting to be sent are sealed with this device's
// key (offline.ts + localSeal.ts), and what 0.68.4 and before kept readable is sealed on the way.
import { afterEach, expect, test, vi } from 'vitest';
import type { Message } from '../shared/types';

/** A small stand-in for the idb library: enough of IndexedDB for the offline cache. */
const fake = vi.hoisted(() => {
  type Entry = { key: unknown; value: { cacheKey?: string; clientNonce?: string } & Record<string, unknown> };
  const stores: Record<string, Map<string, Entry>> = {
    messages: new Map(),
    messageRecords: new Map(),
    queue: new Map(),
    bootstrap: new Map(),
  };
  const id = (key: unknown) => JSON.stringify(key);
  const store = (name: string) => {
    const map = stores[name];
    const scoped = (cacheKey: string) =>
      [...map.values()].filter((entry) => entry.value.cacheKey === cacheKey);
    return {
      get: async (key: unknown) => map.get(id(key))?.value,
      put: async (value: Entry['value'], key?: unknown) => {
        const primary = key ?? value.clientNonce;
        map.set(id(primary), { key: primary, value });
      },
      delete: async (key: unknown) => void map.delete(id(key)),
      index: () => ({
        getAll: async (cacheKey: string) => scoped(cacheKey).map((entry) => entry.value),
        getAllKeys: async (cacheKey: string) => scoped(cacheKey).map((entry) => entry.key),
      }),
    };
  };
  const db = {
    get: (name: string, key: unknown) => store(name).get(key),
    put: (name: string, value: Entry['value'], key?: unknown) => store(name).put(value, key),
    delete: (name: string, key: unknown) => store(name).delete(key),
    getAll: async (name: string) => [...stores[name].values()].map((entry) => entry.value),
    getAllKeys: async (name: string) => [...stores[name].values()].map((entry) => entry.key),
    transaction: (names: string | string[]) => ({
      objectStore: store,
      store: typeof names === 'string' ? store(names) : undefined,
      done: Promise.resolve(),
      abort: () => {},
    }),
  };
  return { stores, db };
});
vi.mock('idb', () => ({ openDB: async () => fake.db }));

import { cachedMessages, cacheMessages, queueMessage, sealOldOfflineCache } from './offline';

const message = (id: string, body: string, createdAt: number) =>
  ({ id, body, createdAt }) as unknown as Message;
const everything = () =>
  JSON.stringify(Object.values(fake.stores).map((map) => [...map.values()].map((entry) => entry.value)));

afterEach(() => {
  for (const map of Object.values(fake.stores)) map.clear();
});

test('cached messages are kept sealed and come back as they were', async () => {
  await cacheMessages('amy', 'conversation', 'c1', [
    message('m2', 'second: the flowerpot', 2),
    message('m1', 'first: the spare key', 1),
  ]);
  expect(everything()).not.toContain('flowerpot');
  expect(everything()).not.toContain('spare key');
  expect((await cachedMessages('amy', 'conversation', 'c1')).map((item) => item.body)).toEqual([
    'first: the spare key',
    'second: the flowerpot',
  ]);
});

test('what 0.68.4 kept readable is shown, then sealed — records, old array caches and queued words', async () => {
  // A 0.68.4 record, a pre-0.62 array cache and a queued message, all readable.
  await fake.db.put(
    'messageRecords',
    { cacheKey: 'amy:conversation:c1', message: message('old', 'readable record', 1) },
    ['amy:conversation:c1', 'old'],
  );
  await fake.db.put('messages', [message('older', 'readable array', 0)] as never, 'amy:conversation:c2');
  await fake.db.put('queue', {
    clientNonce: 'q1',
    userId: 'amy',
    scopeType: 'conversation',
    scopeId: 'c1',
    body: 'readable queued words',
    attachmentIds: [],
    createdLocal: 1,
    state: 'queued',
  });
  expect((await cachedMessages('amy', 'conversation', 'c1')).map((item) => item.body)).toEqual([
    'readable record',
  ]);
  await vi.waitFor(() => expect(everything()).not.toContain('readable record'));

  await sealOldOfflineCache();
  expect(everything()).not.toContain('readable');
  expect((await cachedMessages('amy', 'conversation', 'c2')).map((item) => item.body)).toEqual([
    'readable array',
  ]);
  expect(fake.stores.messages.size).toBe(0);
});

test('a message waiting to be sent keeps its words sealed', async () => {
  await queueMessage({
    clientNonce: 'q2',
    userId: 'amy',
    scopeType: 'conversation',
    scopeId: 'c1',
    body: 'written offline, the flowerpot',
    title: 'A post title',
    attachmentIds: [],
    createdLocal: 2,
    state: 'queued',
  });
  expect(everything()).not.toContain('flowerpot');
  expect(everything()).not.toContain('A post title');
});

test('a record sealed with a device key this device no longer has is dropped, not shown', async () => {
  const lost = {
    sealedLocal: 1,
    key: 'an earlier device key',
    iv: btoa('123456789012'),
    data: btoa('not for this device at all'),
  };
  await fake.db.put('messageRecords', { cacheKey: 'amy:conversation:c3', sealed: lost }, [
    'amy:conversation:c3',
    'gone',
  ]);
  await cacheMessages('amy', 'conversation', 'c3', [message('kept', 'still here', 5)]);
  expect((await cachedMessages('amy', 'conversation', 'c3')).map((item) => item.id)).toEqual(['kept']);
  await vi.waitFor(() =>
    expect(fake.stores.messageRecords.has(JSON.stringify(['amy:conversation:c3', 'gone']))).toBe(false),
  );
});
