// @vitest-environment jsdom
// 0.82.1: the page asks Orbit's iPhone app for its accounts and the speaker (iosApp.ts).
import { afterEach, expect, test, vi } from 'vitest';
import { chooseIOSAudio, iosAccounts, iosAudio, iosBridge, refreshIOSAudio } from './iosApp';

afterEach(() => {
  delete window.webkit;
});

function fakeApp(answer: (message: { type: string }) => unknown) {
  const postMessage = vi.fn(async (message: unknown) => answer(message as { type: string }));
  window.webkit = { messageHandlers: { orbit: { postMessage } } };
  return postMessage;
}

test('without the app (a browser, or an older iPhone app) there is no bridge', () => {
  expect(iosBridge()).toBe(false);
});

test('accounts: the list comes from the app, and switching sends the slot (or add)', async () => {
  const list = {
    accounts: [{ url: 'https://orbit.test', slot: 0, name: 'Nova' }],
    active: { url: 'https://orbit.test', slot: 0 },
  };
  const post = fakeApp((message) => (message.type === 'accounts' ? list : null));
  expect(iosBridge()).toBe(true);
  expect(await iosAccounts.list()).toEqual(list);
  await iosAccounts.switchTo({ url: 'https://orbit.test', slot: 2 });
  await iosAccounts.switchTo({ add: true });
  expect(post).toHaveBeenCalledWith({ type: 'accounts-switch', slot: 2 });
  expect(post).toHaveBeenCalledWith({ type: 'accounts-switch', add: true });
});

test('the speaker: routes from the app, a choice shows at once and is sent', async () => {
  const routes = [
    { id: 'speaker', name: 'Speaker' },
    { id: 'receiver', name: 'iPhone' },
  ];
  const post = fakeApp((message) => (message.type === 'audio' ? { routes, current: 'receiver' } : null));
  refreshIOSAudio();
  await vi.waitFor(() => expect(iosAudio().routes).toEqual(routes));
  chooseIOSAudio('speaker');
  expect(iosAudio().current).toBe('speaker');
  expect(post).toHaveBeenCalledWith({ type: 'audio-choose', id: 'speaker' });
});
