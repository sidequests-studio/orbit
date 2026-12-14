// @vitest-environment jsdom
// The message menu's new pieces (idea C): a row of big buttons whose React one swaps to emoji,
// and named groups that open their own small menu beside the main one.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { User } from '../shared/types';
import { OverlayHost, openContextMenu, type MenuItem } from './overlays';

const me = { id: 'u1', username: 'me', displayName: 'Me' } as User;
const at = { clientX: 20, clientY: 20, preventDefault: () => undefined, stopPropagation: () => undefined };

test('React swaps the top row for emoji, a group opens beside the menu, empty groups stay hidden', () => {
  const pick = vi.fn();
  const everyEmoji = vi.fn();
  const forward = vi.fn();
  const items: (MenuItem | false)[] = [
    {
      type: 'tiles',
      tiles: [
        { label: 'Reply', icon: null, onSelect: vi.fn() },
        { label: 'React', icon: null, onSelect: everyEmoji, emoji: { choices: ['👍', '🔥'], onPick: pick } },
      ],
    },
    { type: 'group', label: 'Share', items: [{ label: 'Forward', onSelect: forward }] },
    { type: 'group', label: 'Save for later', items: [false] },
  ];
  render(
    <OverlayHost
      users={[]}
      me={me}
      presence={new Set()}
      onMessage={vi.fn()}
      onEditProfile={vi.fn()}
      userMenu={() => []}
    />,
  );

  act(() => openContextMenu(at, items));
  expect(screen.queryByRole('menuitem', { name: 'Save for later' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'React' }));
  expect(screen.queryByRole('menuitem', { name: 'Reply' })).toBeNull();
  fireEvent.click(screen.getByRole('menuitem', { name: 'React 🔥' }));
  expect(pick).toHaveBeenCalledWith('🔥');
  expect(everyEmoji).not.toHaveBeenCalled();
  expect(screen.queryByRole('menu')).toBeNull();

  act(() => openContextMenu(at, items));
  const share = screen.getByRole('menuitem', { name: 'Share' });
  fireEvent.click(share);
  expect(share.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('menu', { name: 'Share' })).toBeTruthy();
  fireEvent.click(screen.getByRole('menuitem', { name: 'Forward' }));
  expect(forward).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});
