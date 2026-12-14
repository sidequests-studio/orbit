// 0.81 (Day 1, gap day): which role colour a name takes, and how the member list groups people by role.
import { describe, expect, test } from 'vitest';
import type { ServerRole, User } from '../shared/types';
import { memberSections, nameColor, roleColorStyle } from './roleLook';

const role = (id: string, position: number, extra: Partial<ServerRole> = {}): ServerRole => ({
  id,
  serverId: 's',
  name: id,
  position,
  memberIds: [],
  ...extra,
});
const person = (id: string) => ({ id }) as User;

describe('nameColor', () => {
  test('the highest role with a colour wins (the top of the list), skipping roles without one', () => {
    const roles = [
      role('Members', 2, { color: 'green', memberIds: ['amy', 'bo'] }),
      role('Mods', 0, { color: 'red', memberIds: ['amy'] }),
      role('Plain', 1, { color: null, memberIds: ['bo'] }),
    ];
    expect(nameColor(roles, 'amy')).toBe('red');
    expect(nameColor(roles, 'bo')).toBe('green');
    expect(nameColor(roles, 'cy')).toBeNull();
    expect(nameColor([], 'amy')).toBeNull();
  });

  test('roles at the same position go by name', () => {
    const roles = [
      role('Zed', 1, { color: 'blue', memberIds: ['amy'] }),
      role('Ace', 1, { color: 'pink', memberIds: ['amy'] }),
    ];
    expect(nameColor(roles, 'amy')).toBe('pink');
  });

  test('the style uses the theme shade, and nothing for no colour or an unknown name', () => {
    expect(roleColorStyle('teal')).toEqual({ color: 'var(--role-teal)' });
    expect(roleColorStyle(null)).toBeUndefined();
    expect(roleColorStyle('chartreuse' as never)).toBeUndefined();
  });
});

describe('memberSections', () => {
  const [amy, bo, cy, dee, eve] = ['amy', 'bo', 'cy', 'dee', 'eve'].map(person);

  test('hoisted roles by rank with their online members, then the rest online, then offline', () => {
    const roles = [
      role('Helpers', 1, { hoist: true, memberIds: ['bo', 'cy', 'eve'] }),
      role('Admins', 0, { hoist: true, memberIds: ['amy', 'bo'] }),
      role('Quiet', 2, { hoist: false, memberIds: ['dee'] }),
    ];
    const sections = memberSections([amy, bo, cy, dee], [eve], roles);
    expect(sections.map((section) => [section.label, section.users.map((user) => user.id)])).toEqual([
      ['ADMINS', ['amy', 'bo']], // bo shows once, in the higher role
      ['HELPERS', ['cy']], // eve is offline, so not here
      ['ONLINE', ['dee']],
      ['OFFLINE', ['eve']],
    ]);
    expect(sections.map((section) => section.online)).toEqual([true, true, true, false]);
  });

  test('a hoisted role nobody online has is left out; without hoisted roles it is just online and offline', () => {
    const roles = [role('Ghosts', 0, { hoist: true, memberIds: ['eve'] })];
    expect(memberSections([amy], [eve], roles).map((section) => section.label)).toEqual([
      'ONLINE',
      'OFFLINE',
    ]);
    expect(memberSections([], [], []).map((section) => section.users.length)).toEqual([0, 0]);
  });
});
