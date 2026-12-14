import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
const require = createRequire(import.meta.url);
const { overlayPlace, overlayPosition } = require('../electron/overlay-place.cjs');

const SCREEN = { x: 0, y: 0, width: 1920, height: 1040 };

test('0.67.3 (report 4): the overlay starts in the middle of the right side', () => {
  expect(overlayPlace()).toEqual({ x: 1, y: 0.5 });
  expect(overlayPosition(SCREEN, overlayPlace())).toEqual({ x: 1920 - 300 - 12, y: 280 });
});

test('0.67.3 (report 4): corners and a custom place stay wholly on the screen', () => {
  expect(overlayPosition(SCREEN, overlayPlace(0, 0))).toEqual({ x: 12, y: 12 });
  expect(overlayPosition(SCREEN, overlayPlace(1, 1))).toEqual({ x: 1608, y: 548 });
  expect(overlayPosition(SCREEN, overlayPlace(0.5, 0.5))).toEqual({ x: 810, y: 280 });
  // A second screen's work area doesn't start at 0, 0.
  expect(overlayPosition({ x: 1920, y: 40, width: 1280, height: 720 }, overlayPlace(0, 1))).toEqual({
    x: 1932,
    y: 268,
  });
  // A screen smaller than the overlay: it stays at the edge, never off it.
  expect(overlayPosition({ x: 0, y: 0, width: 200, height: 300 }, overlayPlace(1, 1))).toEqual({
    x: 12,
    y: 12,
  });
});

test('0.67.3 (report 4): what the page sends is made safe', () => {
  expect(overlayPlace(7, -3)).toEqual({ x: 1, y: 0 });
  expect(overlayPlace('0.2', null)).toEqual({ x: 1, y: 0.5 });
  expect(overlayPlace(Number.NaN, Infinity)).toEqual({ x: 1, y: 0.5 });
});
