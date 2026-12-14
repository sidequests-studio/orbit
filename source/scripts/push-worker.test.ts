// 0.72 (phone notifications): Orbit's helper (public/sw.js) shows a push — unless Orbit is open in front on that device,
// which shows its own — and a tap opens its chat: in the open Orbit, or a new one with ?open=.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { webcrypto } from 'node:crypto';
import { expect, test } from 'vitest';

const origin = 'https://orbit.test';
type Shown = { title: string; options: Record<string, unknown> };
type Window = { url: string; visibilityState: string; posted: unknown[]; focused: number };

function worker(windows: Window[]) {
  const handlers = new Map<string, (event: unknown) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  runInNewContext(readFileSync(join(process.cwd(), 'public/sw.js'), 'utf8'), {
    self: {
      location: { origin },
      addEventListener: (name: string, handler: (event: unknown) => void) => handlers.set(name, handler),
      registration: {
        showNotification: async (title: string, options: Record<string, unknown>) => {
          shown.push({ title, options });
        },
      },
      clients: {
        matchAll: async () =>
          windows.map((client) => ({
            ...client,
            postMessage: (message: unknown) => client.posted.push(message),
            focus: async () => {
              client.focused++;
            },
          })),
        openWindow: async (url: string) => {
          opened.push(url);
        },
      },
    },
    caches: {},
    crypto: webcrypto,
    URL,
    Request,
    Response,
    Map,
    Promise,
    setTimeout,
    clearTimeout,
  });
  const dispatch = async (name: string, event: object) => {
    let pending: Promise<unknown> = Promise.resolve();
    handlers.get(name)!({ ...event, waitUntil: (promise: Promise<unknown>) => (pending = promise) });
    await pending;
  };
  return {
    shown,
    opened,
    push: (data: unknown) =>
      dispatch('push', {
        data: {
          json: () => {
            if (typeof data === 'string') return JSON.parse(data);
            return data;
          },
        },
      }),
    click: (scope: unknown) =>
      dispatch('notificationclick', { notification: { data: { scope }, close: () => {} } }),
  };
}
const tab = (visibilityState: string): Window => ({
  url: `${origin}/`,
  visibilityState,
  posted: [],
  focused: 0,
});
const message = {
  title: 'Anna',
  body: 'Sent you a message',
  tag: 'orbit-chat-conversation-c1',
  scope: 'conversation:c1',
  renotify: true,
};

test('a push shows — with its chat, tag and icon — unless Orbit is open in front', async () => {
  const closed = worker([]);
  await closed.push(message);
  expect(closed.shown).toEqual([
    {
      title: 'Anna',
      options: {
        body: 'Sent you a message',
        icon: '/icons/orbit-192.png',
        tag: 'orbit-chat-conversation-c1',
        renotify: true,
        requireInteraction: false,
        data: { scope: 'conversation:c1' },
      },
    },
  ]);
  const background = worker([tab('hidden')]);
  await background.push(message);
  expect(background.shown).toHaveLength(1);
  const inFront = worker([tab('visible')]);
  await inFront.push(message);
  expect(inFront.shown).toEqual([]);
});

test("a push that can't be read still shows something (a browser counts one it doesn't show against the site)", async () => {
  const kit = worker([]);
  await kit.push('not json {');
  await kit.push({ title: 42, scope: 'javascript:alert(1)' });
  expect(kit.shown.map((entry) => [entry.title, entry.options.body, entry.options.data])).toEqual([
    ['Orbit', 'Something new in Orbit', { scope: null }],
    ['Orbit', 'Something new in Orbit', { scope: null }],
  ]);
});

test('a tap opens its chat: in the open Orbit, or a new one', async () => {
  const open = tab('hidden');
  const running = worker([open]);
  await running.click('conversation:c1');
  expect(open.posted).toEqual([{ type: 'orbit-open', scope: 'conversation:c1' }]);
  expect(open.focused).toBe(1);
  const closed = worker([]);
  await closed.click('channel:abc');
  await closed.click('https://evil.example/');
  expect(closed.opened).toEqual(['/?open=channel%3Aabc', '/']);
});
