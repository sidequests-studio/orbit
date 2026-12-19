import { expect, test } from 'vitest';
import { deviceOf, isLinux, onThisDevice, systemName } from './device';

test('0.80.2: Orbit names the device it runs on', () => {
  expect(deviceOf({ platform: 'Win32', touchOnly: false, touchPoints: 0 })).toBe('PC');
  expect(deviceOf({ platform: 'Linux x86_64', touchOnly: false, touchPoints: 0 })).toBe('PC');
  expect(deviceOf({ platform: 'MacIntel', touchOnly: false, touchPoints: 0 })).toBe('Mac');
  expect(deviceOf({ platform: 'iPhone', touchOnly: true, touchPoints: 5 })).toBe('iPhone');
  // An iPad says it's a Mac; only its touch screen tells them apart.
  expect(deviceOf({ platform: 'MacIntel', touchOnly: true, touchPoints: 5 })).toBe('iPad');
  expect(deviceOf({ platform: 'iPad', touchOnly: true, touchPoints: 5 })).toBe('iPad');
  expect(deviceOf({ platform: 'Linux armv8l', touchOnly: true, touchPoints: 5 })).toBe('phone');
});

test('0.80.2: "this PC" says this Mac / this iPhone, and nothing else changes', () => {
  expect(onThisDevice('Saved on this PC as you change it.', 'Mac')).toBe(
    'Saved on this Mac as you change it.',
  );
  expect(onThisDevice('This PC could not save your theme.', 'iPhone')).toBe(
    'This iPhone could not save your theme.',
  );
  expect(onThisDevice('Light: uses less of your PC', 'phone')).toBe('Light: uses less of your phone');
  expect(onThisDevice('Accounts on this PC', 'PC')).toBe('Accounts on this PC');
  // Only the device: other words with PC in them, and other PCs, stay as they are.
  expect(onThisDevice('PCs and a PC game on another PC', 'Mac')).toBe('PCs and a PC game on another PC');
  expect(systemName('PC', false)).toBe('Windows');
  expect(systemName('PC', true)).toBe('Linux');
  expect(systemName('Mac')).toBe('macOS');
  expect(systemName('iPhone')).toBe('your iPhone');
});

test('1.1: a Linux computer is told apart from an Android phone', () => {
  expect(isLinux('Linux x86_64', false)).toBe(true);
  expect(isLinux('Linux armv8l', true)).toBe(false);
  expect(isLinux('Win32', false)).toBe(false);
});
