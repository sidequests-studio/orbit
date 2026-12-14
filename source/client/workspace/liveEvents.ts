// 0.80.5 (the Workspace split, part 2): the live connection — messages, calls, presence, badges and the rest the
// server sends while Orbit is open. Moved out of Workspace.tsx as it was; Workspace's effect calls it with the values
// it uses, with the same dependencies as before.
import { io, type Socket } from 'socket.io-client';
import { createLiveRefresh } from '../liveRefresh';
import {
  BADGE_CHECK_MS,
  BADGE_SOON_MS,
  readCountsOf,
  withReadCounts,
  type NewMessageNotice,
  withNewMessage,
  isForYou,
} from '../badgeUpdates';
import {
  type Bootstrap,
  type VoiceMemberState,
  type User,
  type Server,
  type Conversation,
  type Message,
} from '../../shared/types';
import { setLiveSocket } from '../liveSocket';
import { listenForTyping } from '../typing';
import { alertAllowed } from '../focus';
import { chatNotifyLevel } from '../chatNotify';
import { serverMutedNow, readVoiceRoom, speakersOf } from './calls';
import { isAppVisible, requestAttention, canNotify, desktopNotification } from '../desktop';
import { playNotificationSound } from '../notificationSounds';
import { pushCovers } from '../push';
import { noteLiveConnection } from '../problemLog';
import { checkNewSignIns } from '../AccountSecurity';
import { wakeQueue } from '../offline';
import { clearSpeaking, setRoomSpeakers, setSpeaking } from '../speakingNow';
import { voiceKey } from './shared';
import { e2eeEvent } from '../e2ee';
import { type Selection } from '../store';

export type IncomingCall = {
  invitationId: string;
  conversationId: string;
  fromUserId: string;
  video: boolean;
  sentAt: number;
  expiresAt: number;
  receivedAt: number;
};

/** What startLiveEvents uses from the Workspace component (as it was when the effect ran). */
export type StartLiveEventsContext = {
  acceptedInvitationEvents: import('react').RefObject<Set<string>>;
  addPingRef: import('react').RefObject<
    (type: 'channel' | 'conversation', scopeId: string, authorId: string, everyone: boolean) => void
  >;
  alertContext: import('react').RefObject<{
    selection: Selection;
    notificationsOpen: boolean;
    users: User[];
    servers: Server[];
  }>;
  callRoomRef: import('react').RefObject<{
    type: 'channel' | 'conversation';
    id: string;
    video: boolean;
  } | null>;
  data: Bootstrap;
  declinedInvitationEvents: import('react').RefObject<Set<string>>;
  inboxState: import('react').RefObject<{ count: number; forYouOnly: boolean }>;
  liveRefreshRef: import('react').RefObject<{
    enqueue(queryKey: import('@tanstack/react-query').QueryKey): void;
    dispose(): void;
  } | null>;
  markRingtoneHandled: (invitationId: string) => void;
  mediaPreferencesRef: import('react').RefObject<import('../mediaPreferences').MediaPreferences>;
  notificationPrefs: import('react').RefObject<{
    conversations: Conversation[];
    enabled: boolean;
    status: 'online' | 'idle' | 'dnd' | 'invisible';
    hiddenIds: string[];
  }>;
  outgoingInvitationId: import('react').RefObject<string | null>;
  outgoingInviteRoomSeen: import('react').RefObject<boolean>;
  pendingInvitationAction: import('react').RefObject<string | null>;
  queryClient: import('@tanstack/react-query').QueryClient;
  requestLiveRefresh: (key: readonly unknown[]) => void | undefined;
  ringingInvitationId: import('react').RefObject<string | null>;
  setConnected: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setEditedChannelMention: import('react').Dispatch<
    import('react').SetStateAction<{ id: string; sequence: number } | null>
  >;
  setIncomingCalls: import('react').Dispatch<import('react').SetStateAction<IncomingCall[]>>;
  setNotificationTarget: import('react').Dispatch<import('react').SetStateAction<Message | null>>;
  setPresence: import('react').Dispatch<import('react').SetStateAction<Set<string>>>;
  setQueueVersion: import('react').Dispatch<import('react').SetStateAction<number>>;
  setSocket: import('react').Dispatch<import('react').SetStateAction<Socket | null>>;
  setVoiceRooms: import('react').Dispatch<import('react').SetStateAction<Record<string, VoiceMemberState[]>>>;
  setWhispers: import('react').Dispatch<import('react').SetStateAction<Record<string, string>>>;
  stopIncomingRingtone: () => void;
  voicePresenceRef: import('react').RefObject<boolean>;
};

export function startLiveEvents({
  acceptedInvitationEvents,
  addPingRef,
  alertContext,
  callRoomRef,
  data,
  declinedInvitationEvents,
  inboxState,
  liveRefreshRef,
  markRingtoneHandled,
  mediaPreferencesRef,
  notificationPrefs,
  outgoingInvitationId,
  outgoingInviteRoomSeen,
  pendingInvitationAction,
  queryClient,
  requestLiveRefresh,
  ringingInvitationId,
  setConnected,
  setEditedChannelMention,
  setIncomingCalls,
  setNotificationTarget,
  setPresence,
  setQueueVersion,
  setSocket,
  setVoiceRooms,
  setWhispers,
  stopIncomingRingtone,
  voicePresenceRef,
}: StartLiveEventsContext) {
  // 0.56: WebSocket first (polling first meant five extra requests per connect, through the desktop relay);
  // polling stays as the fallback where WebSockets are blocked.
  const live = io({
    withCredentials: true,
    autoConnect: true,
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
  });
  const refresh = createLiveRefresh(queryClient);
  liveRefreshRef.current = refresh;
  // 0.79: badges and the chat list's order follow the live notices (client/badgeUpdates.ts). The start-up data is
  // fetched again right away only when a notice can't be applied here, and otherwise at most once a minute after
  // changes (soon after a deletion), as a safety net against a missed or miscounted notice.
  let badgesChanged = false;
  let badgeSoon: ReturnType<typeof setTimeout> | undefined;
  const reloadBadges = () => {
    badgesChanged = false;
    clearTimeout(badgeSoon);
    badgeSoon = undefined;
    refresh.enqueue(['bootstrap']);
  };
  const badgeCheck = setInterval(() => {
    if (badgesChanged) reloadBadges();
  }, BADGE_CHECK_MS);
  const checkBadgesSoon = () => {
    badgesChanged = true;
    badgeSoon ??= setTimeout(reloadBadges, BADGE_SOON_MS);
  };
  const applyToStartup = (update: (current: Bootstrap) => Bootstrap | null) => {
    const current = queryClient.getQueryData<Bootstrap>(['bootstrap']);
    const next = current ? update(current) : null;
    if (!next) return reloadBadges();
    if (next !== current) queryClient.setQueryData(['bootstrap'], next);
    badgesChanged = true;
  };
  /** The inbox count can only drop when it isn't zero; an open inbox list shows every change. */
  const inboxMayChange = () =>
    inboxState.current.count > 0 ||
    !inboxState.current.forYouOnly ||
    queryClient.getQueryCache().findAll({ queryKey: ['notifications', 'feed'], type: 'active' }).length > 0;
  setSocket(live);
  setLiveSocket(live);
  const stopTypingListener = listenForTyping(live, data.me.id);
  const onSessionRenewed = () => {
    live.disconnect();
    live.connect();
  };
  window.addEventListener('nexus:session-renewed', onSessionRenewed);
  const onNavigation = (event?: { reason?: string; type?: string; id?: string }) => {
    if (event?.reason === 'read') {
      const counts = readCountsOf(event);
      if (counts) applyToStartup((current) => withReadCounts(current, counts));
      else refresh.enqueue(['bootstrap']);
      if (!counts || inboxMayChange()) refresh.enqueue(['notifications']);
      return;
    }
    if (event?.reason === 'message') {
      // 0.79: a message in a chat this app lists is counted from its own notice (message:changed).
      const listed =
        !!event.id &&
        !!queryClient
          .getQueryData<Bootstrap>(['bootstrap'])
          ?.conversations.some((conversation) => conversation.id === event.id && !conversation.hidden);
      if (!listed) {
        refresh.enqueue(['bootstrap']);
        refresh.enqueue(['notifications']);
      }
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    void queryClient.invalidateQueries({ queryKey: ['members'] });
    void queryClient.invalidateQueries({ queryKey: ['mentionable-users'] });
    // 0.50: blocking from another window or device updates the blocked-message rows too.
    void queryClient.invalidateQueries({ queryKey: ['blocks'] });
    requestLiveRefresh(['notifications']);
    requestLiveRefresh(['call-history']);
  };
  const onUserUpdated = () => {
    onNavigation();
    // 0.60 bugs (#1): an open profile's games follow too (a game started, ended, or its player went invisible).
    refresh.enqueue(['games']);
    refresh.enqueue(['messages']);
    refresh.enqueue(['threads']);
    refresh.enqueue(['scope-files']);
    refresh.enqueue(['scope-activity']);
    refresh.enqueue(['search']);
  };
  /**
   * A new message for you: a sound (direct messages, mentions, @everyone) unless you're looking at
   * that chat, a desktop notification with the sender's name when Orbit isn't the active window,
   * and a flashing taskbar button. Nothing in Do not disturb or for muted chats (unless mentioned).
   */
  const showDesktopNotification = (
    type: 'channel' | 'conversation',
    id: string,
    authorId: string | undefined,
    body: string,
    important = type === 'conversation',
    /** 0.81 (release): a bot's post — stored under the owner, it's the bot's name that shows. */
    botName?: string,
  ) => {
    const prefs = notificationPrefs.current;
    if (!authorId || authorId === data.me.id || prefs.status === 'dnd') return;
    // 0.59 (#16, #17): focus mode and quiet hours let only your chosen people through.
    if (!alertAllowed(data.me.id, authorId)) return;
    // Chats hidden behind your PIN never make a sound or pop up.
    if (type === 'conversation' && prefs.hiddenIds.includes(id)) return;
    const muted =
      type === 'conversation' &&
      prefs.conversations.some((conversation) => conversation.id === id && conversation.muted);
    if (muted && !body.includes('mentioned')) return;
    // 0.62 (#15): this chat's own choice — muted for a while, or only @mentions.
    const level = chatNotifyLevel(data.me.id, { type, id });
    if (level === 'none' || (level === 'mentions' && !/mentioned/i.test(body))) return;
    const view = alertContext.current;
    // 0.53 (#20): a muted server stays quiet — except pings (mentions, @everyone), which still come through.
    if (
      type === 'channel' &&
      !important &&
      view.servers.some(
        (server) => serverMutedNow(server) && server.channels.some((channel) => channel.id === id),
      )
    )
      return;
    const focused = document.hasFocus() && isAppVisible();
    const looking =
      focused && !view.notificationsOpen && view.selection?.type === type && view.selection.id === id;
    // 0.57 (#19): a DM from a friend with their own sound plays that sound.
    if (important && !looking)
      playNotificationSound(
        data.me.id,
        mediaPreferencesRef.current.speakerId,
        undefined,
        undefined,
        type === 'conversation' ? authorId : undefined,
      );
    if (focused) return;
    if (important) requestAttention();
    if (!prefs.enabled || !canNotify() || pushCovers()) return;
    const author = botName ?? view.users.find((user) => user.id === authorId)?.displayName ?? 'Someone';
    const server =
      type === 'channel' ? view.servers.find((entry) => entry.channels.some((c) => c.id === id)) : null;
    const channel = server?.channels.find((entry) => entry.id === id);
    const title = channel ? `${author} · #${channel.name} (${server?.name})` : author;
    desktopNotification(title.slice(0, 100), body, 'message', `${type}:${id}`);
  };
  const onMessage = ({
    type,
    id,
    messageId,
    kind,
    authorId,
    threadRootId,
    mentionUserIds,
    everyone,
    replyToAuthorId,
    createdAt,
    deleted,
    request,
    botName,
  }: {
    type: 'channel' | 'conversation';
    id: string;
    messageId?: string;
    kind?: 'created' | 'updated';
    authorId?: string;
    threadRootId?: string | null;
    mentionUserIds?: string[];
    /** The message mentions @everyone (session 5 hosts). */
    everyone?: boolean;
    /** 0.79 hosts: whose message a new one replies to, and its time. */
    replyToAuthorId?: string;
    createdAt?: number;
    /** 0.79 hosts: the change was a deletion. */
    deleted?: boolean;
    /** 0.81 hosts: a new message in a chat that is still a message request for you. */
    request?: boolean;
    botName?: string;
  }) => {
    // 0.81 (release): a message request shows when opened and in its list — no badge, sound or notification.
    if (request) {
      refresh.enqueue(['messages', type, id]);
      refresh.enqueue(['bootstrap']);
      return;
    }
    if (kind === 'updated')
      setNotificationTarget((current) =>
        current?.scopeType === type &&
        current.scopeId === id &&
        (messageId === current.id || messageId === current.threadRootId)
          ? null
          : current,
      );
    refresh.enqueue(['messages', type, id]);
    refresh.enqueue(['search']);
    refresh.enqueue(['scope-files', type, id]);
    refresh.enqueue(['scope-activity', type, id]);
    refresh.enqueue(['pins', type, id]);
    // A game's moves (and a new game) come as changes; a plain new message can't change it.
    if (kind !== 'created') refresh.enqueue(['active-game', type, id]);
    // 0.79: badges follow the notice; the inbox is fetched only when this message can change it.
    const notice: NewMessageNotice = {
      type,
      id,
      authorId,
      mentionUserIds,
      everyone,
      replyToAuthorId,
      createdAt,
    };
    if (kind === 'created') applyToStartup((current) => withNewMessage(current, notice, data.me.id));
    else if (deleted) checkBadgesSoon();
    else badgesChanged = true;
    if ((kind === 'created' ? isForYou(notice, data.me.id) || !authorId : false) || inboxMayChange())
      refresh.enqueue(['notifications']);
    if (kind === 'created') {
      const mentioned = !!mentionUserIds?.includes(data.me.id);
      if (
        (mentioned || everyone) &&
        authorId &&
        authorId !== data.me.id &&
        alertAllowed(data.me.id, authorId) &&
        chatNotifyLevel(data.me.id, { type, id }) !== 'none'
      )
        addPingRef.current(type, id, authorId, !!everyone && !mentioned);
      showDesktopNotification(
        type,
        id,
        authorId,
        mentioned
          ? 'You were mentioned'
          : everyone
            ? 'Mentioned @everyone'
            : threadRootId
              ? 'Replied in a thread'
              : type === 'conversation'
                ? 'Sent you a message'
                : 'New message',
        type === 'conversation' || mentioned || !!everyone,
        botName,
      );
    }
  };
  const onMentionCreated = ({
    type,
    id,
    authorId,
  }: {
    type: 'channel' | 'conversation';
    id: string;
    authorId: string;
  }) => {
    requestLiveRefresh(['notifications']);
    // 0.79: an edit that mentions you changes that chat's "for you" badge (and a chat's unread): check soon.
    checkBadgesSoon();
    if (type === 'channel')
      setEditedChannelMention((previous) => ({ id, sequence: (previous?.sequence ?? 0) + 1 }));
    showDesktopNotification(type, id, authorId, 'You were mentioned in an edited message', true);
  };
  const onPresence = ({ userId, online }: { userId: string; online: boolean }) =>
    setPresence((previous) => {
      const next = new Set(previous);
      if (online) next.add(userId);
      else next.delete(userId);
      return next;
    });
  const onIncomingCall = (invite: Omit<IncomingCall, 'receivedAt'>) => {
    if (invite.fromUserId === data.me.id) return;
    const prefs = notificationPrefs.current;
    const canNotify =
      prefs.enabled &&
      prefs.status !== 'dnd' &&
      alertAllowed(data.me.id, invite.fromUserId) &&
      !prefs.conversations.some(
        (conversation) => conversation.id === invite.conversationId && conversation.muted,
      );
    if (!canNotify || callRoomRef.current) markRingtoneHandled(invite.invitationId);
    if (callRoomRef.current?.type === 'conversation' && callRoomRef.current.id === invite.conversationId) {
      void (async () => {
        try {
          const checked = (await live.timeout(5000).emitWithAck('call:check', {
            invitationId: invite.invitationId,
          })) as { ok?: boolean };
          if (!checked.ok) return;
          if (
            callRoomRef.current?.type !== 'conversation' ||
            callRoomRef.current.id !== invite.conversationId
          ) {
            live.emit('call:release', { invitationId: invite.invitationId });
            setIncomingCalls((current) =>
              [
                ...current.filter((existing) => existing.invitationId !== invite.invitationId),
                { ...invite, receivedAt: Date.now() },
              ].slice(-3),
            );
            return;
          }
          const resolved = (await live.timeout(5000).emitWithAck('call:resolve', {
            invitationId: invite.invitationId,
            decision: 'accept',
          })) as { ok?: boolean };
          if (!resolved.ok) live.emit('call:release', { invitationId: invite.invitationId });
        } catch {
          live.emit('call:release', { invitationId: invite.invitationId });
        }
      })();
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    setIncomingCalls((current) =>
      [
        ...current.filter((existing) => existing.invitationId !== invite.invitationId),
        { ...invite, receivedAt: Date.now() },
      ].slice(-3),
    );
    // Do not disturb: the call card still shows, but no pop-up or flashing taskbar.
    if (
      canNotify &&
      !pushCovers() &&
      notificationPrefs.current.status !== 'dnd' &&
      notificationPrefs.current.enabled &&
      !(document.hasFocus() && isAppVisible())
    ) {
      requestAttention();
      const caller =
        alertContext.current.users.find((user) => user.id === invite.fromUserId)?.displayName ?? 'Someone';
      desktopNotification(
        `${caller} is calling you`.slice(0, 100),
        invite.video
          ? 'Incoming video call — open Orbit to answer'
          : 'Incoming voice call — open Orbit to answer',
        'call',
        `conversation:${invite.conversationId}`,
      );
    }
  };
  live.on('connect', () => {
    noteLiveConnection(`connected (${live.io.engine?.transport?.name ?? 'unknown'})`);
    setConnected(true);
    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    checkNewSignIns(data.me.id); // Day 2 #7: sign-ins made while this app was closed or offline
    requestLiveRefresh(['notifications']);
    requestLiveRefresh(['call-history']);
    refresh.enqueue(['messages']);
    refresh.enqueue(['threads']);
    refresh.enqueue(['scope-files']);
    refresh.enqueue(['scope-activity']);
    refresh.enqueue(['search']);
    void wakeQueue(data.me.id, () => setQueueVersion((v) => v + 1));
  });
  live.on('disconnect', (reason) => {
    noteLiveConnection(`disconnected: ${reason}`);
    stopIncomingRingtone();
    setConnected(false);
    outgoingInvitationId.current = null;
    outgoingInviteRoomSeen.current = false;
    // Voice presence is resent as a snapshot after reconnecting; until then it may be stale.
    setVoiceRooms({});
    clearSpeaking();
  });
  live.on('voice:snapshot', (rooms: unknown) => {
    if (!voicePresenceRef.current || !Array.isArray(rooms)) return;
    const next: Record<string, VoiceMemberState[]> = {};
    clearSpeaking();
    for (const value of rooms) {
      const room = readVoiceRoom(value);
      if (!room?.members.length) continue;
      next[voiceKey(room.type, room.id)] = room.members;
      setRoomSpeakers(voiceKey(room.type, room.id), speakersOf(value));
    }
    setVoiceRooms(next);
  });
  // 0.59 bugs (#2.3): someone in a call started or stopped talking.
  live.on(
    'voice:speaking',
    (value: { type?: unknown; id?: unknown; userId?: unknown; speaking?: unknown }) => {
      if ((value?.type !== 'channel' && value?.type !== 'conversation') || typeof value.id !== 'string')
        return;
      if (typeof value.userId !== 'string') return;
      setSpeaking(voiceKey(value.type, value.id), value.userId, value.speaking === true);
    },
  );
  live.on('voice:whisper', (value: { type?: unknown; id?: unknown; from?: unknown; active?: unknown }) => {
    if ((value?.type !== 'channel' && value?.type !== 'conversation') || typeof value.id !== 'string') return;
    if (typeof value.from !== 'string') return;
    const room = voiceKey(value.type, value.id);
    const from = value.from;
    setWhispers((current) => {
      if (value.active === true) return current[from] === room ? current : { ...current, [from]: room };
      if (!(from in current)) return current;
      const next = { ...current };
      delete next[from];
      return next;
    });
  });
  live.on('voice:state', (value: unknown) => {
    const room = voicePresenceRef.current ? readVoiceRoom(value) : null;
    if (!room) return;
    const key = voiceKey(room.type, room.id);
    setRoomSpeakers(key, speakersOf(value));
    setVoiceRooms((current) => {
      if (room.members.length) return { ...current, [key]: room.members };
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  });
  live.on('navigation:updated', onNavigation);
  // Day 2 #7: someone signed in to this account somewhere else (or a device was signed out).
  live.on('account:sessions', () => checkNewSignIns(data.me.id));
  live.on('message:changed', onMessage);
  live.on('mention:created', onMentionCreated);
  live.on('thread:changed', ({ rootId }: { rootId: string }) => {
    refresh.enqueue(['threads', rootId]);
  });
  // 0.68: encryption — a chat's keys arrived, someone's keys changed, a device of yours asks for the keys.
  live.on('e2ee:chat-keys', (payload: { chatId: string }) => e2eeEvent('chat-keys', payload));
  live.on('e2ee:keys-wanted', (payload: { chatId: string }) => e2eeEvent('keys-wanted', payload));
  live.on('e2ee:account-changed', (payload: { userId: string }) => e2eeEvent('account-changed', payload));
  live.on('e2ee:device-request', () => e2eeEvent('device-request', {}));
  // 0.53 (#37): a scheduled message was added, cancelled or sent.
  live.on('scheduled:changed', () => {
    void queryClient.invalidateQueries({ queryKey: ['scheduled'] });
  });
  live.on('receipts:changed', ({ type, id }: { type: 'conversation'; id: string }) => {
    refresh.enqueue(['messages', type, id]);
    refresh.enqueue(['threads']);
  });
  live.on('audit:changed', ({ serverId }: { serverId: string }) => {
    requestLiveRefresh(['server-audit', serverId]);
  });
  live.on('bans:changed', ({ serverId }: { serverId: string }) => {
    void queryClient.invalidateQueries({ queryKey: ['bans', serverId] });
  });
  live.on('invites:changed', ({ serverId }: { serverId: string }) => {
    void queryClient.invalidateQueries({ queryKey: ['invites', serverId] });
  });
  live.on('user:updated', onUserUpdated);
  live.on('presence:changed', onPresence);
  // 0.53 (#27): someone is away from their PC (shown as idle) or back.
  live.on('presence:away', ({ userId, away }: { userId: string; away: boolean }) => {
    const mark = (user: User) => (user.id === userId && !!user.away !== away ? { ...user, away } : user);
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) =>
        current && {
          ...current,
          me: mark(current.me),
          users: current.users.map(mark),
          conversations: current.conversations.map((conversation) =>
            conversation.members.some((member) => member.id === userId)
              ? { ...conversation, members: conversation.members.map(mark) }
              : conversation,
          ),
        },
    );
  });
  live.on('presence:snapshot', (ids: string[]) => setPresence(new Set(ids)));
  live.on('call:incoming', onIncomingCall);
  live.on('call:history-changed', () => {
    requestLiveRefresh(['call-history']);
  });
  live.on(
    'call:resolved',
    ({
      invitationId,
      decision,
      resolvedBySocketId,
    }: {
      invitationId: string;
      decision: 'accept' | 'decline';
      resolvedBySocketId?: string;
    }) => {
      if (ringingInvitationId.current === invitationId) stopIncomingRingtone();
      if (resolvedBySocketId === live.id && pendingInvitationAction.current === invitationId) {
        if (decision === 'accept') acceptedInvitationEvents.current.add(invitationId);
        else declinedInvitationEvents.current.add(invitationId);
      }
      setIncomingCalls((current) => current.filter((invite) => invite.invitationId !== invitationId));
    },
  );
  live.on('call:cancelled', ({ invitationId }: { invitationId: string }) => {
    if (ringingInvitationId.current === invitationId) stopIncomingRingtone();
    setIncomingCalls((current) => current.filter((invite) => invite.invitationId !== invitationId));
  });
  return () => {
    window.removeEventListener('nexus:session-renewed', onSessionRenewed);
    clearInterval(badgeCheck);
    clearTimeout(badgeSoon);
    refresh.dispose();
    if (liveRefreshRef.current === refresh) liveRefreshRef.current = null;
    stopIncomingRingtone();
    stopTypingListener();
    setLiveSocket(null);
    live.disconnect();
  };
}
