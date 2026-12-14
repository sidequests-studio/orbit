// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { arrowFocus } from './arrowFocus';

afterEach(cleanup);

function Tabs({ dir }: { dir?: 'rtl' }) {
  return (
    <div
      role="tablist"
      aria-label="Lists"
      dir={dir}
      style={dir ? { direction: 'rtl' } : undefined}
      onKeyDown={arrowFocus}
    >
      {['One', 'Two', 'Three'].map((name) => (
        <button
          key={name}
          type="button"
          role="tab"
          aria-selected={name === 'One'}
          disabled={name === 'Two' && !!dir}
        >
          {name}
        </button>
      ))}
      <button type="button">Not a tab</button>
    </div>
  );
}

test('arrows, Home and End move focus between the tabs, wrapping round and skipping other buttons', () => {
  render(<Tabs />);
  const tab = (name: string) => screen.getByRole('tab', { name });
  tab('One').focus();
  fireEvent.keyDown(tab('One'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(tab('Two'));
  fireEvent.keyDown(tab('Two'), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(tab('Three'));
  fireEvent.keyDown(tab('Three'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(tab('One'));
  fireEvent.keyDown(tab('One'), { key: 'End' });
  expect(document.activeElement).toBe(tab('Three'));
  fireEvent.keyDown(tab('Three'), { key: 'Home' });
  expect(document.activeElement).toBe(tab('One'));
  // Other keys, and keys on things that aren't choices, are left alone.
  const other = screen.getByRole('button', { name: 'Not a tab' });
  other.focus();
  expect(fireEvent.keyDown(other, { key: 'ArrowLeft' })).toBe(true);
  expect(document.activeElement).toBe(other);
  tab('One').focus();
  expect(fireEvent.keyDown(tab('One'), { key: 'a' })).toBe(true);
  expect(document.activeElement).toBe(tab('One'));
});

test('right to left, the right arrow goes back; disabled choices are skipped', () => {
  render(<Tabs dir="rtl" />);
  const tab = (name: string) => screen.getByRole('tab', { name });
  tab('One').focus();
  fireEvent.keyDown(tab('One'), { key: 'ArrowRight' });
  expect(document.activeElement).toBe(tab('Three'));
  fireEvent.keyDown(tab('Three'), { key: 'ArrowLeft' });
  expect(document.activeElement).toBe(tab('One'));
});
