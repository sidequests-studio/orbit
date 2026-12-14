// 0.81 (Day 1, gap day): how roles show, like Discord — a member's name takes the colour of their highest role that
// has one, and the member list gives each "Show members separately" role its own section.
import { createContext, type CSSProperties } from 'react';
import { ROLE_COLORS, type RoleColor } from '../shared/roleColors';
import type { ServerRole, User } from '../shared/types';

/** The roles of the server whose channel is open (none in direct and group chats). */
export const ServerRolesContext = createContext<ServerRole[]>([]);

/** Highest first: the top of Server settings → Roles (the smallest display order). */
export const byRank = (a: ServerRole, b: ServerRole): number =>
  a.position - b.position || a.name.localeCompare(b.name);

/** The colour of this person's highest role that has one, or null. */
export function nameColor(roles: ServerRole[], userId: string): RoleColor | null {
  return [...roles].sort(byRank).find((role) => role.color && role.memberIds.includes(userId))?.color ?? null;
}

/** Text in a role colour, as the current theme shades it (`--role-<name>` in skin.css). */
export function roleColorStyle(color: RoleColor | null | undefined): CSSProperties | undefined {
  return color && ROLE_COLORS.includes(color) ? { color: `var(--role-${color})` } : undefined;
}

export type MemberSection = { key: string; label: string; online: boolean; users: User[] };
/**
 * The member list: a section per "Show members separately" role, highest first, with its online members (each in
 * their highest such role; empty ones left out), then everyone else online, then everyone offline.
 */
export function memberSections(online: User[], offline: User[], roles: ServerRole[]): MemberSection[] {
  const hoisted = roles.filter((role) => role.hoist).sort(byRank);
  const placed = new Map<string, User[]>();
  const rest: User[] = [];
  for (const user of online) {
    const role = hoisted.find((entry) => entry.memberIds.includes(user.id));
    if (role) placed.set(role.id, [...(placed.get(role.id) ?? []), user]);
    else rest.push(user);
  }
  return [
    ...hoisted.flatMap((role) => {
      const users = placed.get(role.id);
      return users ? [{ key: role.id, label: role.name.toUpperCase(), online: true, users }] : [];
    }),
    { key: 'online', label: 'ONLINE', online: true, users: rest },
    { key: 'offline', label: 'OFFLINE', online: false, users: offline },
  ];
}
