import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { removeCachedMessages } from './offline';
import { eitherSignal } from './eitherSignal';
import type { LiveMessageWindow, Message } from '../shared/types';
export type HistoryCursor = { kind: 'latest' } | { kind: 'around' | 'before' | 'after'; id: string };
export type HistoryWindow = {
  messages: Message[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
  offline?: boolean;
  revision?: number;
  observedRevision?: number;
  root?: Message;
  cacheRows?: Message[];
  cacheForce?: boolean;
};
export type HistoryData = InfiniteData<HistoryWindow, HistoryCursor>;
export type LiveQueryRefresh = (signal: AbortSignal) => Promise<boolean>;
export const LiveRefreshContext = createContext<(key: QueryKey) => void>(() => {});
const compare = (a: Message, b: Message) =>
  a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Keep loaded pages and their pagination anchors while applying a bounded delta. */
export function mergeLiveHistory(
  data: HistoryData,
  update: LiveMessageWindow,
  advanceRevision: number,
  followTail = true,
  resetRevision = false,
  snapshot?: HistoryData,
): HistoryData {
  const changed = new Map(update.changed.map((message) => [message.id, message]));
  const missing = new Set(update.missingIds);
  const seen = new Set<string>();
  const pages = data.pages.map((page) => {
    const fresh =
      (update.reset && (!snapshot || snapshot.pages.includes(page))) ||
      update.observedRevision >= (page.observedRevision ?? page.revision ?? 0);
    const cacheRows: Message[] = [];
    const messages = page.messages
      .filter((message) => !fresh || !missing.has(message.id))
      .map((message) => {
        seen.add(message.id);
        const replacement = fresh ? changed.get(message.id) : undefined;
        if (replacement) cacheRows.push(replacement);
        return replacement ?? message;
      });
    return {
      ...page,
      messages,
      root: fresh ? (update.root ?? page.root) : page.root,
      cacheRows,
      offline: false,
      cacheForce: update.reset || resetRevision,
      revision: resetRevision && fresh ? advanceRevision : Math.max(page.revision ?? 0, advanceRevision),
      observedRevision:
        update.reset && fresh
          ? update.observedRevision
          : Math.max(page.observedRevision ?? page.revision ?? 0, update.observedRevision),
    };
  });
  const first = data.pages.flatMap((page) => page.messages)[0];
  const last = data.pages.at(-1)?.messages.at(-1);
  const candidates = [
    ...update.newer,
    ...update.changed
      .filter((message) => (update.root ? message.threadRootId === update.root.id : !message.threadRootId))
      .filter((message) => first && last && compare(message, first) >= 0 && compare(message, last) <= 0),
  ];
  const newcomers = [
    ...new Map(
      candidates
        .filter((message) => !seen.has(message.id) && !missing.has(message.id))
        .map((message) => [message.id, message]),
    ).values(),
  ].sort(compare);
  if (newcomers.length) {
    // New server timestamps normally follow the tail. Insert clock-adjusted
    // records into an existing page when they belong inside its covered range.
    const append: Message[] = [];
    for (const message of newcomers) {
      const index = pages.findIndex(
        (page) => page.messages.length && compare(message, page.messages.at(-1)!) <= 0,
      );
      if (index >= 0) {
        const page = pages[index];
        pages[index] = {
          ...page,
          messages: [...page.messages, message].sort(compare),
          cacheRows: [...page.cacheRows, message],
        };
      } else append.push(message);
    }
    if (append.length) {
      const tail = data.pages.at(-1)?.messages.at(-1);
      const lastPage = pages.at(-1);
      if (lastPage && lastPage.messages.length + append.length <= 50) {
        pages[pages.length - 1] = {
          ...lastPage,
          messages: [...lastPage.messages, ...append],
          cacheRows: [...lastPage.cacheRows, ...append],
          hasMoreAfter: update.hasMoreNewer,
        };
        return { pages, pageParams: data.pageParams };
      }
      pages.push({
        messages: append,
        hasMoreBefore: update.hasMoreBeforeNewer,
        hasMoreAfter: update.hasMoreNewer,
        revision: advanceRevision,
        observedRevision: update.observedRevision,
        root: update.root,
        cacheRows: append,
        offline: false,
        cacheForce: update.reset || resetRevision,
      });
      return {
        pages,
        pageParams: [...data.pageParams, tail ? { kind: 'after', id: tail.id } : { kind: 'latest' }],
      };
    }
  }
  if (followTail && pages.length)
    pages[pages.length - 1] = { ...pages.at(-1)!, hasMoreAfter: update.hasMoreNewer };
  return { pages, pageParams: data.pageParams };
}

function waitForIdle(client: QueryClient, key: QueryKey, signal: AbortSignal) {
  if (!client.isFetching({ queryKey: key, exact: true })) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      unsubscribe();
      signal.removeEventListener('abort', abort);
      resolve();
    };
    const abort = () => {
      unsubscribe();
      signal.removeEventListener('abort', abort);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (!client.isFetching({ queryKey: key, exact: true })) done();
    });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else if (!client.isFetching({ queryKey: key, exact: true })) done();
  });
}

export function useLiveMessageHistory(
  key: QueryKey,
  path: string,
  userId: string,
  followTail: boolean,
  receiptCost = 4,
) {
  const client = useQueryClient();
  const request = useContext(LiveRefreshContext);
  const signature = JSON.stringify([key, path, userId]);
  const stableKey = useMemo(() => JSON.parse(signature)[0] as QueryKey, [signature]);
  const lifetime = useRef(new AbortController());
  const current = useRef(signature);
  current.current = signature;
  const resync = useRef<{ ids: string[]; revision: number } | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const refresh = useCallback(
    async (outerSignal: AbortSignal) => {
      const signal = eitherSignal(outerSignal, lifetime.current.signal);
      try {
        await waitForIdle(client, stableKey, signal);
        if (signal.aborted || current.current !== signature) return false;
        const before = client.getQueryData<HistoryData>(stableKey);
        if (!before) return false;
        const revisions = before.pages.map((page) => page.revision);
        const since = revisions.some((value) => value === undefined)
          ? undefined
          : Math.min(...(revisions as number[]));
        const knownIds =
          resync.current?.ids.slice(0, 100) ??
          (since === undefined
            ? before.pages
                .flatMap((page) => page.messages.map((message) => message.id))
                .reverse()
                .slice(0, 100)
            : []);
        const tail = before.pages.at(-1)?.messages.at(-1)?.id;
        const response = await api<LiveMessageWindow>(path, {
          method: 'POST',
          signal,
          headers: { 'X-Nexus-Account': userId },
          body: JSON.stringify({ since, after: followTail ? tail : undefined, knownIds, newer: followTail }),
        });
        await waitForIdle(client, stableKey, signal);
        if (signal.aborted || current.current !== signature) return false;
        if (response.reset && !resync.current) {
          const data = client.getQueryData<HistoryData>(stableKey)!;
          resync.current = {
            ids: [
              ...new Set(data.pages.flatMap((page) => page.messages.map((message) => message.id)).reverse()),
            ],
            revision: response.observedRevision,
          };
        }
        if (resync.current) resync.current.ids = resync.current.ids.filter((id) => !knownIds.includes(id));
        const remaining = !!resync.current?.ids.length;
        const advance = remaining ? (since ?? 0) : (resync.current?.revision ?? response.revision);
        client.setQueryData<HistoryData>(stableKey, (data) =>
          data ? mergeLiveHistory(data, response, advance, followTail, !!resync.current, before) : data,
        );
        if (response.missingIds.length) {
          const parts = stableKey;
          await removeCachedMessages(
            userId,
            parts[0] === 'threads' ? 'thread' : String(parts[1]),
            String(parts[0] === 'threads' ? parts[1] : parts[2]),
            response.missingIds,
          );
        }
        if (!remaining) resync.current = null;
        setError(null);
        return remaining || response.hasMoreChanges || response.hasMoreNewer;
      } catch (cause) {
        if (signal.aborted || current.current !== signature) return false;
        setError(cause instanceof Error ? cause : new Error('Could not refresh messages'));
        if (cause instanceof ApiError && cause.status === 401)
          void client.invalidateQueries({ queryKey: ['bootstrap'] });
        return false;
      }
    },
    [client, stableKey, path, userId, followTail, signature],
  );
  useEffect(() => {
    lifetime.current = new AbortController();
    resync.current = null;
    setError(null);
    request(stableKey);
    const retry = () => request(stableKey);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      lifetime.current.abort();
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [request, stableKey, signature]);
  return {
    meta: { liveRefresh: refresh, liveReceiptCost: receiptCost },
    error,
    retry: () => request(stableKey),
  };
}
