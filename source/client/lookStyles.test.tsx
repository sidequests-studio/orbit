// Settings → Look & feel: which ready-made style the current settings are.
import { expect, test } from 'vitest';
import { LOOK_STYLES, lookStyleOf } from './lookStyles';

test('a style is recognised only while all five of its settings match', () => {
  for (const style of LOOK_STYLES) expect(lookStyleOf(style.values)).toBe(style.id);
  const classic = LOOK_STYLES[0].values;
  expect(lookStyleOf({ ...classic, textSize: 130 })).toBeNull();
  expect(lookStyleOf({ ...classic, reduceMotion: true })).toBeNull();
  // On a server without badges, the badges switch can't make a style "your own mix".
  const calm = LOOK_STYLES.find((style) => style.id === 'calm')!.values;
  expect(lookStyleOf({ ...calm, badges: true })).toBeNull();
  expect(lookStyleOf({ ...calm, badges: true }, false)).toBe('calm');
});
