// @vitest-environment jsdom
import { createElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { mergeLiveHistory, useLiveMessageHistory, type HistoryData } from './liveHistory';
import { api } from './api';
import type { Message, LiveMessageWindow } from '../shared/types';
vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  api: vi.fn(),
}));
vi.mock('./offline', () => ({ removeCachedMessages: vi.fn(async () => {}) }));
const row = (id: string, createdAt = 1, body = id) =>
  ({ id, createdAt, body, threadRootId: null }) as Message;
const update = (parts: Partial<LiveMessageWindow> = {}): LiveMessageWindow => ({
  revision: 3,
  observedRevision: 3,
  reset: false,
  hasMoreChanges: false,
  changed: [],
  missingIds: [],
  newer: [],
  hasMoreNewer: false,
  hasMoreBeforeNewer: true,
  ...parts,
});
const history = (): HistoryData => ({
  pages: [
    { messages: [row('a'), row('b', 2)], hasMoreBefore: true, hasMoreAfter: false, revision: 1 },
    { messages: [row('c', 3)], hasMoreBefore: true, hasMoreAfter: false, revision: 1 },
  ],
  pageParams: [{ kind: 'before', id: 'c' }, { kind: 'latest' }],
});
afterEach(() => {
  vi.clearAllMocks();
});
test('deltas preserve loaded history and anchors while merging actions, new messages and clock-adjusted IDs', () => {
  const source = history();
  const next = mergeLiveHistory(
    source,
    update({
      changed: [row('a', 1, 'edited'), row('bb', 2.5), row('unloaded', 100)],
      newer: [row('d', 4), row('d', 4)],
    }),
    3,
  );
  expect(next.pages.flatMap((page) => page.messages).map((row) => row.id)).toEqual([
    'a',
    'b',
    'bb',
    'c',
    'd',
  ]);
  expect(next.pages[0].messages[0].body).toBe('edited');
  expect(next.pageParams).toEqual(source.pageParams);
  expect(next.pages.flatMap((page) => page.cacheRows ?? []).map((row) => row.id)).toEqual(['a', 'bb', 'd']);
  expect(source.pages[0].messages[0].body).toBe('a');
});
test('a focused history retains its newer-page control and excludes the thread root from replies', () => {
  const source = history();
  source.pages[1].hasMoreAfter = true;
  const focused = mergeLiveHistory(source, update(), 3, false);
  expect(focused.pages[1].hasMoreAfter).toBe(true);
  const thread = mergeLiveHistory(source, update({ root: row('root'), changed: [row('root', 2.5)] }), 3);
  expect(thread.pages.flatMap((page) => page.messages).some((row) => row.id === 'root')).toBe(false);
});
test('newly paged data is not overwritten by an older in-flight delta and backup resets accept lower revisions', () => {
  const source = history();
  source.pages[0].revision = 10;
  const next = mergeLiveHistory(source, update({ changed: [row('a', 1, 'old response')] }), 3);
  expect(next.pages[0].messages[0].body).toBe('a');
  const reset = mergeLiveHistory(
    source,
    update({ reset: true, changed: [row('a', 1, 'restored')], missingIds: ['b'] }),
    2,
    true,
    true,
  );
  expect(reset.pages[0].messages.map((row) => row.body)).toEqual(['restored']);
  expect(reset.pages[0]).toMatchObject({ revision: 2, cacheForce: true });
});
test('offline resynchronization chunks loaded IDs and then advances to the snapshot revision', async () => {
  const client = new QueryClient();
  const key = ['messages', 'channel', 'scope', 'latest'];
  const messages = Array.from({ length: 205 }, (_, n) => row(String(n), n));
  client.setQueryData(key, {
    pages: [{ messages, offline: true, hasMoreBefore: false, hasMoreAfter: false }],
    pageParams: [{ kind: 'latest' }],
  });
  vi.mocked(api).mockImplementation(async (_path, init) => {
    const body = JSON.parse(String(init?.body));
    return update({
      revision: 4,
      observedRevision: 4,
      reset: body.since === undefined,
      changed: body.knownIds.map((id: string) => row(id, Number(id), 'fresh ' + id)),
    }) as never;
  });
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const hook = renderHook(() => useLiveMessageHistory(key, '/messages/channel/scope/live', 'user', false), {
    wrapper,
  });
  const signal = new AbortController().signal;
  let more = false;
  for (let n = 0; n < 3; n++)
    await act(async () => {
      more = await hook.result.current.meta.liveRefresh(signal);
    });
  expect(more).toBe(false);
  expect(vi.mocked(api).mock.calls.map(([, init]) => JSON.parse(String(init?.body)).knownIds.length)).toEqual(
    [100, 100, 5],
  );
  expect(client.getQueryData<HistoryData>(key)!.pages[0].revision).toBe(4);
  expect(
    client.getQueryData<HistoryData>(key)!.pages[0].messages.every((row) => row.body.startsWith('fresh ')),
  ).toBe(true);
  hook.unmount();
  client.clear();
});
test('a held response cannot repopulate data after the viewing account changes', async () => {
  const client = new QueryClient();
  const key = ['messages', 'channel', 'scope', 'latest'];
  client.setQueryData(key, history());
  let finish!: (value: LiveMessageWindow) => void;
  vi.mocked(api).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }) as never,
  );
  const wrapper = ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client }, children);
  const hook = renderHook(({ user }) => useLiveMessageHistory(key, '/live', user, true), {
    wrapper,
    initialProps: { user: 'one' },
  });
  let promise!: Promise<boolean>;
  await act(async () => {
    promise = hook.result.current.meta.liveRefresh(new AbortController().signal);
    await Promise.resolve();
  });
  hook.rerender({ user: 'two' });
  client.removeQueries({ queryKey: key });
  await act(async () => {
    finish(update({ newer: [row('private')] }));
    await promise;
  });
  expect(client.getQueryData(key)).toBeUndefined();
  hook.unmount();
  client.clear();
});

test('a reset response does not overwrite a newer page loaded while that response was held', () => {
  const before = history();
  const newPage = {
    messages: [row('older', 0, 'fresh page')],
    hasMoreBefore: true,
    hasMoreAfter: false,
    revision: 4,
  };
  const current: HistoryData = {
    pages: [newPage, ...before.pages],
    pageParams: [{ kind: 'before', id: 'a' }, ...before.pageParams],
  };
  const merged = mergeLiveHistory(
    current,
    update({ reset: true, observedRevision: 2, changed: [row('older', 0, 'stale snapshot')] }),
    2,
    true,
    true,
    before,
  );
  expect(merged.pages[0].messages[0].body).toBe('fresh page');
  expect(merged.pages[0].revision).toBe(4);
});
