// @vitest-environment jsdom
// 0.81 (release): the age-restricted channel warning, a voice channel's "3/5", its settings, and a bot's post in the
// chat (the bot's name, React and Reply, never the owner it's stored under).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Channel, Message, User } from '../shared/types';

const put = vi.fn(async (_path: string, body: unknown) => body);
vi.mock('./api', async (original) => ({
  ...(await original<object>()),
  put: (path: string, body: unknown) => put(path, body),
}));
const confirmAction = vi.fn(async (_options: object) => true);
vi.mock('./overlays', async (original) => ({
  ...(await original<object>()),
  confirmAction: (options: object) => confirmAction(options),
}));
import { AgeGate, ChannelRuleSettings, confirmAgeGate, VoiceCount } from './channelRules';
import { useUI } from './store';
import { MessageRow } from './workspace/messageCard';
import { FeaturesContext } from './workspace/shared';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test('an age-restricted channel warns first; Continue opens it and is remembered on this device', () => {
  const view = render(
    <AgeGate channel={{ id: 'c1', ageRestricted: true }}>
      <p>The messages</p>
    </AgeGate>,
  );
  expect(screen.getByText('This channel may have adult content.')).toBeTruthy();
  expect(screen.queryByText('The messages')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect(screen.getByText('The messages')).toBeTruthy();
  view.unmount();
  // Next time (and in a channel without the rule) it opens straight away.
  render(
    <AgeGate channel={{ id: 'c1', ageRestricted: true }}>
      <p>Again</p>
    </AgeGate>,
  );
  expect(screen.getByText('Again')).toBeTruthy();
  render(
    <AgeGate channel={{ id: 'c2' }}>
      <p>Ordinary</p>
    </AgeGate>,
  );
  expect(screen.getByText('Ordinary')).toBeTruthy();
});

test('Go back returns to what was open before', () => {
  useUI.getState().select({ type: 'conversation', id: 'chat-1' });
  const before = render(
    <AgeGate>
      <p>A chat</p>
    </AgeGate>,
  );
  before.unmount();
  useUI.getState().select({ type: 'channel', id: 'c3' });
  render(
    <AgeGate channel={{ id: 'c3', ageRestricted: true }}>
      <p>Hidden</p>
    </AgeGate>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
  expect(useUI.getState().selection).toEqual({ type: 'conversation', id: 'chat-1' });
  expect(screen.queryByText('Hidden')).toBeNull();
});

test('joining an age-restricted voice channel asks once (Continue / Go back)', async () => {
  expect(await confirmAgeGate({ id: 'v1' })).toBe(true);
  expect(confirmAction).not.toHaveBeenCalled();
  confirmAction.mockResolvedValueOnce(false);
  expect(await confirmAgeGate({ id: 'v1', ageRestricted: true })).toBe(false);
  expect(confirmAction).toHaveBeenCalledWith(
    expect.objectContaining({
      body: 'This channel may have adult content.',
      confirmLabel: 'Continue',
      cancelLabel: 'Go back',
    }),
  );
  expect(await confirmAgeGate({ id: 'v1', ageRestricted: true })).toBe(true);
  expect(await confirmAgeGate({ id: 'v1', ageRestricted: true })).toBe(true);
  expect(confirmAction).toHaveBeenCalledTimes(2);
});

test('a voice channel with a user limit shows "3/5"', () => {
  const view = render(<VoiceCount count={3} limit={5} />);
  expect(screen.getByLabelText('3 of 5 people').textContent).toBe('3/5');
  expect(screen.getByLabelText('3 of 5 people').hasAttribute('data-full')).toBe(false);
  view.rerender(<VoiceCount count={5} limit={5} />);
  expect(screen.getByText('5/5').hasAttribute('data-full')).toBe(true);
  view.rerender(<VoiceCount count={3} />);
  expect(view.container.textContent).toBe('');
});

test('Channel settings: Age-restricted and User limit, only on hosts that have them', async () => {
  const voice = { id: 'v1', type: 'voice', name: 'talk' } as Channel;
  const settings = (features: string[], channel = voice) =>
    render(
      <FeaturesContext.Provider value={features}>
        <ChannelRuleSettings channel={channel} onChanged={() => {}} notify={() => {}} />
      </FeaturesContext.Provider>,
    );
  settings([]);
  expect(screen.queryByText('Age-restricted (18+)')).toBeNull();
  cleanup();
  settings(['age-restricted', 'voice-limits'], { ...voice, type: 'text' });
  expect(screen.getByText('Age-restricted (18+)')).toBeTruthy();
  expect(screen.queryByText('USER LIMIT')).toBeNull();
  cleanup();
  settings(['age-restricted', 'voice-limits']);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: '5' } });
  await vi.waitFor(() =>
    expect(put).toHaveBeenCalledWith('/channels/v1/rules', { ageRestricted: false, userLimit: 5 }),
  );
  await vi.waitFor(() => expect((screen.getByRole('checkbox') as HTMLInputElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole('checkbox'));
  await vi.waitFor(() =>
    expect(put).toHaveBeenLastCalledWith('/channels/v1/rules', { ageRestricted: true, userLimit: 5 }),
  );
});

const owner = { id: 'u-owner', displayName: 'Olive the owner', username: 'olive' } as User;
const botPost = {
  id: 'm1',
  scopeType: 'channel',
  scopeId: 'c1',
  author: owner,
  body: 'Welcome @amy!',
  mentions: [],
  replyTo: null,
  threadRootId: null,
  threadReplyCount: 0,
  forwardedFrom: null,
  createdAt: Date.now(),
  editedAt: null,
  deletedAt: null,
  pinned: false,
  attachments: [],
  reactions: [],
  delivery: null,
  clientNonce: null,
  bot: { id: 'b1', name: 'Greeter' },
} as Message;
const row = (message: Message, handlers: Partial<Parameters<typeof MessageRow>[0]> = {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MessageRow
        message={message}
        me={owner}
        users={[owner]}
        onSelectChannel={() => {}}
        onReply={() => {}}
        onEdit={() => {}}
        onForward={() => {}}
        onAction={() => {}}
        {...handlers}
      />
    </QueryClientProvider>,
  );

test('a bot’s post shows the bot — not the owner it’s stored under — and can be reacted and replied to, never edited', () => {
  const onReply = vi.fn();
  const onAction = vi.fn();
  const view = row(botPost, { onReply, onAction });
  expect(screen.getByText('Greeter')).toBeTruthy();
  expect(screen.getByText('BOT')).toBeTruthy();
  expect(screen.getByText('Not end-to-end encrypted')).toBeTruthy();
  expect(view.container.textContent).not.toContain('Olive the owner');
  expect(screen.queryByRole('button', { name: /View profile/ })).toBeNull();
  // Even for the owner, with Shift held: React and Reply, no Edit.
  fireEvent.keyDown(window, { key: 'Shift', shiftKey: true });
  fireEvent.pointerEnter(view.container.querySelector('.message-row')!);
  fireEvent.click(screen.getByRole('button', { name: 'React' }));
  expect(onAction).toHaveBeenCalledWith('react');
  fireEvent.click(screen.getByRole('button', { name: 'Reply' }));
  expect(onReply).toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
});

test('a reply to a bot’s post shows the bot in its preview', () => {
  const amy = { ...owner, id: 'u-amy', displayName: 'Amy' };
  const reply = {
    ...botPost,
    id: 'm2',
    bot: undefined,
    body: 'Thanks!',
    replyTo: 'm1',
    author: amy,
  } as Message;
  const view = row(reply, {
    replied: { ...botPost, deleted: false, attachments: 0 },
  });
  const preview = view.container.querySelector('.reply-preview')!;
  expect(preview.textContent).toContain('Greeter');
  expect(preview.textContent).not.toContain('Olive the owner');
});

test('0.81.1 (security): a message that can’t be drawn shows a note in its place; the rest of the chat stays', () => {
  const props = {
    me: owner,
    users: [owner],
    onSelectChannel: () => {},
    onReply: () => {},
    onEdit: () => {},
    onForward: () => {},
    onAction: () => {},
  };
  // An encrypted message as an app before 0.81.1 kept it: its sealed preview's title an object (React can't draw it).
  const broken = {
    ...botPost,
    id: 'm-bad',
    bot: undefined,
    body: 'https://x.example',
    e2ee: 'e1.sealed',
    sealed: 'ok',
    sealedPreview: { url: 'https://x.example', title: { boom: 1 } },
  } as unknown as Message;
  const honest = { ...botPost, id: 'm-ok', bot: undefined, body: 'Still here' } as Message;
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MessageRow message={broken} {...props} />
      <MessageRow message={honest} {...props} />
    </QueryClientProvider>,
  );
  errors.mockRestore();
  expect(screen.getByText('This message can’t be shown.')).toBeTruthy();
  expect(screen.getByText('Still here')).toBeTruthy();
});
