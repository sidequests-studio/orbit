import { describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createScreenPicker, CHOICE_TTL_MS } = require('../electron/screen-picker.cjs');

const OWN_HWND = '4242';

function image(bytes: string | null) {
  return {
    isEmpty: () => bytes === null,
    toJPEG: vi.fn((quality: number) => Buffer.from(`${bytes}:jpeg:${quality}`)),
    toPNG: vi.fn(() => Buffer.from(`${bytes}:png`)),
  };
}

function source(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    display_id: id.startsWith('screen:') ? id.split(':')[1] : '',
    thumbnail: image(`thumb-${id}`),
    appIcon: id.startsWith('window:') ? image(`icon-${id}`) : null,
    ...extra,
  };
}

function fixture(platform = 'win32') {
  let time = 1_000_000;
  let sources: unknown[] = [
    source('window:111:0', 'Game'),
    source('screen:0:0', 'Screen 1'),
    source(`window:${OWN_HWND}:1`, 'Orbit'),
    source('window:222:0', 'Browser', { thumbnail: image(null), appIcon: null }),
    source('screen:1:0', 'Screen 2'),
  ];
  const getSources = vi.fn(async () => sources);
  const picker = createScreenPicker({ desktopCapturer: { getSources }, platform, now: () => time });
  return {
    picker,
    getSources,
    setSources: (next: unknown[]) => (sources = next),
    advance: (ms: number) => (time += ms),
  };
}

const request = (overrides: Record<string, unknown> = {}) => ({
  videoRequested: true,
  audioRequested: true,
  userGesture: true,
  ...overrides,
});

describe('desktop screen picker', () => {
  it('lists screens first, then windows, with thumbnails and icons as data URLs', async () => {
    const f = fixture();
    const rows = await f.picker.list(7, `window:${OWN_HWND}:0`);
    expect(f.getSources).toHaveBeenCalledExactlyOnceWith({
      types: ['screen', 'window'],
      thumbnailSize: { width: 320, height: 180 },
      fetchWindowIcons: true,
    });
    expect(rows.map((row: { id: string }) => row.id)).toEqual([
      'screen:0:0',
      'screen:1:0',
      'window:111:0',
      'window:222:0',
    ]);
    expect(rows[0]).toEqual({
      id: 'screen:0:0',
      name: 'Screen 1',
      kind: 'screen',
      displayId: '0',
      thumbnail: `data:image/jpeg;base64,${Buffer.from('thumb-screen:0:0:jpeg:72').toString('base64')}`,
      icon: null,
    });
    expect(rows[2]).toEqual({
      id: 'window:111:0',
      name: 'Game',
      kind: 'window',
      displayId: '',
      thumbnail: `data:image/jpeg;base64,${Buffer.from('thumb-window:111:0:jpeg:72').toString('base64')}`,
      icon: `data:image/png;base64,${Buffer.from('icon-window:111:0:png').toString('base64')}`,
    });
    // Empty thumbnails and missing icons become null instead of broken images.
    expect(rows[3]).toMatchObject({ id: 'window:222:0', thumbnail: null, icon: null });
  });

  it("hides Orbit's own window by its window handle and skips malformed sources", async () => {
    const f = fixture();
    f.setSources([
      source(`window:${OWN_HWND}:1`, 'Orbit'),
      source(`window:${OWN_HWND}0:0`, 'Similar handle'),
      source('screen:0:0', ''),
      { id: 42, name: 'Bad id' },
      null,
      source('tab:1:0', 'Not a screen or window'),
      source(`window:${'9'.repeat(300)}:0`, 'Overlong id'),
    ]);
    const rows = await f.picker.list(7, `window:${OWN_HWND}:0`);
    expect(rows.map((row: { id: string; name: string }) => [row.id, row.name])).toEqual([
      ['screen:0:0', 'Screen'],
      [`window:${OWN_HWND}0:0`, 'Similar handle'],
    ]);
    // Without a known own window nothing is hidden.
    f.setSources([source(`window:${OWN_HWND}:1`, 'Orbit')]);
    expect(await f.picker.list(7, '')).toHaveLength(1);
  });

  it('accepts only ids from the latest listing of that window and rejects malformed choices', async () => {
    const f = fixture();
    expect(() => f.picker.choose(7, { id: 'screen:0:0', audio: true })).toThrow(/no longer available/);
    await f.picker.list(7, `window:${OWN_HWND}:0`);
    for (const bad of [
      'screen:0:0',
      42,
      [],
      {},
      { id: 'screen:0:0' },
      { id: 'screen:0:0', audio: 'yes' },
      { id: '', audio: true },
      { id: 'x'.repeat(257), audio: true },
    ])
      expect(() => f.picker.choose(7, bad)).toThrow('Invalid screen choice');
    expect(() => f.picker.choose(7, { id: 'window:999:0', audio: true })).toThrow(/no longer available/);
    // Our own window was never listed, so it cannot be chosen either.
    expect(() => f.picker.choose(7, { id: `window:${OWN_HWND}:1`, audio: true })).toThrow(
      /no longer available/,
    );
    // Another window's listing does not count.
    expect(() => f.picker.choose(8, { id: 'screen:0:0', audio: true })).toThrow(/no longer available/);
    expect(f.picker.hasPending(7)).toBe(false);

    // A newer listing replaces the allow-list.
    f.setSources([source('screen:1:0', 'Screen 2')]);
    await f.picker.list(7, '');
    expect(() => f.picker.choose(7, { id: 'screen:0:0', audio: true })).toThrow(/no longer available/);
    expect(f.picker.choose(7, { id: 'screen:1:0', audio: false })).toBe(true);
    expect(f.picker.take(7)).toEqual({
      id: 'screen:1:0',
      name: 'Screen 2',
      audio: false,
      expires: expect.any(Number),
    });
  });

  it('keeps the newest allow-list when an older listing finishes late', async () => {
    const f = fixture();
    let finishOld!: (value: unknown[]) => void;
    f.getSources.mockImplementationOnce(() => new Promise((resolve) => (finishOld = resolve)));
    const old = f.picker.list(7, '');
    f.setSources([source('screen:1:0', 'Screen 2')]);
    await f.picker.list(7, '');
    finishOld([source('screen:0:0', 'Screen 1')]);
    await old;
    expect(() => f.picker.choose(7, { id: 'screen:0:0', audio: true })).toThrow(/no longer available/);
    expect(f.picker.choose(7, { id: 'screen:1:0', audio: true })).toBe(true);
  });

  it('makes a choice single-use, short-lived, and peekable without consuming it', async () => {
    const f = fixture();
    await f.picker.list(7, '');
    expect(f.picker.take(7)).toBeNull();
    expect(f.picker.choose(7, { id: 'window:111:0', audio: true })).toBe(true);
    expect(f.picker.hasPending(7)).toBe(true);
    expect(f.picker.hasPending(7)).toBe(true);
    expect(f.picker.hasPending(8)).toBe(false);
    expect(f.picker.take(8)).toBeNull();
    expect(f.picker.take(7)).toMatchObject({ id: 'window:111:0', name: 'Game', audio: true });
    expect(f.picker.take(7)).toBeNull();
    expect(f.picker.hasPending(7)).toBe(false);

    f.picker.choose(7, { id: 'window:111:0', audio: true });
    f.advance(CHOICE_TTL_MS - 1);
    expect(f.picker.hasPending(7)).toBe(true);
    f.advance(1);
    expect(f.picker.hasPending(7)).toBe(false);
    expect(f.picker.take(7)).toBeNull();
    expect(CHOICE_TTL_MS).toBe(15_000);
  });

  it('clears a choice on cancel and forgets everything for a closed window', async () => {
    const f = fixture();
    await f.picker.list(7, '');
    f.picker.choose(7, { id: 'screen:0:0', audio: true });
    expect(f.picker.choose(7, null)).toBe(false);
    expect(f.picker.hasPending(7)).toBe(false);
    expect(f.picker.take(7)).toBeNull();

    f.picker.choose(7, { id: 'screen:0:0', audio: true });
    f.picker.forget(7);
    expect(f.picker.hasPending(7)).toBe(false);
    expect(f.picker.take(7)).toBeNull();
    // The listing is gone too: a stale page cannot pick without listing again.
    expect(() => f.picker.choose(7, { id: 'screen:0:0', audio: true })).toThrow(/no longer available/);
  });

  it("grants PC sound as 'loopback' only when chosen, requested, and on Windows", async () => {
    const f = fixture('win32');
    const choice = { id: 'screen:0:0', name: 'Screen 1', audio: true, expires: 0 };
    expect(f.picker.streamsFor(choice, request())).toEqual({
      video: { id: 'screen:0:0', name: 'Screen 1' },
      audio: 'loopback',
    });
    expect(f.picker.streamsFor({ ...choice, audio: false }, request())).toEqual({
      video: { id: 'screen:0:0', name: 'Screen 1' },
    });
    expect(f.picker.streamsFor(choice, request({ audioRequested: false }))).toEqual({
      video: { id: 'screen:0:0', name: 'Screen 1' },
    });
    for (const platform of ['darwin', 'linux']) {
      const other = fixture(platform);
      expect(other.picker.streamsFor(choice, request())).toEqual({
        video: { id: 'screen:0:0', name: 'Screen 1' },
      });
    }
    // Never mute the sharer's own speakers.
    for (const audio of [true, false])
      for (const audioRequested of [true, false])
        for (const platform of ['win32', 'darwin', 'linux'])
          expect(
            JSON.stringify(
              fixture(platform).picker.streamsFor({ ...choice, audio }, request({ audioRequested })),
            ),
          ).not.toContain('loopbackWithMute');
  });
});
