// @vitest-environment jsdom
// 0.74.0: the page's side of the Android app (client/androidApp.ts) — what it tells the app and what it does when the
// app asks (the call's Mute and Hang up, the screen going off, the phone's push address).
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

const posted: Record<string, unknown>[] = [];
const app = {
  postMessage: (message: string) => posted.push(JSON.parse(message) as Record<string, unknown>),
  onmessage: null as ((event: MessageEvent<string | ArrayBuffer>) => void) | null,
};
(window as unknown as { OrbitAndroid: typeof app }).OrbitAndroid = app;
// 0.75.0: an app that shares the screen (its version is in the user agent); jsdom has no screen capture of its own.
Object.defineProperty(navigator, 'userAgent', {
  value: `${navigator.userAgent} OrbitAndroid/0.75.0`,
  configurable: true,
});
Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
const fromApp = (message: object) =>
  act(() => app.onmessage?.({ data: JSON.stringify(message) } as MessageEvent<string>));

const {
  appAccounts,
  appPushSubscription,
  appSharesScreen,
  chooseAppAudio,
  inAndroidApp,
  startBridge,
  useAppAudio,
  useAppCall,
} = await import('./androidApp');

test('it says hello once, and the screen going off makes the page hidden', async () => {
  expect(inAndroidApp()).toBe(true);
  startBridge();
  startBridge();
  expect(posted.filter((message) => message.type === 'hello')).toHaveLength(1);
  const changes = vi.fn();
  document.addEventListener('visibilitychange', changes);
  await fromApp({ type: 'visibility', state: 'hidden' });
  expect(document.visibilityState).toBe('hidden');
  expect(document.hidden).toBe(true);
  await fromApp({ type: 'visibility', state: 'visible' });
  expect(document.visibilityState).toBe('visible');
  expect(changes).toHaveBeenCalledTimes(2);
});

test("the phone's push address comes from the app", async () => {
  const subscription = { endpoint: 'fcm:abc', keys: { p256dh: 'p', auth: 'a' } };
  const answer = appPushSubscription();
  expect(posted.at(-1)).toEqual({ type: 'push' });
  await fromApp({ type: 'push', subscription });
  await expect(answer).resolves.toEqual(subscription);
  const none = appPushSubscription();
  await fromApp({ type: 'push', subscription: null });
  await expect(none).resolves.toBeNull();
});

test('the call goes to the app, and its Mute and Hang up reach the call', async () => {
  const toggleMute = vi.fn();
  const hangUp = vi.fn();
  const { rerender } = renderHook(
    ({ muted }: { muted: boolean }) => useAppCall(true, 'Ana', muted, toggleMute, hangUp),
    { initialProps: { muted: false } },
  );
  expect(posted.at(-1)).toEqual({ type: 'call', active: true, title: 'Ana', muted: false });
  rerender({ muted: true });
  expect(posted.at(-1)).toEqual({ type: 'call', active: true, title: 'Ana', muted: true });
  await fromApp({ type: 'mute' });
  expect(toggleMute).toHaveBeenCalledTimes(1);
  await fromApp({ type: 'hangup' });
  expect(hangUp).toHaveBeenCalledTimes(1);
});

test("the app's audio routes reach the page; picking one asks the app; the call ending clears them", async () => {
  const { result } = renderHook(() => useAppAudio());
  expect(result.current).toEqual({ routes: [], current: null });
  const routes = [
    { id: '3', name: 'Phone (earpiece)', kind: 'earpiece' },
    { id: '7', name: 'Speaker', kind: 'speaker' },
  ];
  await fromApp({ type: 'audio', routes: [...routes, { id: 9 }], current: '3' });
  expect(result.current).toEqual({ routes, current: '3' });
  chooseAppAudio('7');
  expect(posted.at(-1)).toEqual({ type: 'audio-route', id: '7' });
  await fromApp({ type: 'audio', routes, current: '7' });
  expect(result.current.current).toBe('7');
  const { rerender } = renderHook(
    ({ active }: { active: boolean }) => useAppCall(active, 'Ana', false, vi.fn(), vi.fn()),
    {
      initialProps: { active: true },
    },
  );
  await act(async () => rerender({ active: false }));
  expect(result.current).toEqual({ routes: [], current: null });
});

test("Share screen in the app: the app captures, its frames make the share's video, either side can end it", async () => {
  // What the page needs from the browser, as stand-ins: the generated track, frames, decoding, streams.
  const written: unknown[] = [];
  class Generator extends EventTarget {
    kind = 'video';
    readyState = 'live';
    writable = {
      getWriter: () => ({ write: async (frame: unknown) => void written.push(frame), close: async () => {} }),
    };
    stop() {
      this.readyState = 'ended';
    }
  }
  vi.stubGlobal('MediaStreamTrackGenerator', Generator);
  vi.stubGlobal('VideoFrame', class {});
  vi.stubGlobal('createImageBitmap', async () => ({ width: 576, height: 1280, close: () => {} }));
  vi.stubGlobal(
    'MediaStream',
    class {
      constructor(private tracks: MediaStreamTrack[]) {}
      getVideoTracks = () => this.tracks;
      getTracks = () => this.tracks;
    },
  );
  const frame = () => act(() => app.onmessage?.({ data: new ArrayBuffer(8) } as MessageEvent<ArrayBuffer>));
  expect(appSharesScreen()).toBe(true);

  // Asked for (the PC preset is bigger than a phone sends), allowed, the first frame: the share starts.
  const sharing = navigator.mediaDevices.getDisplayMedia({
    video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 30 } },
  });
  const ask = posted.at(-1)!;
  expect(ask).toMatchObject({ type: 'screen-start', size: 1280, fps: 12 });
  await fromApp({ type: 'screen-started', id: ask.id });
  await frame();
  const track = (await sharing).getVideoTracks()[0];
  expect(written).toHaveLength(1);
  await frame();
  await vi.waitFor(() => expect(written).toHaveLength(2));
  // Stop sharing in Orbit: the app stops capturing.
  track.stop();
  expect(posted.at(-1)).toEqual({ type: 'screen-stop', id: ask.id });
  await frame();
  expect(written).toHaveLength(2);

  // The app ends the next one (Android's Stop sharing, the notification): the share ends in the call too.
  const again = navigator.mediaDevices.getDisplayMedia({ video: true });
  const second = posted.at(-1)!;
  expect(second.id).not.toBe(ask.id);
  await fromApp({ type: 'screen-started', id: second.id });
  await frame();
  const next = (await again).getVideoTracks()[0];
  const ended = vi.fn();
  next.addEventListener('ended', ended);
  await fromApp({ type: 'screen-ended', id: ask.id }); // the first one's late goodbye changes nothing
  expect(ended).not.toHaveBeenCalled();
  await fromApp({ type: 'screen-ended', id: second.id });
  expect(ended).toHaveBeenCalledTimes(1);
  expect(next.readyState).toBe('ended');

  // The capture couldn't start after all (it ends before a picture): no share, rather than waiting for ever.
  const broken = expect(navigator.mediaDevices.getDisplayMedia({ video: true })).rejects.toThrow(
    'couldn’t be shared',
  );
  const third = posted.at(-1)!;
  await fromApp({ type: 'screen-started', id: third.id });
  await fromApp({ type: 'screen-ended', id: third.id });
  await broken;

  // Said no to Android's question: like a browser's cancelled picker.
  const refused = expect(navigator.mediaDevices.getDisplayMedia({ video: true })).rejects.toMatchObject({
    name: 'NotAllowedError',
  });
  await fromApp({ type: 'screen-refused', id: posted.at(-1)!.id, reason: 'cancelled' });
  await refused;
  vi.unstubAllGlobals();
});

const phoneAccounts = {
  accounts: [
    { url: 'https://orbit.test', slot: 0, name: 'Anna', username: 'anna' },
    { url: 'https://orbit.test', slot: 2, name: 'Ben', username: 'ben' },
  ],
  active: { url: 'https://orbit.test', slot: 0 },
};
/** The app answers the page's last request (each carries its own id). */
const answer = (message: object) => fromApp({ ...message, id: posted.at(-1)?.id });

test("0.77.0: the phone's accounts come from the app, each answer to its own request, and a refused switch says why", async () => {
  const asked = appAccounts.list();
  expect(posted.at(-1)).toMatchObject({ type: 'accounts' });
  const first = posted.at(-1)?.id;
  const removed = appAccounts.forget({ url: 'https://orbit.test', slot: 2 });
  expect(posted.at(-1)).toMatchObject({ type: 'accounts-forget', slot: 2 });
  // The answer to the first request doesn't settle the second.
  await fromApp({ type: 'accounts', ...phoneAccounts, id: first });
  await expect(asked).resolves.toMatchObject(phoneAccounts);
  const refusedRemove = expect(removed).rejects.toThrow('Switch to another account first.');
  await answer({ type: 'accounts-error', message: 'Switch to another account first.' });
  await refusedRemove;
  const remembered = appAccounts.remember({ name: 'Anna', username: 'anna' });
  expect(posted.at(-1)).toMatchObject({ type: 'accounts-remember', name: 'Anna', username: 'anna' });
  await answer({ type: 'accounts', ...phoneAccounts });
  await expect(remembered).resolves.toBe(true);
  const added = appAccounts.switchTo({ add: true });
  expect(posted.at(-1)).toMatchObject({ type: 'accounts-switch', add: true });
  const refused = expect(added).rejects.toThrow('Hang up first');
  await answer({ type: 'accounts-error', message: 'Hang up first, then switch accounts.' });
  await refused;
});

test('0.77.0: the sign-in page offers the other accounts on the phone, and a tap switches', async () => {
  const { SignedInHere } = await import('./accounts');
  render(<SignedInHere />);
  await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: 'accounts' }));
  await answer({ type: 'accounts', ...phoneAccounts, active: { url: 'https://orbit.test', slot: 5 } });
  expect(screen.getByRole('button', { name: 'Anna' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Ben' }));
  // First the phone's push address (to drop it — signed out here, nothing to drop), then the switch.
  await vi.waitFor(() => expect(posted.at(-1)).toEqual({ type: 'push' }));
  await fromApp({ type: 'push', subscription: null });
  await vi.waitFor(() => expect(posted.at(-1)).toMatchObject({ type: 'accounts-switch', slot: 2 }));
  await answer({ type: 'accounts', ...phoneAccounts });
});
