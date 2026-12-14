// @vitest-environment jsdom
// 0.81 (release): server stickers — the picker's section under the server's name sends one; a sticker in a message
// shows the picture, or "Sticker removed"; Server settings → Stickers is for owners and admins on hosts with it.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { stickerToken } from '../shared/serverStickers';
import type { Server } from '../shared/types';

const remove = vi.fn(async () => ({}));
vi.mock('./api', () => ({
  post: vi.fn(async () => ({})),
  remove: (...args: unknown[]) => remove(...(args as [])),
}));
vi.mock('./overlays', () => ({ confirmAction: vi.fn(async () => true) }));
import {
  ServerStickerPicker,
  ServerStickerSettings,
  ServerStickerView,
  StickerServerContext,
} from './serverStickers';
import { spoilerSafePreview } from './SafeMarkdown';
import { FeaturesContext } from './workspace/shared';

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const party = { id: '0123456789abcdef', name: 'party', url: '/api/server-stickers/0123456789abcdef' };
const server = {
  id: 's1',
  name: 'Club',
  role: 'owner',
  stickers: [party],
  channels: [],
  roles: [],
} as unknown as Server;

test('the picker shows the server’s stickers under its name, and a click sends one', () => {
  const onPick = vi.fn();
  render(<ServerStickerPicker server={server} onPick={onPick} />);
  expect(screen.getByRole('region', { name: 'Club stickers' })).toBeTruthy();
  expect(screen.getByText('Club')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Send party' }));
  expect(onPick).toHaveBeenCalledWith(stickerToken(party.id));
  cleanup();
  const empty = render(<ServerStickerPicker server={{ ...server, stickers: [] }} onPick={onPick} />);
  expect(empty.container.textContent).toBe('');
});

test('a sticker in a message: the picture while the server has it, then “Sticker removed”', () => {
  const view = render(
    <StickerServerContext.Provider value={server}>
      <ServerStickerView id={party.id} />
    </StickerServerContext.Provider>,
  );
  const picture = screen.getByRole('img', { name: 'Sticker: party' });
  expect(picture.getAttribute('src')).toBe(party.url);
  view.rerender(
    <StickerServerContext.Provider value={{ ...server, stickers: undefined }}>
      <ServerStickerView id={party.id} />
    </StickerServerContext.Provider>,
  );
  expect(screen.getByText('Sticker removed')).toBeTruthy();
  // Previews (replies, notifications) say "Sticker", never the reference.
  expect(spoilerSafePreview(stickerToken(party.id))).toBe('Sticker');
});

test('Server settings → Stickers: owners and admins on hosts with it; removing asks first', async () => {
  const settings = (features: string[], role: string) =>
    render(
      <FeaturesContext.Provider value={features}>
        <ServerStickerSettings server={{ ...server, role } as Server} onChanged={() => {}} />
      </FeaturesContext.Provider>,
    );
  settings([], 'owner');
  expect(screen.queryByRole('region', { name: 'Stickers' })).toBeNull();
  cleanup();
  settings(['server-stickers'], 'member');
  expect(screen.queryByRole('region', { name: 'Stickers' })).toBeNull();
  cleanup();
  settings(['server-stickers'], 'admin');
  expect(screen.getByRole('region', { name: 'Stickers' })).toBeTruthy();
  expect(screen.getByText('party')).toBeTruthy();
  expect((screen.getByRole('button', { name: 'Add sticker' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Remove party' }));
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(`/servers/s1/stickers/${party.id}`));
});
