// 0.78 (Day 2 item 14): split out of Workspace.tsx — helpers several workspace areas use (dates, voice members, drafts, contexts).
import { type Selection } from '../store';
import { type HistoryCursor, type HistoryWindow } from '../liveHistory';
import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { isDecoyId } from '../decoy';
import { api, patch, post, remove } from '../api';
import {
  type User,
  type VoiceMemberState,
  type Message,
  type MentionRef,
  type Server,
  type Bootstrap,
  type CustomEmoji,
} from '../../shared/types';
import { type StagedDraftAttachment } from '../drafts';
import { Video, MicOff, HeadphoneOff } from 'lucide-react';
import { createContext, type RefObject, useRef, useEffect, useContext } from 'react';
import { type MenuItem, confirmAction } from '../overlays';
import { canMarkRead } from '../desktop';
import { useMyEmoji, emojiToken } from '../customEmoji';
import { toggleReaction } from '../optimistic';
import { Modal } from '../ui/Modal';
import { EmojiPicker } from '../EmojiPicker';

// 0.54: one formatter each — building a new Intl.DateTimeFormat per message was the biggest cost of opening a chat.
export const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format;

/** 0.67.2: what a chat dragged out of the list carries (its id), so the pinned bar knows it's a chat. */
export const CHAT_DRAG = 'application/x-orbit-chat';

export const GROUP_WINDOW_MS = 5 * 60_000;

export const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format;

export const scopePath = (selection: NonNullable<Selection>) => `/messages/${selection.type}/${selection.id}`;

export const historySuffix = (cursor: HistoryCursor) =>
  cursor.kind === 'latest' ? '' : `?${cursor.kind}=${encodeURIComponent(cursor.id)}`;

/** Session-1 fix (#3): a chat starts loading when the pointer reaches it, so it's usually there on click.
 *  Same key and request as the message list's first page; a chat already loaded isn't asked for again. */
export function prefetchChat(queryClient: QueryClient, userId: string, selection: NonNullable<Selection>) {
  // 0.59 (#26): made-up chats behind the decoy PIN never ask the host for anything.
  if (isDecoyId(selection.id)) return;
  void queryClient.prefetchInfiniteQuery({
    queryKey: ['messages', selection.type, selection.id, 'latest'],
    initialPageParam: { kind: 'latest' } as HistoryCursor,
    queryFn: ({ signal }) =>
      api<HistoryWindow>(scopePath(selection), { signal, headers: { 'X-Nexus-Account': userId } }),
    staleTime: Infinity,
  });
}

export type CallScope = { type: 'channel' | 'conversation'; id: string };

export const voiceKey = (type: CallScope['type'], id: string) => `${type}:${id}`;

/** Someone the server lists in a call whose profile this client does not have (yet). */
export const unknownVoiceUser = (id: string): User => ({
  id,
  username: 'member',
  displayName: 'Member',
  bio: '',
  avatarUrl: null,
  bannerUrl: null,
  status: 'online',
  activityText: '',
  activityExpiresAt: null,
  createdAt: 0,
});

export function describeVoiceMember(name: string, member: VoiceMemberState, speaking: boolean) {
  return [
    name,
    speaking && 'speaking',
    member.deafened ? 'deafened' : member.muted && 'muted',
    member.cameraOn && 'camera on',
    member.screenSharing && 'sharing their screen',
  ]
    .filter(Boolean)
    .join(', ');
}

/**
 * 0.53 (#40): staged files that this device's file storage couldn't keep, per chat (user:type:id),
 * for as long as Orbit runs.
 */
export const memoryDrafts = new Map<string, StagedDraftAttachment[]>();

export const memoryDraftsOf = (key: string) => memoryDrafts.get(key) ?? [];

/** 0.53 (#30): the same text and the same mentions — nothing to save, so no "edited" label. */
export function unchangedEdit(message: Message, body: string, refs: MentionRef[]) {
  if (body.trim() !== message.body.trim()) return false;
  const key = (items: { kind: string; id: string; start: number; end: number }[]) =>
    items
      .map((item) => `${item.kind}:${item.id}:${item.start}:${item.end}`)
      .sort()
      .join('|');
  return key(refs) === key(message.mentions);
}

/** "Ann", "Ann and Bo", "Ann, Bo and Cy". */
export const listNames = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : (names[0] ?? '');

/** Small mute/deafen/camera/LIVE marks next to someone in a call. */
export function VoiceMemberBadges({ member }: { member: VoiceMemberState }) {
  if (!member.screenSharing && !member.cameraOn && !member.muted && !member.deafened) return null;
  return (
    <span className="voice-member-badges">
      {member.screenSharing && (
        <span className="voice-live-badge" role="img" aria-label="Sharing their screen">
          LIVE
        </span>
      )}
      {member.cameraOn && <Video size={13} role="img" aria-label="Camera on" />}
      {(member.muted || member.deafened) && (
        <MicOff size={13} className="voice-off" role="img" aria-label="Muted" />
      )}
      {member.deafened && <HeadphoneOff size={13} className="voice-off" role="img" aria-label="Deafened" />}
    </span>
  );
}

const pad = (value: number) => String(value).padStart(2, '0');

/** 0:42, 12:05 or 1:02:03 */
export function formatElapsed(milliseconds: number) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

export type ServerMember = { user: User; role: Server['role']; roleIds: string[] };

/** 0.50: optimistic mute for a DM or group. */
export async function setConversationMuted(
  queryClient: QueryClient,
  conversationId: string,
  muted: boolean,
  notify: (text: string) => void,
) {
  const show = (value: boolean) =>
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) =>
        current && {
          ...current,
          conversations: current.conversations.map((item) =>
            item.id === conversationId ? { ...item, muted: value } : item,
          ),
        },
    );
  show(muted);
  notify(muted ? 'Conversation muted' : 'Conversation unmuted');
  try {
    await patch(`/conversations/${conversationId}`, { muted });
  } catch (error) {
    show(!muted);
    notify(error instanceof Error ? error.message : 'Could not change mute setting');
  }
}

// Session-1 fix (#15): blocking shows at once like muting; the host catches up and it flips back if that fails.
export async function setUserBlocked(
  queryClient: QueryClient,
  userId: string,
  block: boolean,
  notify: (text: string) => void,
  done: string,
  afterwards: () => void,
) {
  const show = (value: boolean) =>
    queryClient.setQueryData<string[]>(['blocks'], (ids = []) =>
      value ? [...new Set([...ids, userId])] : ids.filter((id) => id !== userId),
    );
  await queryClient.cancelQueries({ queryKey: ['blocks'] });
  show(block);
  notify(done);
  try {
    if (block) await post(`/blocks/${userId}`, {});
    else await remove(`/blocks/${userId}`);
    afterwards();
  } catch (error) {
    show(!block);
    notify(error instanceof Error ? error.message : 'Block action failed');
  }
  void queryClient.invalidateQueries({ queryKey: ['blocks'] });
}

export type MessageActionOptions = { skipConfirm?: boolean };

export const UserMenuContext = createContext<(user: User) => (MenuItem | false)[]>(() => []);

/** 0.50: people you blocked; their messages in shared groups and servers stay hidden until "View". */
export const BlockedContext = createContext<Set<string>>(new Set());

/** 0.59: what the host can do (data.features), for parts deep in the tree (composer, messages). */
export const FeaturesContext = createContext<string[]>([]);

export const NO_EMOJI: CustomEmoji[] = [];

export const confirmDeleteMessage = () =>
  confirmAction({
    title: 'Delete message?',
    body: 'This removes the message for everyone. Tip: hold Shift while clicking delete to skip this.',
    confirmLabel: 'Delete',
    danger: true,
  });

/** Calls onVisible once when at least a quarter of the element is on screen while the app is visible. */
export function useReadWhenVisible(row: RefObject<HTMLElement | null>, onVisible?: () => void) {
  // 0.50: the watcher stays put across redraws (the callback changes every render).
  const callback = useRef(onVisible);
  callback.current = onVisible;
  const wanted = !!onVisible;
  useEffect(() => {
    const element = row.current;
    if (!element || !wanted) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          !canMarkRead() ||
          !entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.25)
        )
          return;
        callback.current?.();
        observer.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
      },
      { threshold: [0, 0.25] },
    );
    const onVisibility = () => {
      if (canMarkRead()) {
        observer.unobserve(element);
        observer.observe(element);
      }
    };
    observer.observe(element);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [row, wanted]);
}

export function ReactionDialog({
  message,
  userId,
  onClose,
  onUpdated,
}: {
  message: Message | null;
  userId: string;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const queryClient = useQueryClient();
  const myEmoji = useMyEmoji(useContext(FeaturesContext).includes('custom-emoji')).data ?? NO_EMOJI;
  // Feedback 3: the picker closes at once and the reaction shows straight away (undone if refused).
  function choose(symbol: string) {
    if (!message) return;
    onClose();
    void toggleReaction(queryClient, message, symbol, userId, (text) =>
      window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text })),
    ).then(onUpdated);
  }
  return (
    <Modal
      open={!!message}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Choose a reaction"
    >
      <p className="reaction-picker-help">Selecting an emoji you already used removes your reaction.</p>
      <EmojiPicker
        onPick={choose}
        custom={{ emoji: myEmoji, value: emojiToken }}
        action="React with"
        selected={message?.reactions.filter((reaction) => reaction.mine).map((reaction) => reaction.emoji)}
      />
    </Modal>
  );
}

/** 0.50: "Pin to top" — a copy of the chat flies from the list up to its new tab in the top bar. */
export function flyToTop(conversationId: string, from: DOMRect) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const target = document
        .querySelector(`[data-chat-tab="${conversationId}"]`)
        ?.closest('.rail-chat-item');
      const row = document.querySelector(`[data-chat-row="${conversationId}"]`);
      if (!target || !row || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const to = target.getBoundingClientRect();
      const ghost = row.cloneNode(true) as HTMLElement;
      Object.assign(ghost.style, {
        position: 'fixed',
        left: `${from.left}px`,
        top: `${from.top}px`,
        width: `${from.width}px`,
        height: `${from.height}px`,
        margin: '0',
        zIndex: '90',
        pointerEvents: 'none',
      });
      ghost.classList.add('pin-ghost');
      document.querySelector('.app-shell')?.appendChild(ghost);
      const dx = to.left - from.left;
      const dy = to.top - from.top;
      const scale = Math.min(1, to.height / from.height);
      ghost
        .animate(
          [
            { transform: 'translate(0, 0) scale(1)', opacity: 1 },
            {
              transform: `translate(${dx * 0.6}px, ${dy * 0.6 - 30}px) scale(1.04)`,
              opacity: 1,
              offset: 0.6,
            },
            { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0 },
          ],
          { duration: 620, easing: 'cubic-bezier(.2,.8,.2,1)' },
        )
        .finished.finally(() => ghost.remove());
      target.animate(
        [
          { transform: 'scale(0.6)', opacity: 0 },
          { transform: 'scale(1.08)', opacity: 1, offset: 0.7 },
          { transform: 'scale(1)', opacity: 1 },
        ],
        { duration: 520, delay: 380, easing: 'ease-out', fill: 'backwards' },
      );
    }),
  );
}

/**
 * 0.53 (#12): unpinning plays the pin flight backwards — the tab lifts out of the bar and drops into
 * the chat's row in the list (or just drops and fades when the list isn't showing).
 */
export function flyFromTop(conversationId: string, tab: HTMLElement | null) {
  if (!tab || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const from = tab.getBoundingClientRect();
  const ghost = tab.cloneNode(true) as HTMLElement;
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    margin: '0',
    zIndex: '90',
    pointerEvents: 'none',
  });
  ghost.classList.add('pin-ghost');
  document.querySelector('.app-shell')?.appendChild(ghost);
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-chat-row="${conversationId}"]`);
      const to = row?.getBoundingClientRect();
      const dx = to ? to.left - from.left : 0;
      const dy = to ? to.top - from.top : 90;
      ghost
        .animate(
          [
            { transform: 'translate(0, 0) scale(1)', opacity: 1 },
            {
              transform: `translate(${dx * 0.4}px, ${dy * 0.4 - 26}px) scale(1.06)`,
              opacity: 1,
              offset: 0.35,
            },
            { transform: `translate(${dx}px, ${dy}px) scale(0.92)`, opacity: 0 },
          ],
          { duration: 600, easing: 'cubic-bezier(.2,.8,.2,1)' },
        )
        .finished.finally(() => ghost.remove());
      row?.animate(
        [{ transform: 'scale(1)' }, { transform: 'scale(1.04)', offset: 0.6 }, { transform: 'scale(1)' }],
        { duration: 420, delay: 360, easing: 'ease-out' },
      );
    }),
  );
}
