import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import type { FeedPosition } from '../shared/types';
import { ApiError } from './api';
import { LiveRefreshContext } from './liveHistory';
import { eitherSignal } from './eitherSignal';
export type LiveFeedPage = {
  items: unknown[];
  hasMore: boolean;
  nextCursor: string | null;
  rangeEnd?: FeedPosition;
};
export function reachesFeedEnd(end: FeedPosition, target: FeedPosition) {
  if (end.time !== target.time) return end.time < target.time;
  for (let index = 0; index < Math.max(end.ids.length, target.ids.length); index++) {
    const left = end.ids[index] ?? '',
      right = target.ids[index] ?? '';
    if (left !== right) return left < right;
  }
  return true;
}

/** Refresh one page per scheduler step, then commit the complete loaded range. */
export function usePagedLiveQuery<Page extends LiveFeedPage>(
  key: QueryKey,
  userId: string,
  enabled: boolean,
  loadPage: (cursor: string | null, signal: AbortSignal) => Promise<Page>,
) {
  type Data = InfiniteData<Page, string | null>;
  const client = useQueryClient();
  const request = useContext(LiveRefreshContext);
  const signature = JSON.stringify([key, userId]);
  const stableKey = useMemo(() => JSON.parse(signature)[0] as QueryKey, [signature]);
  const current = useRef({ signature, enabled, loadPage });
  current.current = { signature, enabled, loadPage };
  const lifetime = useRef(new AbortController());
  const job = useRef<{
    snapshot: Data;
    pages: Page[];
    params: (string | null)[];
    cursor: string | null;
    target?: FeedPosition;
    dirty: boolean;
  } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const cursorRestarts = useRef(0);
  const anchor = useRef<{ id: string; top: number } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const valid = useCallback(
    () =>
      current.current.signature === signature && current.current.enabled && !lifetime.current.signal.aborted,
    [signature],
  );
  const step = useCallback(
    async (outerSignal: AbortSignal) => {
      const signal = eitherSignal(outerSignal, lifetime.current.signal);
      try {
        if (!valid() || signal.aborted) return false;
        if (client.isFetching({ queryKey: stableKey, exact: true })) return true;
        const snapshot = client.getQueryData<Data>(stableKey);
        if (!snapshot) {
          setRefreshing(false);
          job.current = null;
          return false;
        }
        if (job.current?.snapshot !== snapshot) job.current = null;
        if (!job.current) {
          job.current = {
            snapshot,
            pages: [],
            params: [],
            cursor: snapshot.pageParams[0] ?? null,
            target: [...snapshot.pages].reverse().find((page) => page.rangeEnd)?.rangeEnd,
            dirty: false,
          };
          setRefreshing(true);
        }
        const active = job.current;
        const page = await current.current.loadPage(active.cursor, signal);
        if (!valid() || signal.aborted) return false;
        if (
          client.getQueryData<Data>(stableKey) !== active.snapshot ||
          client.isFetching({ queryKey: stableKey, exact: true })
        ) {
          job.current = null;
          return true;
        }
        active.pages.push(page);
        active.params.push(active.cursor);
        const covered =
          active.target && page.rangeEnd
            ? reachesFeedEnd(page.rangeEnd, active.target)
            : active.pages.length >= active.snapshot.pages.length;
        if (page.hasMore && page.nextCursor && !covered) {
          if (page.nextCursor === active.cursor || active.params.includes(page.nextCursor))
            throw new Error('The list could not be updated. Try refreshing it again.');
          active.cursor = page.nextCursor;
          return true;
        }
        const element = rootRef.current;
        if (element) {
          const bounds = element.getBoundingClientRect();
          const row = [...element.querySelectorAll<HTMLElement>('[data-feed-item]')].find((row) => {
            const box = row.getBoundingClientRect();
            return box.bottom > bounds.top + 8 && box.top < bounds.bottom;
          });
          // 0.80: where the row is in the list, not on the screen — something above the list (a line that says
          // it's updating) can move the whole list meanwhile; only what moves inside it is put back.
          anchor.current = row
            ? { id: row.dataset.feedItem!, top: row.getBoundingClientRect().top - bounds.top }
            : null;
        }
        client.setQueryData<Data>(stableKey, { pages: active.pages, pageParams: active.params });
        job.current = null;
        setRefreshing(active.dirty);
        setError(null);
        cursorRestarts.current = 0;
        return active.dirty;
      } catch (cause) {
        if (!valid() || signal.aborted) return false;
        job.current = null;
        if (
          cause instanceof ApiError &&
          cause.status === 400 &&
          /Invalid .* cursor/.test(cause.message) &&
          cursorRestarts.current++ < 1
        )
          return true;
        setRefreshing(false);
        setError(cause instanceof Error ? cause : new Error('Could not update this list'));
        if (cause instanceof ApiError && cause.status === 401)
          void client.invalidateQueries({ queryKey: ['bootstrap'] });
        return false;
      }
    },
    [client, stableKey, valid],
  );
  const invalidated = useCallback(() => {
    if (job.current) job.current.dirty = true;
  }, []);
  const query = useInfiniteQuery({
    queryKey: stableKey,
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => loadPage(pageParam, signal),
    getNextPageParam: (last) => (last.hasMore ? (last.nextCursor ?? undefined) : undefined),
    meta: { liveRefresh: step, liveReceiptCost: 0, liveInvalidated: invalidated },
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: (failures, cause) =>
      !(cause instanceof ApiError && cause.status >= 400 && cause.status < 500) && failures < 2,
  });
  useLayoutEffect(() => {
    const saved = anchor.current,
      element = rootRef.current;
    anchor.current = null;
    if (!saved || !element) return;
    const row = [...element.querySelectorAll<HTMLElement>('[data-feed-item]')].find(
      (row) => row.dataset.feedItem === saved.id,
    );
    if (row)
      element.scrollTop += row.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.top;
  }, [query.data]);
  useEffect(() => {
    lifetime.current = new AbortController();
    job.current = null;
    cursorRestarts.current = 0;
    setError(null);
    setRefreshing(enabled && !!client.getQueryData(stableKey));
    if (!enabled) return () => lifetime.current.abort();
    request(stableKey);
    const retry = () => {
      setRefreshing(!!client.getQueryData(stableKey));
      request(stableKey);
    };
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      lifetime.current.abort();
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [client, enabled, signature, request, stableKey]);
  const refetch = () => {
    if (!query.data) return query.refetch();
    job.current = null;
    cursorRestarts.current = 0;
    request(stableKey);
    return Promise.resolve(query);
  };
  return {
    ...query,
    refreshError: error,
    error: query.error ?? error,
    isError: query.isError || !!error,
    isFetching: query.isFetching || refreshing,
    isRefetching: query.isRefetching || refreshing,
    refetch,
    rootRef,
  };
}
