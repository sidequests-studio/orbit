// @vitest-environment jsdom
// 0.62.3: the 0.62.2 bug list. Item numbers are the report numbers.
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { User } from '../shared/types';
vi.mock('idb', () => ({ openDB: async () => ({}) }));
import type { CallParticipant } from './callTypes';
import { chatLookStyle, ownGradient, WALLPAPERS, wallpaperAccent } from './chatLook';
import { EFFECTS, ImageMarkup } from './ImageMarkup';
import { MiniCall } from './MiniCall';
import { TalkOverlay, useOverlayShown } from './Popout';
import type { HybridCall } from './useHybridCall';
import { useWatching } from './watching';

const person = (id: string, name: string): User =>
  ({ id, username: name.toLowerCase(), displayName: name, bio: '', avatarUrl: null, bannerUrl: null, status: 'online',
    activityText: '', activityExpiresAt: null, createdAt: 0 }) as User;
const me = person('me', 'Alex');
const sam = person('u2', 'Sam');
const participant = (userId: string, extra: Partial<CallParticipant> = {}): CallParticipant => ({
  key: userId === 'me' ? 'local' : userId,
  userId,
  local: userId === 'me',
  muted: false,
  deafened: false,
  cameraOn: false,
  screenSharing: false,
  media: null,
  screen: null,
  ...extra,
});
const callWith = (participants: CallParticipant[]) =>
  ({ participants, speaking: new Set<string>(), muted: false, deafened: false, toggleMute: vi.fn(), toggleDeafen: vi.fn() }) as unknown as HybridCall;

afterEach(() => {
  useWatching.getState().set(null);
  vi.restoreAllMocks();
});

test('report 6: the small call window has Full screen only while someone shares, and it opens their share', () => {
  const quiet = render(
    <MiniCall call={callWith([participant('me'), participant('u2')])} me={me} users={[sam]} title="Aiab" onOpen={vi.fn()} onLeave={vi.fn()} />,
  );
  expect(screen.getByTitle('Open the call')).toBeTruthy();
  expect(screen.queryByTitle(/^Full screen/)).toBeNull();
  quiet.unmount();

  const fullscreen = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: fullscreen });
  render(
    <MiniCall
      call={callWith([participant('me'), participant('u2', { screenSharing: true })])}
      me={me}
      users={[sam]}
      title="Aiab"
      onOpen={vi.fn()}
      onLeave={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByTitle("Full screen: Sam's screen (Esc to go back)"));
  expect(useWatching.getState().userId).toBe('u2');
  expect(fullscreen).toHaveBeenCalledTimes(1);
});

test('report 5: the overlay shows new messages under the names', () => {
  render(
    <TalkOverlay
      call={callWith([participant('me'), participant('u2')])}
      users={[sam]}
      me={me}
      opacity={85}
      x={100}
      y={50}
      lines={[{ id: 'l1', authorId: 'u2', body: 'push B' }]}
    />,
  );
  expect(screen.getByLabelText('New messages').textContent).toBe('Sam push B');
});

test('report 5: the overlay hides while Orbit is the window in front', () => {
  vi.useFakeTimers();
  try {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { result } = renderHook(() => useOverlayShown(true));
    act(() => void vi.runAllTimers());
    expect(result.current).toBe(false);
    focus.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.runAllTimers();
    });
    // No desktop app here, so no game detection: shown whenever Orbit isn't in front.
    expect(result.current).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test('report 4: the picture editor shows every filter with a preview, and the tools without a hidden Effects mode', () => {
  render(<ImageMarkup src="data:image/png;base64,iVBORw0KGgo=" name="shot.png" mime="image/png" onSave={vi.fn()} onClose={vi.fn()} />);
  const filters = document.querySelectorAll('.image-markup-filter');
  expect(filters).toHaveLength(EFFECTS.length);
  expect(document.querySelectorAll('.image-markup-filter img')).toHaveLength(EFFECTS.length);
  expect(screen.queryByRole('button', { name: /^Effects$/ })).toBeNull();
  const blackAndWhite = screen.getByRole('button', { name: 'Black & white' });
  fireEvent.click(blackAndWhite);
  expect(blackAndWhite.getAttribute('aria-pressed')).toBe('true');
});

test('report 1: a chat look can cover the whole chat area as one wallpaper (fixed to the window)', () => {
  const look = { wallpaper: WALLPAPERS[0].value, accent: '#ff00aa' };
  expect(chatLookStyle(look)?.background).toBe(WALLPAPERS[0].value);
  expect(chatLookStyle(look, true)?.background).toBe(
    `linear-gradient(var(--chat-veil), var(--chat-veil)), ${WALLPAPERS[0].value} var(--main)`,
  );
  // How bright it is goes along, so the veil keeps text readable (dark wallpaper: hardly any).
  expect((chatLookStyle(look, true) as Record<string, string>)['--chat-light']).toBe('0.11');
  expect((chatLookStyle({ wallpaper: ownGradient('#ffffff', '#ffee88') }, true) as Record<string, string>)['--chat-light']).toBe('0.96');
  expect(chatLookStyle({}, true)).toBeUndefined();
});

test('report 1 (follow-up): buttons take the wallpaper’s colour when the chat has none of its own', () => {
  // Your own colours: the brighter one; a picked colour still wins.
  expect(wallpaperAccent(ownGradient('#ff3366', '#0d1b2a'))).toBe('color-mix(in oklch, #ff3366, white 55%)');
  const style = chatLookStyle({ wallpaper: ownGradient('#ff3366', '#0d1b2a') }, true) as Record<string, string>;
  expect(style['--accent']).toBe('color-mix(in oklch, #ff3366, white 55%)');
  expect((chatLookStyle({ wallpaper: ownGradient('#ff3366', '#0d1b2a'), accent: '#00ff00' }) as Record<string, string>)['--accent']).toBe('#00ff00');
  // Pictures and dots lend nothing.
  expect(wallpaperAccent(WALLPAPERS[0].value)).toBe('color-mix(in oklch, #241b3a, white 55%)');
  expect(wallpaperAccent(WALLPAPERS[4].value)).toBeUndefined();
  expect(wallpaperAccent('data:image/jpeg;base64,xx')).toBeUndefined();
});


test('0.82.1: the small call window hides its picture on request, and Full screen opens the call on an iPhone', () => {
  Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { configurable: true, value: undefined });
  const onOpen = vi.fn();
  const { container } = render(
    <MiniCall
      call={callWith([participant('me'), participant('u2', { screenSharing: true })])}
      me={me}
      users={[sam]}
      title="Aiab"
      onOpen={onOpen}
      onLeave={vi.fn()}
    />,
  );
  expect(container.querySelector('.mini-call-stage')).not.toBeNull();
  fireEvent.click(container.querySelector('[title="Hide the picture"]')!);
  expect(container.querySelector('.mini-call-stage')).toBeNull();
  expect(container.querySelector<HTMLElement>('.mini-call')?.dataset.small).toBe('true');
  fireEvent.click(container.querySelector('[title="Show the picture"]')!);
  expect(container.querySelector('.mini-call-stage')).not.toBeNull();
  fireEvent.click(container.querySelector('[title^="Full screen"]')!);
  expect(onOpen).toHaveBeenCalledTimes(1);
});
