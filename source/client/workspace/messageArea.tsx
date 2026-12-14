// 0.78 (Day 2 item 14): split out of Workspace.tsx — the message list of a chat or channel, with its event rows.
import { MessageRequestBar } from '../messageRequests';
import {
  scopePath,
  historySuffix,
  unchangedEdit,
  type MessageActionOptions,
  confirmDeleteMessage,
  ReactionDialog,
  useReadWhenVisible,
  listNames,
  date,
  time,
  formatElapsed,
} from './shared';
import { MessageRow } from './messageCard';
import { PendingCard, Composer } from './composer';
import { ThreadPanel, ForwardDialog } from './threadPanel';
import { type Selection, useUI } from '../store';
import {
  type Bootstrap,
  type User,
  type Message,
  type Reminder,
  type MentionRef,
  type ReplyPreview,
  type GroupEvent,
  type CallEventInfo,
  type ServerRole,
} from '../../shared/types';
import { ServerRolesContext } from '../roleLook';
import { StickerServerContext } from '../serverStickers';
import { useQueryClient, useQuery, useInfiniteQuery } from '@tanstack/react-query';
import { useState, useMemo, useRef, useEffect, useContext, useLayoutEffect, useCallback } from 'react';
import {
  type PendingMessage,
  cachedMessages,
  cacheMessages,
  pendingMessages,
  type PendingAttachment,
  type PendingSavedMedia,
  queueMessage,
  flushQueue,
  retryMessage,
  discardMessage,
} from '../offline';
import { type VirtuosoHandle, Virtuoso } from 'react-virtuoso';
import { api, ApiError, post, remove } from '../api';
import { useConversationReceipts } from '../useConversationReceipts';
import {
  LiveRefreshContext,
  useLiveMessageHistory,
  type HistoryCursor,
  type HistoryWindow,
} from '../liveHistory';
import { preloadImages } from '../imageSizes';
import { canMarkRead } from '../desktop';
import { useEditedChannelMentionRead } from '../useEditedChannelMentionRead';
import {
  useDeliveredReminders,
  CountdownBar,
  CountdownDialog,
  ReminderCards,
  setReminder,
} from '../Countdowns';
import { editMessage } from '../e2ee';
import { filterRefusal } from '../../shared/messageFilter';
import { botTriggers } from '../../shared/bots';
import { authorName } from '../bots';
import { AgeGate } from '../channelRules';
import { togglePin } from '../optimistic';
import { useAccessibility } from '../chatLook';
import { UnreadBar, UnreadDivider, unreadLabel, unreadStart } from './unreadBar';
import {
  Upload,
  X,
  AlertCircle,
  ChevronsDown,
  LogOut,
  UserMinus,
  Pencil,
  Image,
  UserPlus,
  Settings,
  Crown,
  PhoneMissed,
  Phone,
} from 'lucide-react';
import { OpenDrawGame, NewGameDialog, GameDock } from '../ChatGames';
import { IconButton } from '../ui/IconButton';
import { BirthdayRow } from '../people';
import { spoilerSafePreview } from '../SafeMarkdown';
import { Button } from '../ui/button';
import { ForumView } from '../Forum';
import { LoadingSpot, OrbitLogo } from '../OrbitBrand';
import { AnimatePresence, motion } from 'motion/react';
import { ScheduledBar, ScheduleDialog } from '../Scheduled';
import { RulesGate } from '../ServerModeration';
import { useTypingUsers } from '../typing';

/** Messages from the same person this close together share one header (picture and name), like Discord. */
// 0.50: only once you're well up the chat (or three screens, whichever is more).
const JUMP_BAR_DISTANCE = 2000;
// 0.80.4: while the wheel turns, rows slide under a resting pointer and each one made its hover toolbar and restyled
// (a large part of a long scroll's work). They ignore the pointer until the wheel has been still a moment.
const WHEEL_SETTLE_MS = 150;
const wheelTimers = new WeakMap<HTMLElement, number>();
function holdHover(event: Event) {
  const scroller = event.currentTarget as HTMLElement;
  if (!scroller.hasAttribute('data-wheeling')) scroller.setAttribute('data-wheeling', '');
  window.clearTimeout(wheelTimers.get(scroller));
  wheelTimers.set(
    scroller,
    window.setTimeout(() => scroller.removeAttribute('data-wheeling'), WHEEL_SETTLE_MS),
  );
}

/** 0.50: what an empty chat says — a different line each time. */
const CHAT_INTROS = [
  { title: 'A fresh orbit', text: 'Say hi — the first message sets the tone.' },
  { title: 'Quiet up here…', text: 'Break the silence with a message.' },
  { title: 'Blank canvas', text: 'Every great chat started with “hey”.' },
  { title: 'Launch pad ready', text: 'Your first message lifts off from here.' },
  { title: "Nobody's said a word", text: 'Be the brave one.' },
  { title: 'New planet discovered', text: 'Plant the first flag with a message.' },
  { title: 'Signal is clear', text: 'Anything you send lands right here.' },
  { title: 'Fresh start', text: 'No messages yet. That changes now.' },
];

/** Session-1 fix (#30): the message at the top of a chat you left scrolled up ('me:type:id' → message id). */
const savedChatPositions = new Map<string, string>();

/** 'less than a minute', '5 minutes', '1 hour 20 minutes' */
function formatCallDuration(milliseconds: number) {
  if (!Number.isFinite(milliseconds) || milliseconds < 60_000) return 'less than a minute';
  const minutes = Math.round(milliseconds / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const minuteText = `${rest} minute${rest === 1 ? '' : 's'}`;
  if (!hours) return minuteText;
  return `${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${minuteText}` : ''}`;
}

function MessageHistoryFooter() {
  return <div className="message-history-tail" aria-hidden="true" />;
}

const NO_ROLES: ServerRole[] = [];
/** 0.81 (Day 1, gap day): the open server's roles, for coloured names and chips and @Role suggestions below. */
export function MessageArea(props: Parameters<typeof MessageAreaView>[0]) {
  const { selection, data } = props;
  const server =
    selection.type === 'channel'
      ? data.servers.find((entry) => entry.channels.some((channel) => channel.id === selection.id))
      : undefined;
  return (
    <ServerRolesContext.Provider value={server?.roles ?? NO_ROLES}>
      {/* 0.81 (release): its stickers too, for the picker and for stickers in messages; and an age-restricted
          channel's one-time warning (Workspace keys this by the open chat). */}
      <StickerServerContext.Provider value={server ?? null}>
        <AgeGate channel={server?.channels.find((channel) => channel.id === selection.id)}>
          <MessageAreaView {...props} />
        </AgeGate>
      </StickerServerContext.Provider>
    </ServerRolesContext.Provider>
  );
}

function MessageAreaView({
  selection,
  data,
  me,
  notificationTarget,
  focusOrigin,
  editedChannelMention,
  onClearNotificationTarget,
  users,
  queueVersion,
  canSend,
  onQueueChange,
  notify,
  inCall = false,
  onJoinCall,
  onOpenMessage,
}: {
  selection: NonNullable<Selection>;
  data: Bootstrap;
  me: User;
  notificationTarget: Message | null;
  focusOrigin: 'notifications' | 'search';
  editedChannelMention: { id: string; sequence: number } | null;
  onClearNotificationTarget: () => void;
  users: User[];
  queueVersion: number;
  canSend: boolean;
  onQueueChange: () => void;
  notify: (text: string) => void;
  /** You are in this conversation's call right now. */
  inCall?: boolean;
  /** Join this conversation's call without ringing anyone. */
  onJoinCall?: () => void;
  /** Opens a message that isn't loaded (e.g. the original of a reply far up). */
  onOpenMessage?: (message: Message) => void;
}) {
  const queryClient = useQueryClient();
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [forwarding, setForwarding] = useState<Message | null>(null);
  const [reacting, setReacting] = useState<Message | null>(null);
  const [threadRoot, setThreadRoot] = useState<Message | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  // 0.53 (#37): the /schedule window (its text, and how to clear the box once it's scheduled).
  const schedulingSupported = !!data.features?.includes('scheduled-messages');
  const [scheduling, setScheduling] = useState<{
    body: string;
    clear: () => void;
    restore: () => void;
    key: string;
  } | null>(null);
  const [dragDepth, setDragDepth] = useState(0);
  // 0.81 (Day 1, gap day): Settings → Look & feel → Message display (reading081.css draws it).
  const { compact } = useAccessibility(me.id);
  const intro = useMemo(
    () => CHAT_INTROS[Math.floor(Math.random() * CHAT_INTROS.length)],
    // A new line for each chat you open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [selection.id],
  );
  // "Jump to present" waits until you're well up the chat (about five wheel steps), not one nudge.
  const [farUp, setFarUp] = useState(false);
  // 0.53 (#31): the last message you'd seen when you scrolled up; everything after it from others is new.
  const [unseenFrom, setUnseenFrom] = useState<string | null>(null);
  // Only your own scrolling starts the count, so a chat settling as it opens doesn't flash "N new".
  const scrolledUpYourself = useRef(false);
  const [notificationThreadError, setNotificationThreadError] = useState('');
  const [notificationThreadRetry, setNotificationThreadRetry] = useState(0);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const messageListRef = useRef<VirtuosoHandle>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  // Session-1 fix (#30): a chat you left scrolled up (say, to look at a server) opens where you were.
  const positionKey = `${me.id}:${selection.type}:${selection.id}`;
  const [restoreId] = useState(() =>
    notificationTarget ? null : (savedChatPositions.get(positionKey) ?? null),
  );
  /** The message shown in a Virtuoso row (set below, read when the chat closes). */
  const rowMessageAt = useRef<(index: number) => string | null>(() => null);
  // Whether the list should stay pinned to the newest message. Only your own scrolling changes it,
  // so new messages, pictures loading and your own sends keep the list at the bottom.
  const stickToBottom = useRef(!restoreId);
  const followUntil = useRef(0);
  // A glide to a replied-to message in progress (glideTo); the "stay at the newest" rule waits for it.
  const glide = useRef<{ cancel: () => void } | null>(null);
  const glideToRef = useRef<(id: string, index: number) => void>(() => undefined);
  // Older messages asked for during a glide load once it ends (see startReached).
  const olderAfterGlide = useRef(false);
  const loadOlderRef = useRef(() => undefined as void);
  const jumpedToMessageRef = useRef<string | null>(null);
  const clearNotificationRef = useRef(onClearNotificationTarget);
  useEffect(() => {
    clearNotificationRef.current = onClearNotificationTarget;
  }, [onClearNotificationTarget]);
  const mentionServer =
    selection.type === 'channel'
      ? data.servers.find((server) => server.channels.some((channel) => channel.id === selection.id))
      : undefined;
  const mentionChannels =
    mentionServer?.channels.filter((channel) => channel.canView && channel.type === 'text') ?? [];
  // Matches the host's rule: authors delete their own messages; server owners and admins any channel message.
  const canModerate = !!mentionServer && mentionServer.role !== 'member';
  // 0.59 (#1, #6, #21): this channel's kind and rules.
  const channel =
    selection.type === 'channel'
      ? mentionServer?.channels.find((entry) => entry.id === selection.id)
      : undefined;
  const forum = !!channel?.forum;
  // 0.59 (#22, #24): countdowns (owners and admins in server channels, anyone in chats) and reminders.
  const features = data.features ?? [];
  const mayCountdown = features.includes('countdowns') && (selection.type === 'conversation' || canModerate);
  const [countdownTitle, setCountdownTitle] = useState<string | null>(null);
  // 0.59 (#8): starting a game here.
  const [gameOpen, setGameOpen] = useState(false);
  const chatHere =
    selection.type === 'conversation'
      ? data.conversations.find((item) => item.id === selection.id)
      : undefined;
  const gameOpponent =
    chatHere?.kind === 'dm' ? (chatHere.members.find((member) => member.id !== me.id) ?? null) : null;
  const [forumTitle, setForumTitle] = useState('');
  const forumTitleRef = useRef('');
  forumTitleRef.current = forumTitle;
  useEffect(() => {
    // The header's Threads list opens a thread here.
    const openThread = (event: Event) => {
      const root = (event as CustomEvent<Message>).detail;
      if (root?.scopeType === selection.type && root.scopeId === selection.id) setThreadRoot(root);
    };
    window.addEventListener('orbit:open-thread', openThread);
    return () => window.removeEventListener('orbit:open-thread', openThread);
  }, [selection.type, selection.id]);
  const mentionableUsersQuery = useQuery({
    queryKey: ['mentionable-users', selection.id],
    queryFn: () => api<User[]>(`/channels/${selection.id}/mentionable-users`),
    enabled: selection.type === 'channel',
  });
  const mentionUsers =
    selection.type === 'conversation'
      ? (data.conversations.find((conversation) => conversation.id === selection.id)?.members ?? [])
      : (mentionableUsersQuery.data ?? []);
  function openMentionChannel(channelId: string) {
    const server = data.servers.find((entry) =>
      entry.channels.some(
        (channel) => channel.id === channelId && channel.canView && channel.type === 'text',
      ),
    );
    if (!server) return;
    useUI.getState().setActiveServer(server.id);
    useUI.getState().select({ type: 'channel', id: channelId });
  }
  const requestChat =
    selection.type === 'conversation'
      ? data.conversations.find((conversation) => conversation.id === selection.id && conversation.request)
      : undefined;
  // A pending message request sends no delivered/read receipts until it's accepted.
  const { acknowledgeDelivered, markRead } = useConversationReceipts(
    selection.type === 'conversation' && !requestChat ? selection.id : null,
    me.id,
  );
  const focusMessageId = notificationTarget?.threadRootId ? null : (notificationTarget?.id ?? null);
  const requestRefresh = useContext(LiveRefreshContext);
  const liveHistory = useLiveMessageHistory(
    ['messages', selection.type, selection.id, focusMessageId ?? 'latest'],
    `${scopePath(selection)}/live`,
    me.id,
    !focusMessageId,
    selection.type === 'conversation' ? 4 : 1,
  );
  const messagesQuery = useInfiniteQuery({
    meta: liveHistory.meta,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryKey: ['messages', selection.type, selection.id, focusMessageId ?? 'latest'],
    initialPageParam: focusMessageId
      ? ({ kind: 'around', id: focusMessageId } as HistoryCursor)
      : ({ kind: 'latest' } as HistoryCursor),
    queryFn: async ({ pageParam, signal }) => {
      try {
        const page = await api<HistoryWindow>(`${scopePath(selection)}${historySuffix(pageParam)}`, {
          signal,
          headers: { 'X-Nexus-Account': me.id },
        });
        // 0.40: older messages show once their pictures have loaded, so nothing jumps while you scroll up.
        if (pageParam.kind === 'before') await preloadImages(page.messages);
        return page;
      } catch (error) {
        if (error instanceof ApiError && error.status === 0 && ['latest', 'around'].includes(pageParam.kind))
          return {
            messages: await cachedMessages(me.id, selection.type, selection.id),
            hasMoreBefore: false,
            hasMoreAfter: false,
            offline: true,
          };
        throw error;
      }
    },
    getPreviousPageParam: (first) =>
      first.hasMoreBefore && first.messages.length
        ? ({ kind: 'before', id: first.messages[0].id } as HistoryCursor)
        : undefined,
    getNextPageParam: (last) =>
      last.hasMoreAfter && last.messages.length
        ? ({ kind: 'after', id: last.messages[last.messages.length - 1].id } as HistoryCursor)
        : undefined,
  });
  const messages = useMemo(
    () => messagesQuery.data?.pages.flatMap((page) => page.messages) ?? [],
    [messagesQuery.data],
  );
  const initialPageIndex =
    messagesQuery.data?.pageParams.findIndex((param) =>
      ['latest', 'around'].includes((param as HistoryCursor).kind),
    ) ?? 0;
  // 0.53 (#26): in Notes to self, deleted (cleared) notes simply disappear — nobody else needs the trace.
  const notesConversation =
    selection.type === 'conversation'
      ? data.conversations.find((conversation) => conversation.id === selection.id)
      : undefined;
  const notesToSelf = notesConversation?.members.length === 1 && notesConversation.members[0].id === me.id;
  const olderMessageCount =
    messagesQuery.data?.pages
      .slice(0, initialPageIndex)
      .reduce(
        (count, page) =>
          count +
          (notesToSelf ? page.messages.filter((message) => !message.deletedAt) : page.messages).length,
        0,
      ) ?? 0;
  // The list numbers rows from here, so a row keeps its number when older messages load above it.
  const firstItemIndex = 1_000_000 - olderMessageCount;
  const notificationMessageIndex = focusMessageId
    ? messages.findIndex((message) => message.id === focusMessageId)
    : -1;
  // Read while the list is still on screen (a layout cleanup runs before React removes it): the first row
  // whose bottom is below the list's top edge is what you were looking at.
  useLayoutEffect(
    () => () => {
      const scroller = scrollerRef.current;
      let id: string | null = null;
      if (scroller && !stickToBottom.current) {
        const top = scroller.getBoundingClientRect().top;
        const row = [...scroller.querySelectorAll<HTMLElement>('[data-index]')].find(
          (candidate) => candidate.getBoundingClientRect().bottom > top + 1,
        );
        if (row) id = rowMessageAt.current(Number(row.dataset.index));
      }
      if (id) savedChatPositions.set(positionKey, id);
      else savedChatPositions.delete(positionKey);
    },
    [positionKey],
  );
  useEffect(() => {
    if (
      focusMessageId &&
      messagesQuery.error instanceof ApiError &&
      [400, 401, 403, 404].includes(messagesQuery.error.status)
    )
      onClearNotificationTarget();
  }, [focusMessageId, messagesQuery.error, onClearNotificationTarget]);
  useEffect(() => {
    if (!notificationTarget || notificationTarget.threadRootId || notificationMessageIndex < 0) {
      if (!notificationTarget) jumpedToMessageRef.current = null;
      return;
    }
    if (jumpedToMessageRef.current === notificationTarget.id) return;
    const frame = requestAnimationFrame(() => {
      // 0.63.3: the list opens with the message at its top edge; glide it to the middle and light it up.
      glideToRef.current(notificationTarget.id, notificationMessageIndex);
      jumpedToMessageRef.current = notificationTarget.id;
    });
    return () => cancelAnimationFrame(frame);
  }, [notificationTarget, notificationMessageIndex]);
  useEffect(() => {
    const rootId = notificationTarget?.threadRootId;
    if (!rootId) {
      setNotificationThreadError('');
      return;
    }
    let active = true;
    setThreadRoot(null);
    setNotificationThreadError('');
    void api<{ root: Message }>(`/threads/${rootId}`)
      .then(({ root }) => {
        if (active) setThreadRoot(root);
      })
      .catch((error: unknown) => {
        if (!active) return;
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          clearNotificationRef.current();
        } else
          setNotificationThreadError(error instanceof Error ? error.message : 'Could not open this thread.');
      });
    return () => {
      active = false;
    };
  }, [notificationTarget?.id, notificationTarget?.threadRootId, notificationThreadRetry]);
  const cachedPages = useRef(new WeakSet<HistoryWindow>());
  useEffect(() => {
    for (const page of messagesQuery.data?.pages ?? []) {
      if (page.offline || cachedPages.current.has(page)) continue;
      cachedPages.current.add(page);
      const rows = page.cacheRows ?? page.messages;
      if (rows.length)
        void cacheMessages(
          me.id,
          selection.type,
          selection.id,
          rows,
          page.observedRevision ?? page.revision,
          page.cacheForce,
        ).catch(() => {});
    }
  }, [messagesQuery.data, me.id, selection.type, selection.id]);
  const serverFetchedIds = useMemo(
    () =>
      new Set(
        messagesQuery.data?.pages
          .filter((page) => !page.offline)
          .flatMap((page) => page.messages.map((message) => message.id)) ?? [],
      ),
    [messagesQuery.data],
  );
  useEffect(() => {
    if (selection.type !== 'conversation' || !messagesQuery.data) return;
    acknowledgeDelivered(
      messagesQuery.data.pages
        .filter((page) => !page.offline)
        .flatMap((page) => page.cacheRows ?? page.messages),
    );
  }, [selection.type, messagesQuery.data, acknowledgeDelivered]);
  useEffect(() => {
    void pendingMessages(me.id, selection.type, selection.id).then(setPending);
  }, [me.id, selection.type, selection.id, queueVersion]);
  const lastMessageId = messages.at(-1)?.id;
  useEffect(() => {
    if (!lastMessageId || notificationTarget || selection.type !== 'channel') return;
    const acknowledge = () => {
      if (canMarkRead()) void post(`/reads/channel/${selection.id}`, {}).catch(() => {});
    };
    acknowledge();
    document.addEventListener('visibilitychange', acknowledge);
    return () => document.removeEventListener('visibilitychange', acknowledge);
  }, [selection.type, selection.id, lastMessageId, notificationTarget]);
  // Reaching the bottom of a chat marks it read, even rows that were never a quarter on screen.
  useEffect(() => {
    if (!atBottom || selection.type !== 'conversation' || focusMessageId) return;
    const acknowledge = () => {
      for (const message of messages.slice(-50)) if (serverFetchedIds.has(message.id)) markRead(message);
    };
    acknowledge();
    document.addEventListener('visibilitychange', acknowledge);
    return () => document.removeEventListener('visibilitychange', acknowledge);
  }, [atBottom, selection.type, focusMessageId, messages, serverFetchedIds, markRead]);
  useEditedChannelMentionRead(
    selection.type === 'channel' ? selection.id : null,
    editedChannelMention,
    !!notificationTarget,
    () => requestRefresh(['notifications']),
  );
  const deliveredNonces = useMemo(
    () => new Set(messages.flatMap((message) => (message.clientNonce ? [message.clientNonce] : []))),
    [messages],
  );
  const items = useMemo(
    () => [
      ...messages
        .filter((message) => !(notesToSelf && message.deletedAt))
        .map((message) => ({ kind: 'message' as const, message })),
      ...(!focusMessageId
        ? pending
            .filter((entry) => !deliveredNonces.has(entry.clientNonce))
            .map((entry) => ({ kind: 'pending' as const, pending: entry }))
        : []),
    ],
    [messages, pending, focusMessageId, deliveredNonces, notesToSelf],
  );
  // 0.59 bugs (#9): reminders that went off here sit under the message they came after, only for you. The rows
  // stay the same rows (so jumping to a message still lands right); one older than the loaded messages waits.
  const deliveredReminders = useDeliveredReminders(selection, features.includes('reminders') && !forum);
  const remindersAfter = useMemo(() => {
    const placed = new Map<string, { before?: Reminder[]; after?: Reminder[] }>();
    const loaded = items.flatMap((item) => (item.kind === 'message' ? [item.message] : []));
    if (!deliveredReminders?.length || !loaded.length) return placed;
    for (const reminder of deliveredReminders) {
      const at = reminder.deliveredAt ?? reminder.dueAt;
      let index = loaded.length - 1;
      while (index >= 0 && loaded[index].createdAt > at) index--;
      if (index < 0 && messagesQuery.hasPreviousPage) continue;
      const entry = placed.get(loaded[Math.max(0, index)].id) ?? {};
      const side = index < 0 ? 'before' : 'after';
      entry[side] = [...(entry[side] ?? []), reminder];
      placed.set(loaded[Math.max(0, index)].id, entry);
    }
    return placed;
  }, [deliveredReminders, items, messagesQuery.hasPreviousPage]);
  const restoreIndex = restoreId
    ? items.findIndex((item) => item.kind === 'message' && item.message.id === restoreId)
    : -1;
  // Decided once, when the list first has messages: without that message loaded, open at the newest as usual.
  const restoreDecided = useRef(false);
  if (!restoreDecided.current && items.length) {
    restoreDecided.current = true;
    if (restoreId && restoreIndex < 0) stickToBottom.current = true;
  }
  // Virtuoso's data-index is the row's place in `items` (data-item-index is the firstItemIndex-based one).
  rowMessageAt.current = (index) => {
    const item = items[index];
    return item?.kind === 'message' ? item.message.id : null;
  };

  async function send(
    body: string,
    mentionRefs: MentionRef[],
    attachmentIds: string[],
    attachmentFiles: PendingAttachment[],
    savedMedia: PendingSavedMedia[],
    replyPing = true,
  ) {
    if (editing) {
      // 0.53 (#30): nothing changed — just stop editing (no "edited" label).
      if (unchangedEdit(editing, body, mentionRefs))
        return setEditing((current) => (current?.id === editing.id ? null : current));
      await editMessage(editing, body, mentionRefs);
      setEditing((current) => (current?.id === editing.id ? null : current));
      requestRefresh(['messages', selection.type, selection.id]);
      return;
    }
    // 0.59 (#1): a forum post needs a title.
    const title = forum ? forumTitleRef.current.trim().slice(0, 100) : '';
    if (forum && !title) throw new Error('Give your post a title first (the box above the message).');
    const titleRefused =
      title && !canModerate ? filterRefusal(title, mentionServer?.filter, window.location.origin) : null;
    if (titleRefused) throw new Error(titleRefused);
    // 0.81 (Day 1, bot builder): keyword bots are matched here, before the message is sealed (the host can't read it).
    const woken =
      selection.type === 'channel' && features.includes('bots')
        ? botTriggers(body, selection.id, mentionServer?.keywordBots)
        : [];
    const outgoing: PendingMessage = {
      clientNonce: crypto.randomUUID(),
      userId: me.id,
      scopeType: selection.type,
      scopeId: selection.id,
      ...(title ? { title } : {}),
      body,
      mentionRefs,
      ...(woken.length ? { botTriggers: woken } : {}),
      replyTo: replyTo?.id,
      ...(replyTo && !replyPing ? { replyPing: false as const } : {}),
      attachmentIds,
      attachmentFiles,
      savedMedia,
      createdLocal: Date.now(),
      state: 'queued',
    };
    await queueMessage(outgoing);
    if (title) setForumTitle('');
    // Your own message always brings the list down to it.
    stickToBottom.current = true;
    followUntil.current = Date.now() + 3000;
    requestAnimationFrame(() => scrollToBottom());
    setReplyTo((current) => (current?.id === replyTo?.id ? null : current));
    if (focusMessageId) onClearNotificationTarget();
    onQueueChange();
    void flushQueue(me.id, () => {
      onQueueChange();
      requestRefresh(['messages', selection.type, selection.id]);
    });
  }
  async function action(message: Message, type: 'delete' | 'pin' | 'react', options?: MessageActionOptions) {
    if (type === 'react') {
      setReacting(message);
      return;
    }
    try {
      if (type === 'delete') {
        if (!options?.skipConfirm && !(await confirmDeleteMessage())) return;
        await remove(`/messages/${message.id}`);
      } else if (type === 'pin') {
        if (await togglePin(queryClient, message, notify))
          void queryClient.invalidateQueries({ queryKey: ['pins', selection.type, selection.id] });
        return;
      }
      requestRefresh(['messages', selection.type, selection.id]);
      if (type === 'delete')
        void queryClient.invalidateQueries({ queryKey: ['pins', selection.type, selection.id] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Action failed');
    }
  }
  useEffect(() => {
    // Escape outside the message box: cancel a reply/edit, otherwise jump to the newest messages.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], .context-menu')) return;
      if (
        (event.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable="true"]')
      )
        return;
      if (replyTo || editing) {
        setReplyTo(null);
        setEditing(null);
      } else jumpToPresent();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  function jumpToPresent() {
    if (focusMessageId) {
      onClearNotificationTarget();
      return;
    }
    stickToBottom.current = true;
    followUntil.current = Date.now() + 1500;
    const scroller = scrollerRef.current;
    const distance = scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight : Infinity;
    if (!scroller || distance < scroller.clientHeight * 2) return scrollToBottom('smooth');
    // 0.53 (#17): far up, it still scrolls down visibly. A smooth scroll over rows that haven't been
    // measured stops short, so it jumps to a couple of screens above the end and glides the rest.
    scroller.scrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight * 3);
    requestAnimationFrame(() => requestAnimationFrame(() => scrollToBottom('smooth')));
  }
  const loadedById = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages]);
  const lastMessageIdSeen = messages.at(-1)?.id ?? '';
  useEffect(() => {
    if (atBottom) {
      scrolledUpYourself.current = false;
      setUnseenFrom(null);
    } else if (scrolledUpYourself.current) setUnseenFrom((current) => current ?? lastMessageIdSeen);
  }, [atBottom, lastMessageIdSeen]);
  const newCount = useMemo(() => {
    if (atBottom || unseenFrom === null) return 0;
    const index = messages.findIndex((message) => message.id === unseenFrom);
    if (index < 0) return 0;
    return messages
      .slice(index + 1)
      .filter((message) => message.author.id !== me.id && !message.deletedAt && !message.event).length;
  }, [atBottom, unseenFrom, messages, me.id]);
  // 0.62 (#17): how many unread messages the chat had when you opened it, and the first of them (fixed once
  // known, so new messages while you read don't move it).
  const [unreadAtOpen] = useState(
    () => (selection.type === 'channel' ? channel?.unread : chatHere?.unread) ?? 0,
  );
  const unreadFromRef = useRef<string | null | undefined>(undefined);
  // 0.81 (Day 1, gap day): counted back from the newest message when you opened the chat; still undefined while the
  // first unread is further back than what's loaded, so "Jump" (the unread bar) can load older messages to it.
  const lastAtOpen = useRef<string | null>(null);
  if (unreadFromRef.current === undefined && messages.length && !notificationTarget) {
    lastAtOpen.current ??= messages[messages.length - 1].id;
    const start = unreadStart(
      messages,
      me.id,
      unreadAtOpen,
      lastAtOpen.current,
      messagesQuery.hasPreviousPage,
    );
    if (start !== 'older') unreadFromRef.current = start;
  }
  const unreadFromId = unreadFromRef.current;
  const [unreadSeen, setUnreadSeen] = useState(false);
  const [jumpingToUnread, setJumpingToUnread] = useState(false);
  const unreadPagesLoaded = useRef(0);
  const unreadBarShown =
    !forum &&
    !focusMessageId &&
    !unreadSeen &&
    (!!unreadFromId || (unreadFromId === undefined && !!lastAtOpen.current));
  useEffect(() => {
    if (!jumpingToUnread) return;
    const index = items.findIndex((item) => item.kind === 'message' && item.message.id === unreadFromId);
    if (unreadFromId && index >= 0) {
      setJumpingToUnread(false);
      requestAnimationFrame(() => glideToRef.current(unreadFromId, index));
      return;
    }
    // shortcut: stops after 20 older pages (1,000 messages) at the oldest loaded one; a count that can't be met (it
    // includes thread replies) would otherwise load the whole chat.
    const more = unreadFromId === undefined && messagesQuery.hasPreviousPage;
    const capped = unreadPagesLoaded.current >= 20;
    if (more && !capped && !messagesQuery.isFetchPreviousPageError) {
      if (!messagesQuery.isFetchingPreviousPage) {
        unreadPagesLoaded.current++;
        loadOlderRef.current();
      }
      return;
    }
    setJumpingToUnread(false);
    const oldest = items[0];
    if (more && capped && oldest?.kind === 'message')
      requestAnimationFrame(() => glideToRef.current(oldest.message.id, 0));
  }, [
    jumpingToUnread,
    unreadFromId,
    items,
    messagesQuery.hasPreviousPage,
    messagesQuery.isFetchingPreviousPage,
    messagesQuery.isFetchPreviousPageError,
  ]);
  function markUnreadRead() {
    setUnreadSeen(true);
    // The whole chat, as the chat list's "Mark as read" does (channels are already marked when they open).
    if (selection.type === 'conversation')
      void post(`/reads/conversation/${selection.id}`, { messageIds: [], all: true }).catch(() => {});
  }
  function replyOf(message: Message): ReplyPreview | null {
    if (message.replyPreview) return message.replyPreview;
    const original = message.replyTo ? loadedById.get(message.replyTo) : undefined;
    return original
      ? {
          id: original.id,
          author: original.author,
          body: original.body,
          createdAt: original.createdAt,
          deleted: !!original.deletedAt,
          attachments: original.attachments.length,
          ...(original.bot ? { bot: original.bot } : {}),
        }
      : null;
  }
  /**
   * 0.63.3: glides to a loaded message and stops with it in the middle of the list. It steers by the row on
   * screen (or, until that is drawn, by the rows' measured heights), because the list's own smooth scroll
   * guesses the height of rows it hasn't drawn: it stopped short, moved in big leaps, and the "stay at the
   * newest" rule pulled it back down when the jump started at the bottom.
   */
  function glideTo(id: string, index: number) {
    glide.current?.cancel();
    const scroller = scrollerRef.current;
    if (!scroller) return;
    stickToBottom.current = false;
    followUntil.current = 0;
    const rowOf = () =>
      scroller.querySelector<HTMLElement>(`.message-row[data-message-id="${CSS.escape(id)}"]`);
    const target = firstItemIndex + index;
    // How far the message's middle is from the list's middle (negative: it is above).
    const remaining = () => {
      const view = scroller.getBoundingClientRect();
      const middle = view.top + view.height / 2;
      const row = rowOf();
      if (row) {
        const box = row.getBoundingClientRect();
        return (box.top + box.bottom) / 2 - middle;
      }
      // data-item-index counts from firstItemIndex, so it stays put when older messages load above.
      const drawn = [...scroller.querySelectorAll<HTMLElement>('[data-item-index]')];
      const first = drawn[0];
      const last = drawn.at(-1);
      if (!first || !last) return 0;
      const top = first.getBoundingClientRect().top;
      const bottom = last.getBoundingClientRect().bottom;
      const rowHeight = (bottom - top) / drawn.length;
      const firstIndex = Number(first.dataset.itemIndex);
      const lastIndex = Number(last.dataset.itemIndex);
      return target < firstIndex
        ? top - (firstIndex - target - 0.5) * rowHeight - middle
        : bottom + (target - lastIndex - 0.5) * rowHeight - middle;
    };
    const flash = () => {
      const row = rowOf();
      if (!row) return;
      row.removeAttribute('data-jump-flash');
      void row.offsetWidth;
      row.setAttribute('data-jump-flash', '');
      window.setTimeout(() => row.removeAttribute('data-jump-flash'), 1700);
    };
    let frame = 0;
    const state = { cancel: () => cancelAnimationFrame(frame) };
    glide.current = state;
    const finish = () => {
      if (glide.current === state) glide.current = null;
      flash();
      loadOlderAfterGlide();
    };
    const reduced =
      !!scroller.closest('.reduce-motion') ||
      !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Not drawn yet: hop to just short of it first. Gliding through rows the list hasn't measured makes it
    // hop each time one turns out taller than guessed; around the message everything is measured.
    const far = remaining();
    if (reduced || (!rowOf() && Math.abs(far) > scroller.clientHeight))
      messageListRef.current?.scrollToIndex({
        index,
        align: 'center',
        offset: reduced ? 0 : Math.sign(far) * -0.8 * scroller.clientHeight,
      });
    let start = 0;
    let duration = 0;
    let done = 0;
    let settle = 0;
    const step = (now: number) => {
      if (glide.current !== state) return;
      const left = remaining();
      if (!start) {
        start = now;
        // Slower for longer trips, but never more than about a second.
        duration = reduced ? 0 : Math.min(1100, 520 + Math.abs(left) * 0.2);
      }
      const t = duration ? Math.min(1, (now - start) / duration) : 1;
      const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      // Each frame covers its share of what is left, so when the message is drawn and the estimate is
      // corrected, the correction is spread over the frames still to come instead of one jump.
      const share = t < 1 ? (eased - done) / (1 - done) : 1;
      done = eased;
      const before = scroller.scrollTop;
      scroller.scrollTop = before + left * share;
      // At the end, a few more frames put it exactly in the middle once the rows around it are measured;
      // a message at the very top or bottom of the chat can't reach the middle, so it stops trying.
      const stuck = scroller.scrollTop === before && t === 1;
      if (t < 1 || (Math.abs(remaining()) > 1.5 && !stuck && ++settle < 12))
        frame = requestAnimationFrame(step);
      else finish();
    };
    frame = requestAnimationFrame(() => (frame = requestAnimationFrame(step)));
  }
  glideToRef.current = glideTo;
  const loadOlder = () => {
    if (
      messagesQuery.hasPreviousPage &&
      !messagesQuery.isFetchingPreviousPage &&
      !messagesQuery.isFetchPreviousPageError
    )
      void messagesQuery.fetchPreviousPage();
  };
  loadOlderRef.current = loadOlder;
  const loadOlderAfterGlide = () => {
    if (!olderAfterGlide.current) return;
    olderAfterGlide.current = false;
    loadOlderRef.current();
  };
  /** Go to the message a reply points to: scroll there if it is loaded, otherwise open it in place. */
  function jumpToMessage(reply: Message) {
    const id = reply.replyTo;
    if (!id) return;
    const index = items.findIndex((item) => item.kind === 'message' && item.message.id === id);
    if (index >= 0) {
      glideTo(id, index);
      return;
    }
    const preview = replyOf(reply);
    onOpenMessage?.({
      id,
      scopeType: selection.type,
      scopeId: selection.id,
      author: preview?.author ?? reply.author,
      ...(preview?.bot ? { bot: preview.bot } : {}),
      body: preview?.body ?? '',
      mentions: [],
      replyTo: null,
      threadRootId: null,
      threadReplyCount: 0,
      forwardedFrom: null,
      createdAt: preview?.createdAt ?? reply.createdAt,
      editedAt: null,
      deletedAt: null,
      pinned: false,
      attachments: [],
      reactions: [],
      delivery: null,
      clientNonce: null,
    });
  }
  /** To the very end of the list, including the space under the last message. */
  function scrollToBottom(behavior: ScrollBehavior = 'auto') {
    messageListRef.current?.scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior });
    // Rows measured on the way can grow the list; settle on the real end once they have.
    window.setTimeout(
      () => {
        const element = scrollerRef.current;
        if (element && element.scrollHeight - element.scrollTop - element.clientHeight > 1)
          element.scrollTop = element.scrollHeight;
      },
      behavior === 'smooth' ? 450 : 60,
    );
  }
  // 0.53 (#48): scrolling up yourself always wins, even right after sending or while something uploads
  // (the list used to keep pulling you back down for a few seconds).
  const releaseFollow = useCallback((event: Event) => {
    // Scrolling, a key or a press of your own stops a glide to a replied-to message where it is.
    if (glide.current) {
      glide.current.cancel();
      glide.current = null;
      if (olderAfterGlide.current) {
        olderAfterGlide.current = false;
        loadOlderRef.current();
      }
    }
    const up =
      (event instanceof WheelEvent && event.deltaY < 0) ||
      (event instanceof KeyboardEvent && ['PageUp', 'ArrowUp', 'Home'].includes(event.key)) ||
      event.type === 'touchmove' ||
      // Grabbing the scrollbar.
      (event instanceof PointerEvent &&
        event.currentTarget instanceof HTMLElement &&
        event.offsetX > event.currentTarget.clientWidth);
    if (!up) return;
    followUntil.current = 0;
    stickToBottom.current = false;
    scrolledUpYourself.current = true;
  }, []);
  const trackStick = useCallback((event: Event) => {
    const element = event.currentTarget as HTMLElement;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    setFarUp(distance > Math.max(JUMP_BAR_DISTANCE, element.clientHeight * 3));
    if (distance < 48 && !glide.current) stickToBottom.current = true;
    // Right after you send, only reaching the bottom counts; afterwards scrolling up unpins.
    else if (Date.now() > followUntil.current) stickToBottom.current = false;
  }, []);
  const keepAtBottom = () => {
    if (glide.current || focusMessageId || (!stickToBottom.current && Date.now() > followUntil.current))
      return;
    const element = scrollerRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  };
  const keepAtBottomRef = useRef(keepAtBottom);
  keepAtBottomRef.current = keepAtBottom;
  // The message box growing, a call resizing or a panel opening changes the list's height, not its content.
  const scrollerResize = useRef<ResizeObserver | null>(null);
  async function loadNewerMessages() {
    const firstNewIndex = messages.length;
    const result = await messagesQuery.fetchNextPage();
    if (result.isFetchNextPageError) return;
    requestAnimationFrame(() => {
      messageListRef.current?.scrollToIndex({ index: firstNewIndex, align: 'start' });
    });
  }
  return (
    <div
      className="message-area"
      data-message-display={compact ? 'compact' : undefined}
      data-dragging={dragDepth > 0 || undefined}
      onDragEnter={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragDepth((depth) => depth + 1);
      }}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDragLeave={() => setDragDepth((depth) => Math.max(0, depth - 1))}
      onDrop={(event) => {
        if (!event.dataTransfer.files.length) return;
        event.preventDefault();
        setDragDepth(0);
        window.dispatchEvent(new CustomEvent('nexus:drop-files', { detail: [...event.dataTransfer.files] }));
      }}
    >
      {dragDepth > 0 && (
        <div className="drop-overlay" aria-hidden="true">
          <Upload size={30} />
          <strong>Drop to share</strong>
        </div>
      )}
      <div className="message-main">
        {requestChat && <MessageRequestBar conversation={requestChat} meId={me.id} notify={notify} />}
        <CountdownBar
          scope={selection}
          enabled={features.includes('countdowns')}
          meId={me.id}
          canManage={selection.type === 'conversation' || canModerate}
        />
        <OpenDrawGame messages={messages} me={me} users={users} />
        {gameOpen && (
          <NewGameDialog
            scope={selection}
            me={me}
            people={chatHere ? chatHere.members : mentionUsers}
            directOpponent={gameOpponent}
            open
            onClose={() => setGameOpen(false)}
          />
        )}
        <CountdownDialog
          key={countdownTitle ?? 'closed'}
          scope={countdownTitle !== null ? selection : null}
          initialTitle={countdownTitle ?? ''}
          onClose={() => setCountdownTitle(null)}
        />
        {notificationTarget && (
          <div
            className="notification-focus"
            role="region"
            aria-label={focusOrigin === 'search' ? 'Opened search result' : 'Opened notification'}
          >
            <div className="notification-focus-heading">
              <strong>{focusOrigin === 'search' ? 'Opened from search' : 'Opened from notifications'}</strong>
              <IconButton
                title={focusOrigin === 'search' ? 'Dismiss search preview' : 'Dismiss notification preview'}
                onClick={onClearNotificationTarget}
              >
                <X size={16} />
              </IconButton>
            </div>
            <span>
              {authorName(notificationTarget)} · {new Date(notificationTarget.createdAt).toLocaleString()}
              {notificationTarget.threadRootId ? ' · Thread reply' : ''}
            </span>
            <p>
              {spoilerSafePreview(notificationTarget.body, 300) ||
                (notificationTarget.attachments.length
                  ? `${notificationTarget.attachments.length} shared ${notificationTarget.attachments.length === 1 ? 'file' : 'files'}`
                  : 'Message')}
            </p>
            {notificationTarget.threadRootId ? (
              notificationThreadError ? (
                <Button
                  className="notification-focus-thread"
                  onClick={() => setNotificationThreadRetry((value) => value + 1)}
                >
                  Could not open thread. Retry
                </Button>
              ) : (
                <span role="status">{threadRoot ? 'Thread opened' : 'Opening thread…'}</span>
              )
            ) : notificationMessageIndex < 0 ? (
              <span role="status">
                {messagesQuery.isPending
                  ? 'Opening the exact message…'
                  : messagesQuery.data?.pages.some((page) => page.offline)
                    ? 'Host unavailable. This message is not in the local cache.'
                    : 'This message is no longer available.'}
              </span>
            ) : null}
            <Button className="notification-focus-thread" onClick={onClearNotificationTarget}>
              Jump to latest
            </Button>
          </div>
        )}
        {forum && channel && (
          <ForumView
            channel={channel}
            me={me}
            users={users}
            pending={pending}
            openPostId={threadRoot?.id ?? null}
            onOpen={setThreadRoot}
            onRetry={async (item) => {
              await retryMessage(item.clientNonce);
              onQueueChange();
              void flushQueue(me.id, onQueueChange);
            }}
            onDiscard={async (item) => {
              await discardMessage(item.clientNonce);
              onQueueChange();
            }}
          />
        )}
        {!forum && messagesQuery.isPending && <LoadingSpot label="Loading messages" />}
        {!forum && (messagesQuery.error || liveHistory.error) && (
          <div className="message-error">
            <AlertCircle size={18} />
            {(messagesQuery.error ?? liveHistory.error)?.message}
            <Button
              onClick={() =>
                messagesQuery.isFetchPreviousPageError
                  ? void messagesQuery.fetchPreviousPage()
                  : messagesQuery.isFetchNextPageError
                    ? void messagesQuery.fetchNextPage()
                    : !messagesQuery.data
                      ? void messagesQuery.refetch()
                      : liveHistory.retry()
              }
            >
              Retry
            </Button>
          </div>
        )}
        {!forum && !messagesQuery.isPending && !items.length && (
          <div className="conversation-intro">
            <div className="intro-icon">
              <OrbitLogo size={44} />
            </div>
            <h2>{intro.title}</h2>
            <p>{intro.text}</p>
            {!!deliveredReminders?.length && <ReminderCards reminders={deliveredReminders} />}
          </div>
        )}
        {!forum && (
          <UnreadBar
            shown={unreadBarShown}
            label={unreadLabel(
              unreadAtOpen,
              unreadFromId ? loadedById.get(unreadFromId)?.createdAt : undefined,
            )}
            busy={jumpingToUnread}
            onJump={() => setJumpingToUnread(true)}
            onMarkRead={markUnreadRead}
          />
        )}
        {!forum && !!items.length && (
          <Virtuoso
            ref={messageListRef}
            components={{ Footer: MessageHistoryFooter }}
            className="message-list"
            // 0.63.3: rows that turn out taller than guessed are corrected before the screen is drawn, so
            // scrolling up (and gliding to a replied-to message) no longer hops.
            skipAnimationFrameInResizeObserver
            data={items}
            firstItemIndex={firstItemIndex}
            computeItemKey={(_index, item) =>
              item.kind === 'message'
                ? (item.message.clientNonce ?? item.message.id)
                : item.pending.clientNonce
            }
            initialTopMostItemIndex={
              notificationMessageIndex >= 0
                ? notificationMessageIndex
                : restoreIndex >= 0
                  ? { index: restoreIndex, align: 'start' }
                  : { index: 'LAST', align: 'end' }
            }
            // 0.54: startReached counts the rows drawn above the view, so this must stay smaller than a page of
            // messages (50 rows) — otherwise every page that arrives asks for the next and the whole chat loads.
            increaseViewportBy={{ top: 500, bottom: 400 }}
            followOutput={(isAtBottom) =>
              !focusMessageId && (isAtBottom || stickToBottom.current || Date.now() < followUntil.current)
                ? 'auto'
                : false
            }
            totalListHeightChanged={keepAtBottom}
            scrollerRef={(element) => {
              const previous = scrollerRef.current;
              if (previous === element) return;
              previous?.removeEventListener('scroll', trackStick);
              previous?.removeEventListener('wheel', holdHover);
              for (const name of ['wheel', 'keydown', 'touchmove', 'pointerdown'])
                previous?.removeEventListener(name, releaseFollow);
              scrollerResize.current?.disconnect();
              scrollerRef.current = element instanceof HTMLElement ? element : null;
              scrollerRef.current?.addEventListener('scroll', trackStick, { passive: true });
              scrollerRef.current?.addEventListener('wheel', holdHover, { passive: true });
              for (const name of ['wheel', 'keydown', 'touchmove', 'pointerdown'])
                scrollerRef.current?.addEventListener(name, releaseFollow, { passive: true });
              if (scrollerRef.current && typeof ResizeObserver === 'function') {
                scrollerResize.current = new ResizeObserver(() => keepAtBottomRef.current());
                scrollerResize.current.observe(scrollerRef.current);
              }
            }}
            atBottomStateChange={setAtBottom}
            atBottomThreshold={160}
            startReached={() => {
              // 0.63.3: not while gliding to a replied-to message (rows arriving above made it hop); after it.
              if (glide.current) olderAfterGlide.current = true;
              else loadOlder();
            }}
            itemContent={(index, item) => {
              const previous = items[index - (1_000_000 - olderMessageCount) - 1];
              const row =
                item.kind === 'message' && item.message.kind === 'call' && item.message.call ? (
                  <CallEventRow
                    message={item.message}
                    call={item.message.call}
                    previous={previous?.kind === 'message' ? previous.message : undefined}
                    me={me}
                    users={users}
                    inCall={inCall}
                    onJoin={onJoinCall}
                    onVisible={
                      serverFetchedIds.has(item.message.id) ? () => markRead(item.message) : undefined
                    }
                  />
                ) : item.kind === 'message' && item.message.birthday && !item.message.deletedAt ? (
                  <BirthdayRow
                    message={item.message}
                    users={users}
                    me={me}
                    onWish={(text) =>
                      void send(text, [], [], [], []).catch(() => notify('Could not send it'))
                    }
                  />
                ) : item.kind === 'message' && item.message.event ? (
                  <GroupEventRow
                    message={item.message}
                    event={item.message.event}
                    previous={previous?.kind === 'message' ? previous.message : undefined}
                    me={me}
                    users={users}
                    onVisible={
                      serverFetchedIds.has(item.message.id) ? () => markRead(item.message) : undefined
                    }
                  />
                ) : item.kind === 'message' ? (
                  <MessageRow
                    message={item.message}
                    previous={previous?.kind === 'message' ? previous.message : undefined}
                    me={me}
                    users={users}
                    onSelectChannel={openMentionChannel}
                    onReply={() => setReplyTo(item.message)}
                    onEdit={() => setEditing(item.message)}
                    onForward={() => setForwarding(item.message)}
                    onThread={() => setThreadRoot(item.message)}
                    onAction={(type, options) => void action(item.message, type, options)}
                    onVisible={
                      serverFetchedIds.has(item.message.id) ? () => markRead(item.message) : undefined
                    }
                    isNotificationTarget={notificationTarget?.id === item.message.id}
                    canModerate={canModerate}
                    canReact={channel?.canReact ?? canSend}
                    replied={item.message.replyTo ? replyOf(item.message) : undefined}
                    onJumpToReply={item.message.replyTo ? () => jumpToMessage(item.message) : undefined}
                  />
                ) : (
                  <PendingCard
                    pending={item.pending}
                    previous={
                      previous?.kind === 'message'
                        ? {
                            authorId: previous.message.bot ? '' : previous.message.author.id,
                            at: previous.message.createdAt,
                            call: previous.message.kind === 'call',
                          }
                        : previous?.kind === 'pending'
                          ? { authorId: me.id, at: previous.pending.createdLocal, call: false }
                          : undefined
                    }
                    me={me}
                    onRetry={async () => {
                      await retryMessage(item.pending.clientNonce);
                      onQueueChange();
                      void flushQueue(me.id, onQueueChange);
                    }}
                    onDiscard={async () => {
                      await discardMessage(item.pending.clientNonce);
                      onQueueChange();
                    }}
                  />
                );
              // 0.59 bugs (#9): reminders that went off after this message (only you see them).
              const reminders = item.kind === 'message' ? remindersAfter.get(item.message.id) : undefined;
              // 0.62 (#17): a "New" line above the first message you hadn't read when you opened the chat.
              const unreadLine = item.kind === 'message' && item.message.id === unreadFromId && (
                <UnreadDivider onSeen={unreadSeen ? undefined : () => setUnreadSeen(true)} />
              );
              return reminders || unreadLine ? (
                <>
                  {reminders?.before && <ReminderCards reminders={reminders.before} />}
                  {unreadLine}
                  {row}
                  {reminders?.after && <ReminderCards reminders={reminders.after} />}
                </>
              ) : (
                row
              );
            }}
          />
        )}
        <AnimatePresence>
          {!forum &&
            !!items.length &&
            ((!atBottom && (farUp || messagesQuery.hasNextPage || newCount > 0)) || !!focusMessageId) && (
              <motion.div
                className="jump-to-present"
                data-new={newCount > 0 || undefined}
                initial={{ opacity: 0, y: 12, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 12, scale: 0.96 }}
                transition={{ type: 'spring', stiffness: 420, damping: 30 }}
              >
                {/* 0.53 (#31): how many new messages came in while you were up here. */}
                <span>
                  {newCount > 0
                    ? `${newCount > 99 ? '99+' : newCount} new message${newCount === 1 ? '' : 's'}`
                    : "You're viewing older messages"}
                </span>
                <Button onClick={jumpToPresent}>
                  {newCount > 0 ? 'Read them' : 'Jump to present'} <ChevronsDown size={16} />
                </Button>
              </motion.div>
            )}
        </AnimatePresence>
        {!forum && focusMessageId && messagesQuery.hasNextPage && (
          <Button
            className="history-load-newer"
            disabled={messagesQuery.isFetchingNextPage}
            onClick={() => void loadNewerMessages()}
          >
            {messagesQuery.isFetchingNextPage ? 'Loading newer messages…' : 'Load newer messages'}
          </Button>
        )}
        <TypingLine selection={selection} users={users} />
        {/* 0.53 (#37): messages you scheduled here, waiting to go out. */}
        <ScheduledBar scope={selection} enabled={schedulingSupported} notify={notify} />
        {/* 0.60 bugs (#4): the game being played here stays at the bottom, above the message box. */}
        <GameDock
          scope={selection}
          me={me}
          users={users}
          enabled={features.includes('chat-games') && !forum}
        />
        <ScheduleDialog
          key={scheduling?.key ?? 'closed'}
          body={scheduling?.body ?? null}
          scope={selection}
          onClose={() => setScheduling(null)}
          onScheduled={() => {
            scheduling?.clear();
            setScheduling(null);
          }}
          onResult={(ok) => {
            if (ok) void queryClient.invalidateQueries({ queryKey: ['scheduled'] });
            else scheduling?.restore();
          }}
          notify={notify}
        />
        {forum && canSend && !editing && (
          <input
            className="forum-title-input"
            value={forumTitle}
            maxLength={100}
            onChange={(event) => setForumTitle(event.target.value)}
            placeholder="New post title"
            aria-label="New post title"
          />
        )}
        {/* 0.62 (#12, #4): the rules to accept first; a timeout instead of the message box. */}
        {mentionServer?.rules?.mustAccept ? (
          <RulesGate server={mentionServer} />
        ) : mentionServer?.timeoutUntil && mentionServer.timeoutUntil > Date.now() ? (
          <p className="permission-notice">
            You’re timed out in this server until{' '}
            {new Date(mentionServer.timeoutUntil).toLocaleString(undefined, {
              weekday: 'short',
              hour: '2-digit',
              minute: '2-digit',
            })}
            . You can still read.
          </p>
        ) : canSend ? (
          <Composer
            selection={selection}
            userId={me.id}
            users={mentionUsers}
            channels={mentionChannels}
            replyTo={replyTo}
            editing={editing}
            slowMode={channel?.slowMode && !canModerate ? channel.slowMode : 0}
            filter={canModerate ? undefined : mentionServer?.filter}
            onRemind={
              features.includes('reminders')
                ? (text, dueAt) => setReminder(selection, text, dueAt)
                : undefined
            }
            onCountdown={mayCountdown ? (title) => setCountdownTitle(title) : undefined}
            onPlayGame={
              features.includes('chat-games') && !forum && !(chatHere && chatHere.members.length < 2)
                ? () => setGameOpen(true)
                : undefined
            }
            onSchedule={(body, clear, restore) => {
              if (!schedulingSupported)
                return notify('This server can’t schedule messages yet — it needs the 0.53 server update.');
              setScheduling({ body, clear, restore, key: crypto.randomUUID() });
            }}
            onCancel={() => {
              setReplyTo(null);
              setEditing(null);
            }}
            onSend={send}
            onDeleteEdited={(message) => {
              setEditing(null);
              void action(message, 'delete');
            }}
            onEditLast={() => {
              const last = [...messages]
                .reverse()
                .find((m) => m.author.id === me.id && !m.deletedAt && !m.bot && !!m.body.trim());
              if (last) setEditing(last);
            }}
            onJumpToPresent={jumpToPresent}
            notify={notify}
            canMentionEveryone={selection.type === 'conversation' || canModerate}
            placeholder={
              forum
                ? 'Write your post…'
                : selection.type === 'conversation' &&
                    data.conversations.find((conversation) => conversation.id === selection.id)?.members
                      .length === 1
                  ? 'Write a note to yourself'
                  : channel
                    ? `Message #${channel.name}`
                    : undefined
            }
          />
        ) : (
          <p className="permission-notice">
            {channel?.announcement
              ? 'This is an announcements channel — only owners and admins post here. Press “Got it” on what you’ve read.'
              : channel?.readOnly
                ? 'This channel is read-only — only owners and admins post here.'
                : 'You can read this channel, but you do not have permission to send messages.'}
          </p>
        )}
      </div>
      {threadRoot && (
        <ThreadPanel
          key={threadRoot.id}
          rootId={threadRoot.id}
          fallbackRoot={threadRoot}
          selection={selection}
          me={me}
          users={users}
          mentionUsers={mentionUsers}
          channels={mentionChannels}
          onSelectChannel={openMentionChannel}
          queueVersion={queueVersion}
          canSend={canSend}
          onQueueChange={onQueueChange}
          onForward={setForwarding}
          canModerate={canModerate}
          filter={canModerate ? undefined : mentionServer?.filter}
          onClose={() => setThreadRoot(null)}
          acknowledgeDelivered={acknowledgeDelivered}
          markRead={markRead}
          notify={notify}
          notificationTargetId={notificationTarget?.threadRootId ? notificationTarget.id : null}
          onClearNotificationTarget={onClearNotificationTarget}
        />
      )}
      <ForwardDialog message={forwarding} onClose={() => setForwarding(null)} data={data} notify={notify} />
      <ReactionDialog
        message={reacting}
        userId={me.id}
        onClose={() => setReacting(null)}
        onUpdated={() => {
          requestRefresh(['messages', selection.type, selection.id]);
        }}
      />
    </div>
  );
}

/** "Orbit is typing…", "Orbit and Nova are typing…", "Several people are typing…" */
function TypingLine({ selection, users }: { selection: NonNullable<Selection>; users: User[] }) {
  const typing = useTypingUsers(selection);
  const names = typing.map((id) => users.find((user) => user.id === id)?.displayName ?? 'Someone');
  const text =
    names.length === 0
      ? ''
      : names.length === 1
        ? `${names[0]} is typing…`
        : names.length === 2
          ? `${names[0]} and ${names[1]} are typing…`
          : names.length === 3
            ? `${names[0]}, ${names[1]} and ${names[2]} are typing…`
            : 'Several people are typing…';
  return (
    <div className="typing-line" role="status" aria-live="polite" data-active={!!text}>
      {text && (
        <>
          <span className="typing-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>{text}</span>
        </>
      )}
    </div>
  );
}

/** A call in a conversation, shown in the timeline instead of a normal message. */
/** 0.50: a group update line — someone left or was removed, the group was renamed, new picture or owner. */
function GroupEventRow({
  message,
  event,
  previous,
  me,
  users,
  onVisible,
}: {
  message: Message;
  event: GroupEvent;
  previous?: Message;
  me: User;
  users: User[];
  onVisible?: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useReadWhenVisible(rowRef, onVisible);
  const name = (id: string) =>
    id === me.id ? 'You' : (users.find((user) => user.id === id)?.displayName ?? 'Someone');
  const text =
    event.type === 'left'
      ? `${name(event.actorId)} left the group${event.newOwnerId ? ` · ${name(event.newOwnerId)} is now the owner` : ''}`
      : event.type === 'removed'
        ? `${name(event.actorId)} removed ${name(event.targetId)} from the group`
        : event.type === 'renamed'
          ? `${name(event.actorId)} renamed the group to “${event.name}”`
          : event.type === 'icon'
            ? `${name(event.actorId)} ${event.removed ? 'removed the group picture' : 'changed the group picture'}`
            : event.type === 'added'
              ? `${name(event.actorId)} added ${listNames(event.targetIds.map(name))} to the group`
              : event.type === 'settings'
                ? `${name(event.actorId)} changed the group settings · ${event.membersCanAdd ? 'everyone' : 'only the owner'} can add people, ${event.membersCanEdit ? 'everyone' : 'only the owner'} can change the name and picture`
                : `${name(event.actorId)} made ${name(event.targetId)} the group owner`;
  const icon =
    event.type === 'left' ? (
      <LogOut size={15} />
    ) : event.type === 'removed' ? (
      <UserMinus size={15} />
    ) : event.type === 'renamed' ? (
      <Pencil size={15} />
    ) : event.type === 'icon' ? (
      <Image size={15} />
    ) : event.type === 'added' ? (
      <UserPlus size={15} />
    ) : event.type === 'settings' ? (
      <Settings size={15} />
    ) : (
      <Crown size={15} />
    );
  const sameDay = previous && date(previous.createdAt) === date(message.createdAt);
  return (
    <div className="message-block">
      {!sameDay && (
        <div className="date-divider">
          <span>{date(message.createdAt)}</span>
        </div>
      )}
      <div ref={rowRef} className="call-event-row group-event-row" data-message-id={message.id}>
        <span className="call-event-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="call-event-text">{text}</span>
        <time className="call-event-time" dateTime={new Date(message.createdAt).toISOString()}>
          {time(message.createdAt)}
        </time>
      </div>
    </div>
  );
}

function CallEventRow({
  message,
  call,
  previous,
  me,
  users,
  inCall,
  onJoin,
  onVisible,
}: {
  message: Message;
  call: CallEventInfo;
  previous?: Message;
  me: User;
  users: User[];
  inCall: boolean;
  onJoin?: () => void;
  onVisible?: () => void;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  useReadWhenVisible(rowRef, onVisible);
  const ongoing = call.endedAt === null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ongoing) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [ongoing]);
  const starter = users.find((user) => user.id === message.author.id) ?? message.author;
  const mine = starter.id === me.id;
  const starterName = mine ? 'You' : starter.displayName;
  const joined = call.participantIds.includes(me.id);
  const kind = call.video ? 'video call' : 'call';
  const answered = call.participantIds.some((id) => id !== starter.id);
  const missed = !ongoing && !joined;
  const text = ongoing
    ? `${starterName} started a ${kind}`
    : missed
      ? `Missed ${kind} from ${starter.displayName}`
      : mine && !answered
        ? `You started a ${kind} · no answer · call ended`
        : `${starterName} started a ${kind} · call ended after ${formatCallDuration(call.durationMs ?? 0)}`;
  const sameDay = previous && date(previous.createdAt) === date(message.createdAt);
  return (
    <div className="message-block">
      {!sameDay && (
        <div className="date-divider">
          <span>{date(message.createdAt)}</span>
        </div>
      )}
      <div
        ref={rowRef}
        className={`call-event-row ${ongoing ? 'ongoing' : ''} ${missed ? 'missed' : ''}`}
        data-message-id={message.id}
      >
        <span className="call-event-icon" aria-hidden="true">
          {missed ? <PhoneMissed size={16} /> : <Phone size={16} />}
        </span>
        <span className="call-event-text">
          {text}
          {ongoing && <span className="call-event-timer"> · {formatElapsed(now - call.startedAt)}</span>}
        </span>
        <time className="call-event-time" dateTime={new Date(message.createdAt).toISOString()}>
          {time(message.createdAt)}
        </time>
        {ongoing && !inCall && onJoin && (
          <Button className="call-event-join" onClick={onJoin}>
            Join
          </Button>
        )}
      </div>
    </div>
  );
}
