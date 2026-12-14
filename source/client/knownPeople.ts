// 1.0.1 (feedback: adding people "shouldn't show everyone connected to the server", only "after i typed out the full
// username"): pickers list your friends and the people you already chat with; anyone else only by their full username.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Bootstrap, FriendList, User } from '../shared/types';
import { api } from './api';

/** Your friends' ids, from the list the Friends page loads (empty on hosts without friends). */
export function useFriendIds(): ReadonlySet<string> {
  const { data } = useQuery({
    queryKey: ['friends'],
    queryFn: () => api<FriendList>('/friends'),
    retry: false,
    staleTime: 60_000,
  });
  return useMemo(() => new Set((data?.friends ?? []).map((entry) => entry.userId)), [data]);
}

/** A username as typed: "@Sam " finds sam. */
export const typedUsername = (text: string) => text.trim().replace(/^@/, '').toLowerCase();

/** The people a picker may show: your friends, the people in your chats, and whoever's full username was typed. */
export function knownPeople(
  data: Pick<Bootstrap, 'me' | 'users' | 'conversations'>,
  friendIds: ReadonlySet<string> | undefined,
  typed = '',
): User[] {
  const known = new Set(friendIds);
  for (const conversation of data.conversations)
    for (const member of conversation.members) known.add(member.id);
  const username = typedUsername(typed);
  return data.users.filter(
    (user) =>
      user.id !== data.me.id &&
      (known.has(user.id) || (!!username && user.username.toLowerCase() === username)),
  );
}
