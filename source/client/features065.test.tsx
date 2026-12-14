// @vitest-environment jsdom
// 0.65 Day 1: which badges show next to a name, and the drawing page.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { Server, User } from '../shared/types';
import { badgesOf } from './badges';
import { ImageMarkup } from './ImageMarkup';

afterEach(cleanup);

const amy = {
  id: 'amy',
  titles: ['gamer', 'not-a-title'],
  badges: [
    { id: 'b-elsewhere', name: 'Champion', emoji: '🏆', color: '#40C057', serverId: 's2', server: 'Arena' },
    { id: 'b-here', name: 'Founder', emoji: '👑', color: '#F59F00', serverId: 's1', server: 'Club' },
  ],
} as Pick<User, 'id' | 'titles' | 'badges'>;
const club = {
  id: 's1',
  name: 'Club',
  badges: [
    { id: 'b-here', name: 'Founder', emoji: '👑', color: '#F59F00', memberIds: ['amy'] },
    { id: 'b-mod', name: 'Helper', emoji: '🤝', color: '#228BE6', memberIds: ['amy'] },
    { id: 'b-other', name: 'Artist', emoji: '🎨', color: '#BE4BDB', memberIds: ['bo'] },
  ],
} as Server;

test('in a server: its badges first (once), then badges shown everywhere, then titles', () => {
  expect(badgesOf(amy, club).map((badge) => badge.name)).toEqual(['Founder', 'Helper', 'Champion', 'Gamer']);
});

test('outside a server: only badges shown everywhere and titles; unknown titles are skipped', () => {
  expect(badgesOf(amy, null).map((badge) => `${badge.emoji} ${badge.name}${badge.from ? ` · ${badge.from}` : ''}`)).toEqual([
    '🏆 Champion · Arena',
    '👑 Founder · Club',
    '🎮 Gamer',
  ]);
});

test('draw something: a blank page with pen, eraser and sizes, no picture tools', () => {
  render(<ImageMarkup drawing name="drawing.png" mime="image/png" onSave={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByText('Draw something')).toBeTruthy();
  expect(screen.getByRole('button', { name: /Pen/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: /Eraser/ })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Thick pen' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Blur/ })).toBeNull();
  expect(screen.queryByText('Filters')).toBeNull();
  // Nothing drawn yet, so there's nothing to add.
  expect((screen.getByRole('button', { name: 'Add to message' }) as HTMLButtonElement).disabled).toBe(true);
});
