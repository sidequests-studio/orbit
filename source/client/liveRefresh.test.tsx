import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { createLiveRefresh } from './liveRefresh';

afterEach(() => vi.useRealTimers());

test('refresh bursts keep slow requests alive and fetch changes arriving during them', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  let value = 0;
  let slow = false;
  let finish: (() => void) | undefined;
  const signals: AbortSignal[] = [];
  const observer = new QueryObserver(client, {
    queryKey: ['messages', 'channel', 'busy'],
    queryFn: async ({ signal }) => {
      signals.push(signal);
      const snapshot = value;
      if (slow) await new Promise<void>((resolve) => (finish = resolve));
      return snapshot;
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  expect(observer.getCurrentResult().data).toBe(0);
  const refresh = createLiveRefresh(client);
  value = 1;
  slow = true;
  refresh.enqueue(['messages', 'channel', 'busy']);
  await vi.advanceTimersByTimeAsync(250);
  expect(signals).toHaveLength(2);
  value = 2;
  for (let index = 0; index < 100; index++) refresh.enqueue(['messages', 'channel', 'busy']);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(signals).toHaveLength(2);
  expect(signals.some((signal) => signal.aborted)).toBe(false);
  slow = false;
  finish!();
  await vi.advanceTimersByTimeAsync(250);
  expect(observer.getCurrentResult().data).toBe(2);
  expect(signals).toHaveLength(3);
  refresh.enqueue(['messages', 'channel', 'busy']);
  refresh.dispose();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(signals).toHaveLength(3);
  unsubscribe();
  client.clear();
});

test('a continuous stream refreshes before the stream stops', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const refresh = createLiveRefresh(client);
  for (let index = 0; index < 20; index++) {
    refresh.enqueue(['messages', 'channel', 'busy']);
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(invalidate).toHaveBeenCalledTimes(4);
  refresh.dispose();
  client.clear();
});

test('a sustained paged conversation refresh stays within a background request budget and catches up', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  let value = 0;
  let requests = 0;
  const observer = new QueryObserver(client, {
    queryKey: ['messages', 'conversation', 'busy'],
    queryFn: async () => {
      requests++;
      return { pages: [{ value }, { value }] };
    },
  });
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  const refresh = createLiveRefresh(client);
  for (let index = 1; index <= 150; index++) {
    value = index;
    refresh.enqueue(['messages', 'conversation', 'busy']);
    await vi.advanceTimersByTimeAsync(200);
  }
  expect(requests).toBeGreaterThan(10);
  expect(requests).toBeLessThanOrEqual(25);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(observer.getCurrentResult().data?.pages[1].value).toBe(150);
  refresh.dispose();
  unsubscribe();
  client.clear();
});

test('400 loaded pages refresh through one bounded handler and catch-up continuations without refetching history', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const queryFn = vi.fn(async () => ({ pages: Array.from({ length: 400 }, () => ({ messages: [] })) }));
  let remaining = 3;
  const liveRefresh = vi.fn(async () => --remaining > 0);
  const key = ['messages', 'channel', 'deep'];
  const observer = new QueryObserver(client, { queryKey: key, queryFn, meta: { liveRefresh } });
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  const refresh = createLiveRefresh(client);
  refresh.enqueue(['messages']);
  refresh.enqueue(key);
  await vi.advanceTimersByTimeAsync(2000);
  expect(liveRefresh).toHaveBeenCalledTimes(3);
  expect(queryFn).toHaveBeenCalledTimes(1);
  expect(observer.getCurrentResult().data!.pages).toHaveLength(400);
  refresh.dispose();
  unsubscribe();
  client.clear();
});

test('channel thread actions stay current without reserving unused conversation receipts', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const liveRefresh = vi.fn(async () => false);
  const observer = new QueryObserver(client, {
    queryKey: ['threads', 'channel-root'],
    queryFn: async () => ({ pages: [{}] }),
    meta: { liveRefresh, liveReceiptCost: 0 },
  });
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(0);
  const refresh = createLiveRefresh(client);
  for (let n = 0; n < 20; n++) {
    refresh.enqueue(['threads', 'channel-root']);
    await vi.advanceTimersByTimeAsync(250);
  }
  expect(liveRefresh).toHaveBeenCalledTimes(20);
  refresh.dispose();
  unsubscribe();
  client.clear();
});

test('more than 32 active queries are refreshed in separate affordable batches', async () => {
  vi.useFakeTimers();
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const fetch = vi.fn(async () => 1);
  const observers = Array.from(
    { length: 40 },
    (_, n) => new QueryObserver(client, { queryKey: ['batch', n], queryFn: fetch }),
  );
  const unsubs = observers.map((observer) => observer.subscribe(() => {}));
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(40);
  const refresh = createLiveRefresh(client);
  refresh.enqueue(['batch']);
  await vi.advanceTimersByTimeAsync(250);
  expect(fetch.mock.calls.length - 40).toBeLessThanOrEqual(32);
  await vi.advanceTimersByTimeAsync(5000);
  expect(fetch).toHaveBeenCalledTimes(80);
  refresh.dispose();
  unsubs.forEach((unsub) => unsub());
  client.clear();
});
