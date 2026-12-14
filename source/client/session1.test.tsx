// @vitest-environment jsdom
// Session 1 bug fixes (after 0.57.0): checks for the pieces with logic of their own.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Swatches } from './customTheme';
import { useSettingsDraftHost } from './settingsDraft';
import { authorAt } from './Whiteboard';

test('#7: Save runs every changed section at once and still reports a failure', async () => {
  const { result } = renderHook(() => useSettingsDraftHost());
  let release!: () => void;
  const slow = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
  const failing = vi.fn(() => Promise.reject(new Error('privacy refused')));
  const clean = vi.fn();
  act(() => {
    result.current.host.set('slow', { dirty: true, save: slow, discard: vi.fn() });
    result.current.host.set('failing', { dirty: true, save: failing, discard: vi.fn() });
    result.current.host.set('clean', { dirty: false, save: clean, discard: vi.fn() });
  });
  const saving = result.current.saveAll();
  // Both changed sections started without waiting for each other; the unchanged one never saves.
  expect(slow).toHaveBeenCalledOnce();
  expect(failing).toHaveBeenCalledOnce();
  expect(clean).not.toHaveBeenCalled();
  release();
  await expect(saving).rejects.toThrow('privacy refused');
});

test('#18: a colour row offers only its swatches, and still shows a colour from elsewhere as chosen', () => {
  const picked: string[] = [];
  render(
    <Swatches
      label="BACKGROUND"
      value="#123456"
      options={[{ color: '#07080A' }, { color: '#0A0E1A' }]}
      onChange={(color) => picked.push(color)}
    />,
  );
  const radios = screen.getAllByRole('radio');
  // The imported colour first (chosen), then the two swatches; no free colour picker.
  expect(radios.map((radio) => radio.getAttribute('aria-label'))).toEqual([
    'Colour #123456',
    'Colour #07080A',
    'Colour #0A0E1A',
  ]);
  expect(radios[0].getAttribute('aria-checked')).toBe('true');
  expect(document.querySelector('input[type="color"]')).toBeNull();
  fireEvent.click(radios[2]);
  expect(picked).toEqual(['#0A0E1A']);
  cleanup();
});

test('#27: hovering a whiteboard line names whoever drew the topmost line there; erased spots name nobody', () => {
  const line = (id: string, by: string, tool: 'pen' | 'eraser', points: [number, number][], size = 6) => ({
    id,
    color: '#16181D',
    size,
    tool,
    points,
    by,
  });
  const strokes = [
    line('amy0001', 'amy', 'pen', [
      [0.1, 0.5],
      [0.9, 0.5],
    ]),
    line('bo00001', 'bo', 'pen', [
      [0.5, 0.1],
      [0.5, 0.9],
    ]),
  ];
  expect(authorAt(strokes, [0.2, 0.5])).toBe('amy');
  // Where the lines cross, the newer one is on top.
  expect(authorAt(strokes, [0.5, 0.5])).toBe('bo');
  expect(authorAt(strokes, [0.2, 0.2])).toBeNull();
  // An eraser over Amy's line: nothing left to name there.
  const erased = [...strokes, line('amy0002', 'amy', 'eraser', [[0.2, 0.5]], 10)];
  expect(authorAt(erased, [0.2, 0.5])).toBeNull();
  expect(authorAt(erased, [0.8, 0.5])).toBe('amy');
});
