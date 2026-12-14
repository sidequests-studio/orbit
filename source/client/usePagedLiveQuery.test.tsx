// @vitest-environment jsdom
import { createElement } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver, type InfiniteData } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { usePagedLiveQuery, reachesFeedEnd } from './usePagedLiveQuery';
import { createLiveRefresh } from './liveRefresh';
import { ApiError } from './api';
import type { LiveQueryRefresh } from './liveHistory';
vi.mock('./offline', () => ({ removeCachedMessages: vi.fn() }));
type Row = { id: string; time: number };
type Page = {
  items: Row[];
  hasMore: boolean;
  nextCursor: string | null;
  rangeEnd?: { time: number; ids: string[] };
};
const key = ['notifications', 'feed', 'recent'];
const records = (count: number) =>
  Array.from({ length: count }, (_, n) => ({ id: String(count - n).padStart(5, '0'), time: count - n }));
function page(rows: Row[], cursor: string | null): Page {
  const index = cursor ? rows.findIndex((row) => row.id === cursor) : -1;
  if (cursor && index < 0) throw new ApiError(400, 'Invalid notification cursor');
  const items = rows.slice(index + 1, index + 31),
    last = items.at(-1);
  const hasMore = index + 31 < rows.length;
  return {
    items,
    hasMore,
    nextCursor: hasMore ? last!.id : null,
    ...(last ? { rangeEnd: { time: last.time, ids: [last.id] } } : {}),
  };
}
function seed(client: QueryClient, rows: Row[], count: number) {
  const pages: Page[] = [];
  const pageParams: (string | null)[] = [];
  let cursor: string | null = null;
  for (let n = 0; n < count; n++) {
    const next = page(rows, cursor);
    pages.push(next);
    pageParams.push(cursor);
    cursor = next.nextCursor;
  }
  client.setQueryData<InfiniteData<Page, string | null>>(key, { pages, pageParams });
}
function mount(client: QueryClient, load: (cursor: string | null, signal: AbortSignal) => Promise<Page>) {
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  return renderHook(({ user, enabled }) => usePagedLiveQuery(key, user, enabled, load), {
    wrapper,
    initialProps: { user: 'one', enabled: true },
  });
}
function refresh(client: QueryClient) {
  return client.getQueryCache().find({ queryKey: key })!.meta!.liveRefresh as LiveQueryRefresh;
}
const clientFor = () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('refresh uses one page per step and retains the entire old range when new rows shift its boundaries', async () => {
  const client = clientFor();
  let rows = records(120);
  seed(client, rows, 2);
  const original = client.getQueryData(key);
  const load = vi.fn(async (cursor: string | null) => page(rows, cursor));
  const hook = mount(client, load);
  rows = records(125);
  let more = false;
  await act(async () => {
    more = await refresh(client)(new AbortController().signal);
  });
  expect(more).toBe(true);
  expect(load).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(key)).toBe(original);
  await act(async () => {
    more = await refresh(client)(new AbortController().signal);
  });
  expect(more).toBe(true);
  await act(async () => {
    more = await refresh(client)(new AbortController().signal);
  });
  expect(more).toBe(false);
  const result = hook.result.current.data!.pages.flatMap((page) => page.items).map((row) => row.id);
  expect(result).toHaveLength(90);
  expect(result).toContain('00061');
  expect(result[0]).toBe('00125');
  hook.unmount();
  client.clear();
});

test('compound positions use every ID when timestamps are equal', () => {
  expect(reachesFeedEnd({ time: 1, ids: ['message', 'b'] }, { time: 1, ids: ['message', 'a'] })).toBe(false);
  expect(reachesFeedEnd({ time: 1, ids: ['message', 'a'] }, { time: 1, ids: ['message', 'b'] })).toBe(true);
  expect(reachesFeedEnd({ time: 0, ids: ['z'] }, { time: 1, ids: ['a'] })).toBe(true);
});

test('an event during an unfinished refresh schedules another pass over its first page', async () => {
  const client = clientFor();
  let rows = records(120);
  seed(client, rows, 2);
  const hook = mount(client, async (cursor) => page(rows, cursor));
  await act(async () => {
    expect(await refresh(client)(new AbortController().signal)).toBe(true);
  });
  rows = records(121);
  (client.getQueryCache().find({ queryKey: key })!.meta!.liveInvalidated as () => void)();
  await act(async () => {
    expect(await refresh(client)(new AbortController().signal)).toBe(true);
  });
  expect(hook.result.current.data!.pages[0].items[0].id).toBe('00120');
  let more = true;
  for (let n = 0; n < 4 && more; n++)
    await act(async () => {
      more = await refresh(client)(new AbortController().signal);
    });
  expect(hook.result.current.data!.pages[0].items[0].id).toBe('00121');
  expect(more).toBe(false);
  hook.unmount();
  client.clear();
});

test('deleting a cursor between steps restarts once without clearing the old results', async () => {
  const client = clientFor();
  let rows = records(120);
  seed(client, rows, 2);
  const original = client.getQueryData(key);
  const hook = mount(client, async (cursor) => page(rows, cursor));
  await act(async () => {
    await refresh(client)(new AbortController().signal);
  });
  rows = rows.filter((row) => row.id !== '00091');
  await act(async () => {
    expect(await refresh(client)(new AbortController().signal)).toBe(true);
  });
  expect(client.getQueryData(key)).toBe(original);
  expect(hook.result.current.refreshError).toBeNull();
  let more = true;
  for (let n = 0; n < 4 && more; n++)
    await act(async () => {
      more = await refresh(client)(new AbortController().signal);
    });
  expect(
    hook.result.current.data!.pages.flatMap((page) => page.items).some((row) => row.id === '00091'),
  ).toBe(false);
  hook.unmount();
  client.clear();
});

test('paging during a held refresh cannot lose the newly loaded page', async () => {
  const client = clientFor();
  const rows = records(120);
  seed(client, rows, 2);
  let finish!: (page: Page) => void;
  const load = vi.fn(async (cursor: string | null) => page(rows, cursor));
  load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const hook = mount(client, load);
  let held!: Promise<boolean>;
  await act(async () => {
    held = refresh(client)(new AbortController().signal);
    await Promise.resolve();
  });
  await act(async () => {
    await hook.result.current.fetchNextPage();
  });
  await waitFor(() => expect(hook.result.current.data!.pages).toHaveLength(3));
  await act(async () => {
    finish(page(rows, null));
    expect(await held).toBe(true);
  });
  await waitFor(() => expect(hook.result.current.data!.pages).toHaveLength(3));
  hook.unmount();
  client.clear();
});

test('a held feed response cannot restore another account after clearing queries', async () => {
  const client = clientFor();
  seed(client, records(120), 2);
  let finish!: (page: Page) => void;
  const hook = mount(
    client,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  let held!: Promise<boolean>;
  await act(async () => {
    held = refresh(client)(new AbortController().signal);
    await Promise.resolve();
  });
  hook.rerender({ user: 'two', enabled: false });
  client.removeQueries({ queryKey: key });
  await act(async () => {
    finish(page(records(130), null));
    await held;
  });
  expect(client.getQueryData(key)).toBeUndefined();
  hook.unmount();
  client.clear();
});

test('300 feed pages share the request budget with live messages and finish without a full-history refetch', async () => {
  vi.useFakeTimers();
  const client = clientFor();
  let rows = records(9000);
  seed(client, rows, 300);
  const load = vi.fn(async (cursor: string | null) => page(rows, cursor));
  const hook = mount(client, load);
  rows = records(9010);
  const liveMessage = vi.fn(async () => false);
  const observer = new QueryObserver(client, {
    queryKey: ['messages', 'channel', 'busy'],
    queryFn: async () => [],
    meta: { liveRefresh: liveMessage, liveReceiptCost: 0 },
  });
  const unsubscribe = observer.subscribe(() => {});
  await act(async () => vi.advanceTimersByTimeAsync(0));
  const scheduler = createLiveRefresh(client);
  scheduler.enqueue(key);
  for (let n = 0; n < 60; n++) {
    scheduler.enqueue(['messages']);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
  }
  expect(load.mock.calls.length + liveMessage.mock.calls.length).toBeLessThanOrEqual(152);
  expect(liveMessage.mock.calls.length).toBeGreaterThan(40);
  expect(load.mock.calls.length).toBeGreaterThan(40);
  await act(async () => vi.advanceTimersByTimeAsync(200000));
  expect(hook.result.current.data!.pages.flatMap((page) => page.items)).toHaveLength(9010);
  expect(load).toHaveBeenCalledTimes(301);
  expect(hook.result.current.isRefetching).toBe(false);
  scheduler.dispose();
  unsubscribe();
  hook.unmount();
  client.clear();
});
