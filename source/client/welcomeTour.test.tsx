// @vitest-environment jsdom
// 0.65.1: the welcome tour — pages, Back / Next, the arrow keys, the dots, Skip all, and the first steps at the end.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { User } from '../shared/types';
import { AppWelcome, shouldWelcome } from './AppWelcome';

afterEach(() => {
  cleanup();
  localStorage.clear();
});
const me = { id: 'u1', displayName: 'Amy', createdAt: Date.now() } as User;
const mount = () => {
  const props = { onClose: vi.fn(), onMessage: vi.fn(), onServer: vi.fn(), onSettings: vi.fn() };
  render(<AppWelcome me={me} {...props} />);
  return props;
};
const heading = () => screen.getByRole('heading', { level: 3 }).textContent;

test('Next, Back, the arrow keys and the dots move between pages', () => {
  mount();
  expect(screen.getByRole('dialog', { name: 'Welcome to Orbit, Amy!' })).toBeTruthy();
  expect(heading()).toBe('What Orbit is');
  expect((screen.getByRole('button', { name: /Back/ }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: /Next/ }));
  expect(heading()).toBe('Chats and friends');
  fireEvent.keyDown(window, { key: 'ArrowRight' });
  expect(heading()).toBe('Writing messages');
  fireEvent.keyDown(window, { key: 'ArrowLeft' });
  fireEvent.click(screen.getByRole('button', { name: /Back/ }));
  expect(heading()).toBe('What Orbit is');
  fireEvent.click(screen.getByRole('tab', { name: /Calls/ }));
  expect(heading()).toBe('Calls');
  expect(screen.getByText(/5 of 9/)).toBeTruthy();
});

test('the last page has the first steps and Let’s go; every way out remembers the tour was seen', () => {
  const props = mount();
  expect(shouldWelcome(me)).toBe(true);
  fireEvent.click(screen.getByRole('tab', { name: /You’re all set/ }));
  expect(screen.queryByRole('button', { name: 'Skip all' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /Join or make a server/ }));
  expect(props.onClose).toHaveBeenCalled();
  expect(props.onServer).toHaveBeenCalled();
  expect(shouldWelcome(me)).toBe(false);
});

test('Skip all closes it at once, and a page button opens the right settings', () => {
  let props = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Skip all' }));
  expect(props.onClose).toHaveBeenCalledTimes(1);
  cleanup();
  props = mount();
  fireEvent.click(screen.getByRole('tab', { name: /Make it yours/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Pick your titles' }));
  expect(props.onSettings).toHaveBeenCalledWith('Badges');
});
