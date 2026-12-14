import { describe, expect, it } from 'vitest';
import { focusBoxes, gridBoxes, type Box } from './callLayout';

const inside = (box: Box, width: number, height: number) =>
  box.x >= 0 && box.y >= 0 && box.x + box.w <= width + 1 && box.y + box.h <= height + 1;
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('call layout', () => {
  it('fits a grid of equal 16:9 tiles that never overlap', () => {
    const boxes = gridBoxes(5, 1200, 600, 10);
    expect(boxes).toHaveLength(5);
    for (const box of boxes) {
      expect(inside(box, 1200, 600)).toBe(true);
      expect(box.w / box.h).toBeCloseTo(16 / 9, 1);
    }
    for (let a = 0; a < boxes.length; a++)
      for (let b = a + 1; b < boxes.length; b++) expect(overlaps(boxes[a], boxes[b])).toBe(false);
  });

  it('gives a focused screen exactly its own shape, bigger than its grid tile', () => {
    const grid = gridBoxes(2, 1000, 320, 10);
    const focus = focusBoxes(2, 1, 16 / 9, 1000, 320, 10);
    const spot = focus[1];
    expect(spot.w / spot.h).toBeCloseTo(16 / 9, 1);
    expect(spot.w * spot.h).toBeGreaterThan(grid[1].w * grid[1].h);
    // A short, wide call puts the other tile beside the spotlight, not under it.
    expect(focus[0].x).toBeGreaterThan(spot.x + spot.w);
    expect(overlaps(focus[0], spot)).toBe(false);
  });

  it('keeps the spotlight wider than tall in a portrait window', () => {
    const [self, screen] = focusBoxes(2, 1, 16 / 9, 420, 900, 10);
    expect(screen.w).toBeGreaterThan(screen.h);
    expect(screen.w).toBeLessThanOrEqual(420);
    // Tall window: the strip goes below.
    expect(self.y).toBeGreaterThanOrEqual(screen.y + screen.h);
  });

  it('centres a lone spotlight with no bars beyond the picture', () => {
    const [spot] = focusBoxes(1, 0, 4 / 3, 1600, 900, 8);
    expect(spot.h).toBe(900);
    expect(spot.w).toBe(1200);
    expect(spot.x).toBe(200);
  });

  it('shrinks the strip so many people still fit', () => {
    const boxes = focusBoxes(9, 0, 16 / 9, 900, 500, 8);
    for (const box of boxes) expect(inside(box, 900, 500)).toBe(true);
  });
});
