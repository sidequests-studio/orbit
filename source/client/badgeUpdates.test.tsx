// 0.79: badges from live notices (client/badgeUpdates.ts). server/live-badges.test.ts checks them against the server.
import { expect, test } from 'vitest';
import type { Bootstrap } from '../shared/types';
import { isForYou, readCountsOf, withNewMessage, withReadCounts } from './badgeUpdates';

const startup = () =>
  ({
    me: { id: 'me' },
    users: [],
    conversations: [
      { id: 'dm', unread: 0, mentions: 0, lastMessageAt: 100, hidden: false },
      { id: 'hidden', unread: 0, mentions: 0, lastMessageAt: 50, hidden: true },
    ],
    servers: [
      {
        id: 's',
        channels: [
          { id: 'general', type: 'text', unread: 2, mentions: 0 },
          { id: 'lounge', type: 'voice', unread: 0, mentions: 0 },
        ],
      },
    ],
  }) as unknown as Bootstrap;
const chat = (data: Bootstrap | null, id = 'dm') => data!.conversations.find((entry) => entry.id === id)!;
const channel = (data: Bootstrap | null) => data!.servers[0].channels[0];

test('a message from someone else counts; a mention, @everyone or a reply to you counts as for you', () => {
  const plain = withNewMessage(
    startup(),
    { type: 'conversation', id: 'dm', authorId: 'amy', createdAt: 200 },
    'me',
  );
  expect(chat(plain)).toMatchObject({ unread: 1, mentions: 0, lastMessageAt: 200 });
  for (const extra of [{ mentionUserIds: ['me'] }, { everyone: true }, { replyToAuthorId: 'me' }])
    expect(
      channel(
        withNewMessage(
          startup(),
          { type: 'channel', id: 'general', authorId: 'amy', createdAt: 1, ...extra },
          'me',
        ),
      ),
    ).toMatchObject({ unread: 3, mentions: 1 });
  expect(isForYou({ type: 'channel', id: 'general', authorId: 'amy', replyToAuthorId: 'bob' }, 'me')).toBe(
    false,
  );
});

test('your own message only moves the chat up; an older time never moves it back; other chats stay as they were', () => {
  const input = startup();
  const mine = withNewMessage(
    input,
    { type: 'conversation', id: 'dm', authorId: 'me', createdAt: 300 },
    'me',
  );
  expect(chat(mine)).toMatchObject({ unread: 0, mentions: 0, lastMessageAt: 300 });
  expect(chat(mine, 'hidden')).toBe(chat(input, 'hidden'));
  const late = withNewMessage(
    startup(),
    { type: 'conversation', id: 'dm', authorId: 'amy', createdAt: 10 },
    'me',
  );
  expect(chat(late).lastMessageAt).toBe(100);
  const data = startup();
  expect(withNewMessage(data, { type: 'channel', id: 'general', authorId: 'me', createdAt: 1 }, 'me')).toBe(
    data,
  );
  // Only text channels have unread counts.
  expect(withNewMessage(data, { type: 'channel', id: 'lounge', authorId: 'amy', createdAt: 1 }, 'me')).toBe(
    data,
  );
});

test('only a reload can tell for an unknown or hidden chat, a call entry, or an older server', () => {
  const data = startup();
  expect(
    withNewMessage(data, { type: 'conversation', id: 'new', authorId: 'amy', createdAt: 1 }, 'me'),
  ).toBeNull();
  expect(
    withNewMessage(data, { type: 'conversation', id: 'hidden', authorId: 'amy', createdAt: 1 }, 'me'),
  ).toBeNull();
  expect(
    withNewMessage(data, { type: 'channel', id: 'elsewhere', authorId: 'amy', createdAt: 1 }, 'me'),
  ).toBeNull();
  expect(withNewMessage(data, { type: 'conversation', id: 'dm', createdAt: 1 }, 'me')).toBeNull();
  expect(withNewMessage(data, { type: 'conversation', id: 'dm', authorId: 'amy' }, 'me')).toBeNull();
});

test('a read sets the chat’s counts from the server; old read notices without counts mean a reload', () => {
  const counts = readCountsOf({ reason: 'read', type: 'channel', id: 'general', unread: 0, mentions: 0 });
  expect(counts).toEqual({ type: 'channel', id: 'general', unread: 0, mentions: 0 });
  expect(channel(withReadCounts(startup(), counts!))).toMatchObject({ unread: 0, mentions: 0 });
  expect(
    chat(withReadCounts(startup(), { type: 'conversation', id: 'dm', unread: 1, mentions: 1 })),
  ).toMatchObject({
    unread: 1,
    mentions: 1,
  });
  expect(withReadCounts(startup(), { type: 'conversation', id: 'new', unread: 0, mentions: 0 })).toBeNull();
  expect(readCountsOf({ reason: 'read' })).toBeNull();
  expect(readCountsOf(undefined)).toBeNull();
});
