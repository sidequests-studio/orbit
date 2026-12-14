// Feedback 3: pins and reactions change on screen at once; the server's answer replaces the guess.
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import type { Message, Reaction } from '../shared/types';
import { post } from './api';

type Page = { messages?: Message[]; cacheRows?: Message[]; root?: Message };

/** Applies a change to a message wherever it sits in the loaded chat and thread pages. */
export function patchCachedMessage(
  queryClient: QueryClient,
  id: string,
  change: (message: Message) => Message,
) {
  const rows = (list?: Message[]) =>
    Array.isArray(list) ? list.map((message) => (message.id === id ? change(message) : message)) : list;
  for (const queryKey of [['messages'], ['threads']])
    queryClient.setQueriesData<InfiniteData<Page>>({ queryKey }, (data) => {
      if (!data || !Array.isArray(data.pages)) return data;
      return {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          ...(page.messages ? { messages: rows(page.messages) } : {}),
          ...(page.cacheRows ? { cacheRows: rows(page.cacheRows) } : {}),
          ...(page.root?.id === id ? { root: change(page.root) } : {}),
        })),
      };
    });
}

/** Reactions just toggled by you, so only those buttons play the pop animation. */
const popped = new Map<string, number>();
export const reactionPopped = (messageId: string, emoji: string) =>
  Date.now() - (popped.get(`${messageId}:${emoji}`) ?? 0) < 700;

export function toggledReactions(reactions: Reaction[], emoji: string, userId: string): Reaction[] {
  const found = reactions.find((reaction) => reaction.emoji === emoji);
  if (found?.mine)
    return found.count > 1
      ? reactions.map((reaction) =>
          reaction.emoji === emoji
            ? {
                ...reaction,
                count: reaction.count - 1,
                mine: false,
                userIds: reaction.userIds?.filter((id) => id !== userId),
              }
            : reaction,
        )
      : reactions.filter((reaction) => reaction.emoji !== emoji);
  if (found)
    return reactions.map((reaction) =>
      reaction.emoji === emoji
        ? {
            ...reaction,
            count: reaction.count + 1,
            mine: true,
            userIds: reaction.userIds ? [...reaction.userIds, userId] : reaction.userIds,
          }
        : reaction,
    );
  return [...reactions, { emoji, count: 1, mine: true, userIds: [userId] }];
}

/** Toggles your reaction at once; puts it back if the server says no. */
export async function toggleReaction(
  queryClient: QueryClient,
  message: Message,
  emoji: string,
  userId: string,
  onError: (text: string) => void,
) {
  const before = message.reactions;
  popped.set(`${message.id}:${emoji}`, Date.now());
  patchCachedMessage(queryClient, message.id, (current) => ({
    ...current,
    reactions: toggledReactions(current.reactions, emoji, userId),
  }));
  try {
    const saved = await post<Message>(`/messages/${message.id}/reactions`, { emoji });
    if (saved?.id === message.id) patchCachedMessage(queryClient, message.id, () => saved);
  } catch (error) {
    patchCachedMessage(queryClient, message.id, (current) => ({ ...current, reactions: before }));
    onError(error instanceof Error ? error.message : 'Could not update the reaction.');
  }
}

/** Pins or unpins at once; puts it back if the server says no. */
export async function togglePin(queryClient: QueryClient, message: Message, onError: (text: string) => void) {
  patchCachedMessage(queryClient, message.id, (current) => ({ ...current, pinned: !message.pinned }));
  try {
    const saved = await post<Message>(`/messages/${message.id}/pin`, {});
    if (saved?.id === message.id) patchCachedMessage(queryClient, message.id, () => saved);
    return true;
  } catch (error) {
    patchCachedMessage(queryClient, message.id, (current) => ({ ...current, pinned: message.pinned }));
    onError(error instanceof Error ? error.message : 'Could not change the pin.');
    return false;
  }
}
