import { afterEach, describe, expect, it, vi } from 'vitest';

const stored = vi.hoisted(() => new Map<string, unknown>());
// 0.68.5: queued words are sealed with the device's key; real WebCrypto finishes outside fake time, so these timing
// tests use a stand-in (localSeal.test.tsx tests the real one).
vi.mock('./localSeal', () => ({
  sealLocal: async (value: unknown) => ({ sealedLocal: 1, iv: '', data: JSON.stringify(value) }),
  openLocal: async (sealed: { data: string }) => JSON.parse(sealed.data),
  isSealedLocal: (value: { sealedLocal?: number } | null) => value?.sealedLocal === 1,
  LOST: Symbol('lost'),
}));
vi.mock('idb', () => ({
  openDB: async () => ({
    put: async (store: string, value: { clientNonce: string }) => {
      if (store === 'queue') stored.set(value.clientNonce, value);
    },
    getAll: async (store: string) => (store === 'queue' ? [...stored.values()] : []),
    delete: async (store: string, nonce: string) => {
      if (store === 'queue') stored.delete(nonce);
    },
  }),
}));

import {
  beginLocalSignOut,
  clearLocalSignOut,
  flushQueue,
  wakeQueue,
  queueMessage,
  OFFLINE_NOT_SENT,
  setSendWhenBackOnline,
  type PendingMessage,
} from './offline';

function pending(clientNonce: string, body: string, createdLocal: number): PendingMessage {
  return {
    clientNonce,
    userId: 'user-a',
    scopeType: 'conversation',
    scopeId: 'conversation-a',
    body,
    attachmentIds: [],
    createdLocal,
    state: 'queued',
  };
}

function response(status: number, value: object) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function fakeStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => values.set(name, value),
    removeItem: (name: string) => values.delete(name),
  };
}

afterEach(() => {
  vi.stubGlobal('localStorage', fakeStorage());
  beginLocalSignOut();
  clearLocalSignOut();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  stored.clear();
});

describe('offline queue recovery', () => {
  it('0.59 #28: with "send when back online" off, a message written offline is marked not sent at once', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', fakeStorage());
    setSendWhenBackOnline('user-a', false);
    await queueMessage(pending('first', 'Written offline', 1));
    await queueMessage(pending('second', 'Also offline', 2));
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetch);
    await flushQueue('user-a');
    expect(stored.get('first')).toMatchObject({ state: 'failed', error: OFFLINE_NOT_SENT });
    expect(stored.get('second')).toMatchObject({ state: 'failed', error: OFFLINE_NOT_SENT });
    // Nothing is tried again by itself.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    // On (the default), it waits in the queue instead.
    setSendWhenBackOnline('user-a', true);
    await queueMessage(pending('third', 'Waits', 3));
    await flushQueue('user-a');
    expect(stored.get('third')).toMatchObject({ state: 'queued' });
  });

  it('wakes a delayed retry on reconnect and identifies its owning account', async () => {
    vi.useFakeTimers();
    await queueMessage(pending('first', 'Queued by this account', 1));
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(response(503, { error: 'Offline' }))
      .mockResolvedValue(response(200, { id: 'sent' }));
    vi.stubGlobal('fetch', fetch);
    await flushQueue('user-a');
    await wakeQueue('user-a');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1][1].headers['X-Nexus-Account']).toBe('user-a');
    expect(stored.size).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('fails one invalid message but sends the next valid message in the same flush', async () => {
    await queueMessage(pending('first', 'Invalid reply', 1));
    await queueMessage(pending('second', 'Deliver me', 2));
    const fetch = vi.fn(async (_path: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body)) as { clientNonce: string };
      return body.clientNonce === 'first'
        ? response(400, { error: 'Referenced message is unavailable' })
        : response(200, { id: 'sent-second' });
    });
    vi.stubGlobal('fetch', fetch);
    const changed = vi.fn();

    await flushQueue('user-a', changed);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(stored.get('first')).toMatchObject({
      state: 'failed',
      error: 'Referenced message is unavailable',
    });
    expect(stored.has('second')).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    await flushQueue('user-a');
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, 'Sign in required'],
    [403, 'Invalid origin'],
  ])('does not automatically retry a shared %i authentication or origin failure', async (status, error) => {
    vi.useFakeTimers();
    await queueMessage(pending('first', 'Try after recovery', 1));
    await queueMessage(pending('second', 'Wait for the first', 2));
    const fetch = vi.fn(async () => response(status, { error }));
    vi.stubGlobal('fetch', fetch);

    await flushQueue('user-a');

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(stored.get('first')).toMatchObject({ state: 'queued' });
    expect(stored.get('second')).toMatchObject({ state: 'queued' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    [429, 'Rate limit exceeded'],
    [503, 'Service unavailable'],
  ])('retries a transient %i once after the delay and drains later messages', async (status, error) => {
    vi.useFakeTimers();
    await queueMessage(pending('first', 'Try after recovery', 1));
    await queueMessage(pending('second', 'Deliver after first', 2));
    let calls = 0;
    const fetch = vi.fn(async () =>
      ++calls === 1 ? response(status, { error }) : response(200, { id: 'sent' }),
    );
    vi.stubGlobal('fetch', fetch);

    await flushQueue('user-a');
    expect(fetch).toHaveBeenCalledTimes(1);
    await flushQueue('user-a');
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(stored.size).toBe(0);
  });

  it('backs off repeated failures and cancels a scheduled retry on sign-out', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('localStorage', fakeStorage());
    await queueMessage(pending('first', 'Keep queued', 1));
    const fetch = vi.fn(async () => response(503, { error: 'Service unavailable' }));
    vi.stubGlobal('fetch', fetch);

    await flushQueue('user-a');
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9999);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3);

    beginLocalSignOut();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(stored.get('first')).toMatchObject({ state: 'queued' });
    clearLocalSignOut();
  });
});
