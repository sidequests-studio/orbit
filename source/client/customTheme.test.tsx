import { afterEach, expect, test, vi } from 'vitest';
import { contrastRatio } from './appearance';
import { readThemeFile, STARTER_COLORS, themeStyle } from './customTheme';
import { readNotificationSounds } from './notificationSounds';

const pixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const themeFile = (value: object) =>
  new File([JSON.stringify(value)], 'friend.orbittheme', { type: 'application/json' });
const good = {
  orbitTheme: 1,
  name: 'Sunset',
  base: 'midnight',
  colors: { accent: '#ff8800', background: '#100808', panel: '#1a1010', surface: '#2a1818', text: '#fff0e8' },
  dim: 35,
  image: `data:image/png;base64,${pixel}`,
};

afterEach(() => vi.unstubAllGlobals());

test('0.57: a theme file imports with its colours and picture; damaged or foreign files are refused', async () => {
  const theme = await readThemeFile(themeFile(good));
  expect(theme).toMatchObject({ name: 'Sunset', base: 'midnight', dim: 35 });
  expect(theme.colors.accent).toBe('#FF8800');
  expect(theme.image?.type).toBe('image/png');
  expect(theme.image?.size).toBeGreaterThan(50);

  await expect(readThemeFile(new File(['not json'], 'x.orbittheme'))).rejects.toThrow(
    'not an Orbit theme file',
  );
  await expect(readThemeFile(themeFile({ ...good, orbitTheme: 2 }))).rejects.toThrow(
    'not an Orbit theme file',
  );
  await expect(
    readThemeFile(themeFile({ ...good, colors: { ...good.colors, text: 'red' } })),
  ).rejects.toThrow('damaged');
  await expect(
    readThemeFile(themeFile({ ...good, image: 'data:image/svg+xml;base64,PHN2Zz4=' })),
  ).rejects.toThrow('PNG, JPEG, GIF or WebP');
  // No picture is fine; a strange dim value is clamped.
  expect(await readThemeFile(themeFile({ ...good, image: null, dim: 500 }))).toMatchObject({
    image: null,
    dim: 90,
  });
});

test('0.57: your own colours become the app colours, with the accent kept readable on your panels', () => {
  vi.stubGlobal('URL', { ...URL, createObjectURL: () => 'blob:test', revokeObjectURL: () => {} });
  const style = themeStyle('user-1', {
    name: 'Dark blue',
    base: 'midnight',
    colors: { ...STARTER_COLORS.midnight, accent: '#1A237E', panel: '#101828' },
    dim: 40,
    image: new Blob(['x'], { type: 'image/png' }),
  }) as Record<string, string>;
  expect(style['--panel']).toBe('#101828');
  expect(contrastRatio(style['--accent'], '#101828')).toBeGreaterThanOrEqual(7);
  expect(style['--theme-image']).toBe('url("blob:test")');
  expect(style['--theme-shade']).toBe('rgb(0 0 0 / 0.4)');
});

test('0.57: sounds per friend are read back; broken entries are dropped', () => {
  const stored = {
    sound: 'chime',
    volume: 70,
    ringtone: 'classic',
    friendSounds: {
      alice: { sound: 'bell' },
      bob: { sound: 'custom', customSound: 'data:audio/wav;base64,UklGRg==', customName: 'bob.wav' },
      carol: { sound: 'custom' },
      dave: { sound: 'siren' },
    },
  };
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(stored) });
  expect(readNotificationSounds('friend-sounds-test').friendSounds).toEqual({
    alice: { sound: 'bell', customSound: null, customName: '' },
    bob: { sound: 'custom', customSound: 'data:audio/wav;base64,UklGRg==', customName: 'bob.wav' },
  });
});
