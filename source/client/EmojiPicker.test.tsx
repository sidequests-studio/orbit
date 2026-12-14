// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import source from '../public/emoji-catalog.json';
import { EmojiPicker } from './EmojiPicker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('emoji search supports keyboard insertion and explicit skin-tone searches', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => source })),
  );
  const onPick = vi.fn();
  const user = userEvent.setup();
  render(<EmojiPicker onPick={onPick} />);
  await waitFor(() => expect(screen.queryByText('Loading the full catalog…')).toBeNull());
  const input = screen.getByLabelText('Search emoji');
  await user.type(input, 'elephant');
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Insert elephant emoji' }));
  await user.keyboard('{Enter}');
  expect(onPick).toHaveBeenCalledWith('🐘');
  await user.clear(input);
  await user.type(input, 'handshake medium skin tone');
  expect((screen.getByLabelText('Emoji skin tone') as HTMLSelectElement).value).toBe('all');
  expect(screen.getByRole('button', { name: 'Insert handshake: medium skin tone emoji' })).toBeTruthy();
});

test('loading more choices focuses the first new choice and categories filter the full catalog', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => source })),
  );
  render(<EmojiPicker onPick={vi.fn()} />);
  await waitFor(() => expect(screen.queryByText('Loading the full catalog…')).toBeNull());
  const choices = screen.getByRole('group', { name: 'Emoji choices' });
  expect(choices.querySelectorAll('button').length).toBe(96);
  fireEvent.click(screen.getByRole('button', { name: 'Show more emoji' }));
  expect(choices.querySelectorAll('button').length).toBe(192);
  expect(document.activeElement).toBe(choices.querySelectorAll('button')[96]);
  fireEvent.change(screen.getByLabelText('Emoji category'), { target: { value: 'Flags' } });
  fireEvent.change(screen.getByLabelText('Search emoji'), { target: { value: 'Jordan' } });
  expect(screen.getByRole('button', { name: 'Insert flag: Jordan emoji' })).toBeTruthy();
});
