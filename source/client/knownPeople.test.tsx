import { describe, expect, it } from 'vitest';
import type { Bootstrap, User } from '../shared/types';
import { knownPeople, typedUsername } from './knownPeople';

const person = (id: string, username: string) => ({ id, username, displayName: username }) as User;
const me = person('me', 'me');
const friend = person('f', 'robin');
const chatMate = person('c', 'alex');
const stranger = person('s', 'sam');
const data = {
  me,
  users: [me, friend, chatMate, stranger],
  conversations: [{ members: [me, chatMate] }],
} as unknown as Pick<Bootstrap, 'me' | 'users' | 'conversations'>;

describe('knownPeople', () => {
  it('lists friends and people you chat with, never everyone on the server', () => {
    expect(knownPeople(data, new Set(['f'])).map((user) => user.id)).toEqual(['f', 'c']);
  });

  it('shows a stranger only once their full username is typed', () => {
    expect(knownPeople(data, new Set(), 'sa').map((user) => user.id)).toEqual(['c']);
    expect(knownPeople(data, new Set(), ' @SAM ').map((user) => user.id)).toEqual(['c', 's']);
  });

  it('reads a typed username without the @ or spaces', () => {
    expect(typedUsername('  @Sam ')).toBe('sam');
  });
});
