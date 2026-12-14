// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import type { User } from '../shared/types';
import type { CallParticipant } from './callTypes';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CallRuntime, CallView, VoiceConnectedPanel } from './CallView';
import { readMediaPreferences, saveMediaPreferences } from './mediaPreferences';
import { useWatching } from './watching';
import type { HybridCall } from './useHybridCall';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const user = (id: string, displayName: string): User => ({
  id,
  username: id,
  displayName,
  bio: '',
  avatarUrl: null,
  bannerUrl: null,
  status: 'online',
  activityText: '',
  activityExpiresAt: null,
  createdAt: 0,
});
const me = user('me', 'Nova');
const orbit = user('orbit', 'Orbit');
const participant = (overrides: Partial<CallParticipant>): CallParticipant => ({
  key: 'local',
  userId: 'me',
  local: true,
  muted: false,
  deafened: false,
  cameraOn: false,
  screenSharing: false,
  media: null,
  screen: null,
  ...overrides,
});

function fakeCall(overrides: Partial<HybridCall> = {}) {
  return {
    room: { type: 'conversation', id: 'dm-1', video: false },
    local: null,
    remote: {},
    peerStats: {},
    screen: null,
    muted: false,
    deafened: false,
    screenSharing: false,
    screenUpdating: false,
    screenPreset: null,
    screenAudioRequested: false,
    cameraOn: false,
    cameraUpdating: false,
    reconnecting: false,
    error: null,
    join: vi.fn(async () => true),
    leave: vi.fn(),
    toggleMute: vi.fn(),
    toggleDeafen: vi.fn(),
    toggleScreen: vi.fn(async () => undefined),
    toggleCamera: vi.fn(async () => undefined),
    setError: vi.fn(),
    participants: [
      participant({}),
      participant({ key: 'nexus-user-orbit', userId: 'orbit', local: false, muted: true, deafened: null }),
    ],
    speaking: new Set(['local']),
    transmitGate: true,
    setTransmitGate: vi.fn(),
    switchDevices: vi.fn(async () => undefined),
    updateScreenQuality: vi.fn(async () => undefined),
    ...overrides,
  } as unknown as HybridCall;
}

test('shows everyone, including a muted person who sends no media, with avatars instead of black tiles', () => {
  render(
    <CallView
      call={fakeCall()}
      me={me}
      users={[me, orbit]}
      layout="docked"
      title="Orbit"
      voiceMembers={[
        { userId: 'orbit', muted: true, deafened: true, cameraOn: false, screenSharing: false, joinedAt: 1 },
      ]}
      onLeave={() => {}}
    />,
  );
  const mine = screen.getByRole('group', { name: 'Nova (you)' });
  const theirs = screen.getByRole('group', { name: 'Orbit' });
  expect(mine.dataset.video).toBe('false');
  expect(mine.querySelector('.call-tile-avatar')?.getAttribute('data-initials')).toBe('N');
  expect(theirs.querySelector('[aria-label="Muted"]')).not.toBeNull();
  // The transport cannot know Orbit is deafened; the server's voice state fills it in.
  expect(theirs.querySelector('[aria-label="Deafened"]')).not.toBeNull();
  expect(screen.getByText('2 participant(s)')).toBeTruthy();
});

test('rings the people who are speaking, never someone muted', () => {
  const call = fakeCall({ speaking: new Set(['local', 'nexus-user-orbit']) });
  render(
    <CallView call={call} me={me} users={[me, orbit]} layout="stage" title="#hangout" onLeave={() => {}} />,
  );
  expect(screen.getByRole('group', { name: 'Nova (you)' }).dataset.speaking).toBe('true');
  expect(screen.getByRole('group', { name: 'Orbit' }).dataset.speaking).toBe('false');
});

test('the control bar buttons reach the call', () => {
  // A desktop browser can share a screen (jsdom can't; 0.71 hides the button where it can't, like on a phone).
  Object.defineProperty(navigator, 'mediaDevices', {
    value: { getDisplayMedia: vi.fn() },
    configurable: true,
  });
  onTestFinished(() => {
    delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  });
  const call = fakeCall();
  const onLeave = vi.fn();
  render(
    <CallView call={call} me={me} users={[me, orbit]} layout="docked" title="Orbit" onLeave={onLeave} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Mute' }));
  fireEvent.click(screen.getByRole('button', { name: 'Deafen' }));
  fireEvent.click(screen.getByRole('button', { name: 'Turn camera on' }));
  fireEvent.click(screen.getByRole('button', { name: 'Share screen' }));
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(call.toggleMute).toHaveBeenCalledOnce();
  expect(call.toggleDeafen).toHaveBeenCalledOnce();
  expect(call.toggleCamera).toHaveBeenCalledOnce();
  // Without the desktop app's picker the browser's own picker is used.
  expect(call.toggleScreen).toHaveBeenCalledOnce();
  expect(onLeave).toHaveBeenCalledOnce();
});

test('the docked call can be resized from the keyboard and remembers its height', () => {
  render(
    <CallView
      call={fakeCall()}
      me={me}
      users={[me, orbit]}
      layout="docked"
      title="Orbit"
      onLeave={() => {}}
    />,
  );
  const grip = screen.getByRole('separator', { name: 'Resize call' });
  const before = Number(grip.getAttribute('aria-valuenow'));
  act(() => {
    fireEvent.keyDown(grip, { key: 'Home' });
  });
  expect(Number(grip.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(before);
  expect(localStorage.getItem('nexus-call-height:me')).toBe(grip.getAttribute('aria-valuenow'));
});

test('the sidebar voice panel opens the call and leaves it', () => {
  const onOpen = vi.fn();
  const onLeave = vi.fn();
  render(<VoiceConnectedPanel call={fakeCall()} me={me} title="Orbit" onOpen={onOpen} onLeave={onLeave} />);
  expect(screen.getByText('Connected to call')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Open call: Orbit' }));
  fireEvent.click(screen.getByRole('button', { name: 'Leave' }));
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onLeave).toHaveBeenCalledOnce();
});

// Session 1 bug fixes (after 0.57.0).
const fakeTrack = {
  kind: 'audio',
  id: 't',
  readyState: 'live',
  muted: false,
  enabled: true,
  addEventListener() {},
  removeEventListener() {},
};
const fakeStream = (id: string) =>
  ({
    id,
    getTracks: () => [fakeTrack],
    getAudioTracks: () => [fakeTrack],
    getVideoTracks: () => [],
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaStream;
const runtime = (call: HybridCall) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CallRuntime call={call} socket={null} me={me} users={[me, orbit]} />
    </QueryClientProvider>,
  );
const sharing = () =>
  fakeCall({
    participants: [
      participant({}),
      participant({
        key: 'peer',
        userId: 'orbit',
        local: false,
        screenSharing: true,
        media: fakeStream('m'),
        screen: fakeStream('s'),
      }),
    ],
  });

test('#16: Mute for me silences that person (voice and share)', () => {
  act(() => useWatching.getState().set('orbit'));
  const { container } = runtime(sharing());
  const audio = (kind: string) =>
    container.querySelector(`audio[data-call-audio="peer:${kind}"]`) as HTMLAudioElement;
  expect(audio('media').muted).toBe(false);
  act(() => saveMediaPreferences('me', { ...readMediaPreferences('me'), mutedUsers: ['orbit'] }));
  expect(audio('media').muted).toBe(true);
  expect(audio('screen').muted).toBe(true);
  act(() => useWatching.getState().set(null));
});

test('#26: a share is only heard while you watch it', () => {
  const { container } = runtime(sharing());
  const screenAudio = () =>
    container.querySelector('audio[data-call-audio="peer:screen"]') as HTMLAudioElement;
  expect(screenAudio().muted).toBe(true);
  expect((container.querySelector('audio[data-call-audio="peer:media"]') as HTMLAudioElement).muted).toBe(
    false,
  );
  act(() => useWatching.getState().set('orbit'));
  expect(screenAudio().muted).toBe(false);
  act(() => useWatching.getState().set(null));
  expect(screenAudio().muted).toBe(true);
});

test('#4: someone being rung gets a tile in the grid instead of a pill over the call', () => {
  const kai = user('kai', 'Kai');
  const { container } = render(
    <CallView
      call={fakeCall()}
      me={me}
      users={[me, orbit, kai]}
      layout="stage"
      title="Group"
      ringing={[kai]}
      onLeave={() => {}}
    />,
  );
  const tile = screen.getByRole('status', { name: 'Ringing Kai' });
  expect(tile.closest('.call-tiles')).not.toBeNull();
  expect(tile.querySelector('.call-tile-avatar')?.getAttribute('data-initials')).toBe('K');
  expect(container.querySelector('.call-ringing')).toBeNull();
});

test('0.82.1: without fullscreen for elements (an iPhone), Fullscreen fills the page instead, and Exit undoes it', () => {
  const { container } = render(
    <CallView call={fakeCall()} me={me} users={[me, orbit]} layout="docked" title="Orbit" onLeave={() => {}} />,
  );
  const view = container.querySelector<HTMLElement>('.call-view')!;
  expect(view.requestFullscreen).toBeUndefined(); // jsdom, like an iPhone's web view
  fireEvent.click(screen.getAllByTitle('Fullscreen')[0]!);
  expect(view.dataset.inPage).toBe('true');
  expect(view.dataset.fullscreen).toBe('true');
  expect(screen.queryByText('Fullscreen is unavailable.')).toBeNull();
  fireEvent.click(screen.getAllByTitle('Exit fullscreen')[0]!);
  expect(view.dataset.inPage).toBeUndefined();
  expect(view.dataset.fullscreen).toBe('false');
});
