// @vitest-environment jsdom
// 0.66 Day 1: the server template preview.
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ServerTemplate } from '../shared/types';
import { TemplatePreview } from './serverTemplates';
// Loaded here, not inside a test: with the whole suite running, the first import alone can take the 5 s a test gets.
import './settingsHome';

afterEach(cleanup);

test('a template preview groups channels by section and lists roles and theme colours', () => {
  const template: ServerTemplate = {
    id: 't',
    name: 'Gaming group',
    description: 'For a group that plays together',
    builtIn: true,
    createdBy: null,
    createdAt: 0,
    channels: [
      { name: 'general', type: 'text', category: 'GENERAL', topic: '' },
      { name: 'Lobby', type: 'voice', category: 'VOICE', topic: '' },
      { name: 'clips', type: 'text', category: 'GENERAL', topic: '' },
    ],
    roles: [
      { name: 'Mods', tempRooms: false },
      { name: 'Regulars', tempRooms: false },
    ],
    theme: {
      base: 'midnight',
      colors: {
        accent: '#22C55E',
        background: '#000000',
        panel: '#111111',
        surface: '#222222',
        text: '#FFFFFF',
      },
      dim: 40,
      sections: { VOICE: '#38BDF8' },
      fonts: {},
    },
  };
  const { container } = render(<TemplatePreview template={template} />);
  expect(screen.getByText('For a group that plays together')).toBeTruthy();
  const sections = [...container.querySelectorAll('.template-channels > div')].map(
    (section) => section.textContent,
  );
  expect(sections).toEqual(['GENERAL general clips', 'VOICE Lobby']);
  expect(screen.getByText('Mods, Regulars')).toBeTruthy();
  expect(container.querySelectorAll('.template-swatches i')).toHaveLength(5);
});

test('settings topics: each child of the pane belongs to the section above it, and search finds text in hidden ones', async () => {
  const { sectionsOfChildren, searchSettings } = await import('./settingsHome');
  const pane = document.createElement('div');
  pane.innerHTML = `
    <div data-settings-keep="">Home screen with Appearance in it</div>
    <div id="banner">No banner yet</div>
    <label id="name">Display name</label>
    <h3 id="look">Appearance</h3>
    <label id="motion">Reduce motion</label>
    <section id="sounds"><h3>Notification sounds</h3><label>Ringtone for calls</label></section>
    <p id="after">Desktop notifications</p>`;
  const element = (id: string) => pane.querySelector<HTMLElement>(`#${id}`)!;
  const icon = (() => null) as never;
  const sections = [
    { label: 'Profile', group: 'Account', icon, element: element('banner') },
    { label: 'Appearance', group: 'Look & feel', icon, element: element('look') },
    {
      label: 'Sounds & notifications',
      group: 'Notifications',
      icon,
      element: pane.querySelector('#sounds h3')! as HTMLElement,
    },
  ];
  const owners = sectionsOfChildren(pane, sections);
  expect([...owners].map(([child, owner]) => `${child.id}:${owner}`)).toEqual([
    'banner:0',
    'name:0',
    'look:1',
    'motion:1',
    'sounds:2',
    'after:2',
  ]);
  expect(
    searchSettings(pane, sections, 'motion').map((result) => [result.section.label, result.line]),
  ).toEqual([['Appearance', 'Reduce motion']]);
  // The home screen's own text isn't searched; a section name matches too.
  expect(searchSettings(pane, sections, 'notifications').map((result) => result.section.label)).toEqual([
    'Sounds & notifications',
  ]);
  expect(searchSettings(pane, sections, 'x')).toEqual([]);
});

test('settings topic chips: the section being read is the last heading that reached the top, or the last one at the end', async () => {
  const { sectionInView } = await import('./settingsHome');
  const pane = document.createElement('div');
  const at = (top: number) => {
    const element = document.createElement('h3');
    element.getBoundingClientRect = () => ({ top }) as DOMRect;
    return { label: String(top), group: 'Help', icon: (() => null) as never, element };
  };
  pane.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
  const size = (scrollTop: number, clientHeight: number, scrollHeight: number) =>
    Object.defineProperties(pane, {
      scrollTop: { value: scrollTop, configurable: true },
      clientHeight: { value: clientHeight, configurable: true },
      scrollHeight: { value: scrollHeight, configurable: true },
    });
  size(0, 500, 500);
  // Nothing has scrolled: the first section, even on a page too short to scroll.
  expect(sectionInView(pane, [at(100), at(300), at(450)])).toBe(0);
  size(300, 500, 2000);
  expect(sectionInView(pane, [at(-200), at(118), at(400)])).toBe(1);
  // Above every heading still counts as the first section.
  expect(sectionInView(pane, [at(200), at(400)])).toBe(0);
  size(1500, 500, 2000);
  expect(sectionInView(pane, [at(-900), at(-100), at(420)])).toBe(2);
});

test('0.67.2 quick settings: a switch is known by its own words, and four is the most', async () => {
  const { quickAfter, switchLabel, QUICK_DEFAULT, QUICK_MAX } = await import('./settingsHome');
  const row = document.createElement('label');
  row.innerHTML = '<input type="checkbox" />  High contrast\n  (brighter text) <small>Easier to read</small>';
  expect(switchLabel(row)).toBe('High contrast (brighter text)');
  expect(QUICK_DEFAULT).toHaveLength(QUICK_MAX);
  // Full: nothing is added; taking one off always works, and then there's room.
  expect(quickAfter(QUICK_DEFAULT, 'High contrast')).toBeNull();
  const three = quickAfter(QUICK_DEFAULT, 'Reduce motion')!;
  expect(three).toEqual(['Do not disturb', 'Desktop notifications', 'Push-to-talk']);
  expect(quickAfter(three, 'High contrast')).toEqual([...three, 'High contrast']);
});

test('0.67.2 quick settings: a dragged tile takes the place of the one it is over', async () => {
  const { quickMoved } = await import('./settingsHome');
  const list = ['a', 'b', 'c', 'd'];
  expect(quickMoved(list, 'a', 'c')).toEqual(['b', 'c', 'a', 'd']);
  expect(quickMoved(list, 'd', 'a')).toEqual(['d', 'a', 'b', 'c']);
  // Nothing to move: the very same list, so nothing is saved or redrawn.
  expect(quickMoved(list, 'b', 'b')).toBe(list);
  expect(quickMoved(list, 'x', 'a')).toBe(list);
});

test('0.80.1: a change that stops being one before its save leaves no "Saving…" behind', async () => {
  vi.useFakeTimers();
  const { useAutosave } = await import('./settingsHome');
  const save = vi.fn(async () => null as string | null);
  const props = {
    open: true,
    dirty: false,
    saving: false,
    draftKey: 'a',
    save,
    discard: vi.fn(),
    close: vi.fn(),
  };
  const { result, rerender } = renderHook((value: typeof props) => useAutosave(value), {
    initialProps: props,
  });

  // Switched on and back off before the pause ends: nothing to save, and the note goes back to how it was.
  rerender({ ...props, dirty: true, draftKey: 'b' });
  expect(result.current.state.state).toBe('waiting');
  rerender({ ...props, dirty: false, draftKey: 'a' });
  expect(result.current.state.state).toBe('idle');

  // A section that reports its save a render late (Settings → This PC under load) shows "Saved", not "Saving…".
  rerender({ ...props, dirty: true, draftKey: 'c' });
  act(() => vi.advanceTimersByTime(1200));
  await act(async () => {});
  expect(result.current.state.state).toBe('saved');
  rerender({ ...props, dirty: true, draftKey: 'c', saving: true });
  rerender({ ...props, dirty: true, draftKey: 'c' });
  expect(result.current.state.state).toBe('waiting');
  rerender({ ...props, dirty: false, draftKey: 'c' });
  expect(result.current.state.state).toBe('saved');
  act(() => vi.advanceTimersByTime(1200));
  expect(save).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test('settings save as you go: after a pause, not again after a refusal until something changes, and before closing', async () => {
  vi.useFakeTimers();
  const { useAutosave } = await import('./settingsHome');
  const save = vi.fn(async () => null as string | null);
  const discard = vi.fn();
  const close = vi.fn();
  const props = { open: true, dirty: false, saving: false, draftKey: 'a', save, discard, close };
  const { result, rerender } = renderHook((value: typeof props) => useAutosave(value), {
    initialProps: props,
  });
  const flush = () => act(async () => {});

  // A change waits; another change starts the wait again; then it saves once.
  rerender({ ...props, dirty: true, draftKey: 'b' });
  expect(result.current.state.state).toBe('waiting');
  act(() => vi.advanceTimersByTime(1000));
  rerender({ ...props, dirty: true, draftKey: 'c' });
  act(() => vi.advanceTimersByTime(1000));
  expect(save).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(300));
  await flush();
  expect(save).toHaveBeenCalledTimes(1);
  expect(result.current.state.state).toBe('saved');

  // Undo before it saves takes it back and saves nothing.
  rerender({ ...props, dirty: true, draftKey: 'd' });
  act(() => result.current.undo());
  expect(discard).toHaveBeenCalledTimes(1);
  rerender({ ...props, dirty: false, draftKey: 'c' });
  act(() => vi.advanceTimersByTime(5000));
  expect(save).toHaveBeenCalledTimes(1);

  // A refusal is shown and not retried for the same change.
  save.mockResolvedValueOnce('ICE servers must be valid JSON.');
  rerender({ ...props, dirty: true, draftKey: 'bad' });
  act(() => vi.advanceTimersByTime(1200));
  await flush();
  expect(result.current.state).toEqual({ state: 'failed', error: 'ICE servers must be valid JSON.' });
  rerender({ ...props, dirty: true, draftKey: 'bad', saving: true });
  rerender({ ...props, dirty: true, draftKey: 'bad' });
  act(() => vi.advanceTimersByTime(5000));
  expect(save).toHaveBeenCalledTimes(2);

  // Closing with a change saves it at once, then closes.
  rerender({ ...props, dirty: true, draftKey: 'good' });
  act(() => result.current.close());
  await flush();
  expect(save).toHaveBeenCalledTimes(3);
  expect(close).not.toHaveBeenCalled();
  rerender({ ...props, dirty: false, draftKey: 'good' });
  expect(close).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});
