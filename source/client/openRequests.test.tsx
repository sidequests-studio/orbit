// @vitest-environment jsdom
// 0.81.1 (security): ?open=conversation:<id>&answer=1 answered a ringing call — microphone and camera on — for anyone
// who opened such a link. Only the Android app's bridge (Answer on its ringing notification) answers a call now; the
// app sends it once the page says it's listening. An address only shows the call ringing.
import { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

const posted: Record<string, unknown>[] = [];
const app = {
  postMessage: (message: string) => posted.push(JSON.parse(message) as Record<string, unknown>),
  onmessage: null as ((event: MessageEvent<string | ArrayBuffer>) => void) | null,
};
(window as unknown as { OrbitAndroid: typeof app }).OrbitAndroid = app;
const fromApp = (message: object) =>
  act(() => app.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>));

const { listenForOpenRequests } = await import('./workspace/openRequests');

let stop = () => {};
afterEach(() => {
  stop();
  history.replaceState(null, '', '/');
});

test('an address with answer=1 opens the chat and only shows its call ringing', () => {
  history.replaceState(null, '', '/?open=conversation:c1&answer=1&keep=1#top');
  const open = vi.fn();
  stop = listenForOpenRequests(open);
  expect(open.mock.calls).toEqual([['conversation:c1', 'ring']]);
  expect(`${location.search}${location.hash}`).toBe('?keep=1#top');
});

test("the app's Answer joins the call, sent once the page says it's listening", async () => {
  const open = vi.fn();
  stop = listenForOpenRequests(open);
  expect(posted.at(-1)).toEqual({ type: 'ready' });
  await fromApp({ type: 'open', scope: 'conversation:c1', answer: true });
  await fromApp({ type: 'open', scope: 'channel:c2' });
  expect(open.mock.calls).toEqual([
    ['conversation:c1', 'join'],
    ['channel:c2', undefined],
  ]);
});
