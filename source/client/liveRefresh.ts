import type { LiveQueryRefresh } from './liveHistory';
import type { QueryClient, QueryKey, Query } from '@tanstack/react-query';

/** A shared request budget schedules bounded refresh steps and finite queries fairly. */
export function createLiveRefresh(client: QueryClient, interval = 250) {
  let pending = new Map<string, QueryKey>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false,
    disposed = false;
  const lifetime = new AbortController();
  let credits = 32,
    creditedAt = Date.now();
  const refill = () => {
    const now = Date.now();
    credits = Math.min(32, credits + Math.max(0, now - creditedAt) / 500);
    creditedAt = now;
  };
  const queryCost = (query: Query) => {
    const pages = (query.state.data as { pages?: unknown[] } | undefined)?.pages;
    const custom = typeof query.meta?.liveRefresh === 'function';
    const reads = custom ? 1 : Array.isArray(pages) ? Math.max(1, pages.length) : 1;
    const receipts = ['messages', 'threads'].includes(String(query.queryKey[0]))
      ? custom
        ? Number(query.meta?.liveReceiptCost ?? 4)
        : 2
      : 0;
    return reads + receipts;
  };
  const nextCost = () => {
    for (const key of pending.values()) {
      const first = client.getQueryCache().findAll({ queryKey: key, type: 'active' })[0];
      if (first) return queryCost(first);
    }
    return 0;
  };
  const arm = () => {
    if (disposed || running || timer || !pending.size) return;
    refill();
    timer = setTimeout(() => void flush(), Math.max(interval, (nextCost() - credits) * 500));
  };
  const flush = async () => {
    timer = undefined;
    if (disposed) return;
    refill();
    running = true;
    const batch = [...pending.values()];
    pending.clear();
    const queries = [
      ...new Set(batch.flatMap((queryKey) => client.getQueryCache().findAll({ queryKey, type: 'active' }))),
    ];
    await Promise.allSettled(
      batch.map((queryKey) => client.invalidateQueries({ queryKey, refetchType: 'none' })),
    );
    const selected: Query[] = [];
    let defer = false;
    for (const query of queries) {
      const cost = queryCost(query);
      if (defer || cost > credits) {
        defer = true;
        pending.set(JSON.stringify(query.queryKey), query.queryKey);
      } else {
        credits -= cost;
        selected.push(query);
      }
    }
    await Promise.allSettled(
      selected.map(async (query) => {
        if (disposed || !query.isActive()) return;
        if (typeof query.meta?.liveRefresh === 'function') {
          const more = await (query.meta.liveRefresh as LiveQueryRefresh)(lifetime.signal);
          if (more && !disposed) pending.set(JSON.stringify(query.queryKey), query.queryKey);
        } else
          await client.refetchQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
      }),
    );
    running = false;
    arm();
  };
  return {
    enqueue(queryKey: QueryKey) {
      if (disposed) return;
      for (const query of client.getQueryCache().findAll({ queryKey, type: 'active' })) {
        if (typeof query.meta?.liveInvalidated === 'function') (query.meta.liveInvalidated as () => void)();
      }
      const broad = [queryKey[0]];
      if (!pending.has(JSON.stringify(broad))) pending.set(JSON.stringify(queryKey), queryKey);
      if (pending.size > 256)
        pending = new Map([...pending.values()].map((key) => [JSON.stringify([key[0]]), [key[0]]]));
      arm();
    },
    dispose() {
      disposed = true;
      lifetime.abort();
      if (timer) clearTimeout(timer);
      pending.clear();
    },
  };
}
