
import { isAppVisible, canNotify, closeCallNotification, TOUCH_ONLY, desktopNotification, requestAttention, setTaskbarBadge, setDoNotDisturb, type VoiceShortcutAction } from './desktop';
import { usePushSubscription } from './push';
import { checkServerDisk } from './OwnerPage';
import { Button } from './ui/button';
import { useCallback, useEffect, useMemo, useId, useLayoutEffect, useRef, useState, type WheelEvent as ReactWheelEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type Socket } from 'socket.io-client';
import * as Dialog from '@radix-ui/react-dialog';
import { AnimatePresence, motion, MotionConfig } from 'motion/react';
import { useReducedInterfaceMotion } from './motionPreference';
import { PHONE_QUERY, useBackCloses } from './phone';
import { createLiveRefresh } from './liveRefresh';
import { LiveRefreshContext, type HistoryWindow } from './liveHistory';
import { Bell, BellOff, PenTool, MessageCircle, LayoutGrid, MessagesSquare, MoreHorizontal, Palette, Paperclip, Pin, Radio, Trash2, UserPlus, Volume2, X, AlertCircle } from 'lucide-react';
import { PopoutWindow, TalkOverlay, useOverlayChat, useOverlayShown } from './Popout';
import { BadgeContext, useBadgesShown } from './badges';
import { t } from './i18n';
import { useAccounts } from './accounts';
import { ChatLookDialog, chatLookStyle, useAccessibility, useChatLook } from './chatLook';
import { ShortcutHelp } from './shortcutHelp';
import { TempRoomDialog, type TempRoomRequest } from './tempRooms';
import { hasLiveVideo, MiniCall } from './MiniCall';
import { AppWelcome, OPEN_TOUR_EVENT, shouldWelcome } from './AppWelcome';
import { GetStarted } from './GetStarted';
import { hasPendingInvite, usePendingInvite } from './inviteLinks';
import { useAppCall } from './androidApp';
import { chatNotifyItem } from './chatNotify';
import { ConnectionBar } from './connectionBar';
import { ServerWelcome, welcomeSeen } from './ServerModeration';
import { useOpenMessageLinks } from './messageTools';
import type { Bootstrap, BroadcastInfo, FriendList, Conversation, Message, MissedCallItem, NotificationItem, NotificationPage, Server, User, VoiceMemberState } from '../shared/types';
import { startE2ee, useE2ee } from './e2ee';
import { E2eeHost } from './E2eeScreens';
import { api, ApiError, patch, post, remove } from './api';
import { wakeQueue } from './offline';
import { MAX_SHORTCUTS, useUI, type Selection } from './store';
import { useHybridCall } from './useHybridCall';
import { playNotificationSound, startRingtone } from './notificationSounds';
import { DeleteServerDialog } from './DeleteServerDialog';
import { RecordingConsentHost } from './RecordingConsent';
import { FriendsView, friendsUnavailable } from './FriendsView';

import { useWatching } from './watching';
import { useGameReporter, useMusicReporter } from './games';
import { Whiteboard } from './Whiteboard';
import { themeStyle, themeVariables, useCustomTheme, useServerThemesShown } from './customTheme';
import { setLinkPreviewSupport } from './LinkPreview';

import { addLocalNotice } from './localInbox';
import { PinDialog } from './HiddenChats';
import { AddPeopleDialog, GroupSettingsDialog } from './GroupDialogs';
import { MutedTalkPrompt } from './MutedTalkPrompt';
import { useReminderAlerts } from './Countdowns';
import { useServerEventAlerts } from './serverEvents';
import { SavedDialog, useSaved } from './Saved';
import { useBellNotes } from './bellNotes';
import { useUpdateNotes } from './appUpdates';
import { BirthdayPrompt, StatusDialog, useFriendBirthdays, withNicknames, withFriendNicknames, setFriendNames } from './people';
import { alertAllowed, useFocus } from './focus';
import { decoyConversations, DecoyChat, isDecoyId } from './decoy';
import { useJoinNotices } from './ServerAccess';
import {
  cleanFolders,
  mergeIntoFolder,
  railEntries,
  useServerDrag,
  useServerFolders,
  withoutServer,
  type DropTarget,
  type ServerFolder,
} from './serverFolders';
import { AwayScreen, useAwayDetector } from './away';
import { NotificationsView } from './NotificationsView';
import { accentVariables } from './appearance';
import { confirmAction, copyText, openContextMenu, dialogKeepsMenu, openMenuAt, OverlayHost, promptText, type MenuItem } from './overlays';
import { TitleBar } from './TitleBar';
import { useBranding } from './BrandingProvider';
import { Avatar, initials } from './ui/Avatar';
import { IconButton } from './ui/IconButton';
import { useMediaPreferences } from './mediaPreferences';
import { CallRuntime, CallView } from './CallView';
import { LOCAL_PARTICIPANT_KEY } from './callTypes';
import { ScreenPickerHost } from './ScreenPicker';
import { useVoiceMenus } from './voiceMenus';
import { useSwipe } from './swipe';
import { playCallSound, startRingback, type CallSound } from './callSounds';
import {
  belongsToTextField,
  commandKey,
  globalAccelerator,
  isCapturingShortcut,
  matchesShortcut,
  mouseButtonOf,
  keepPageOnRelease,
  mouseShortcutFromEvent,
  setGlobalShortcutStatus,
} from './keybinds';
import { type CallScope, flyToTop, voiceKey, unknownVoiceUser, listNames, setUserBlocked, setConversationMuted, historySuffix, FeaturesContext, BlockedContext, UserMenuContext, describeVoiceMember, VoiceMemberBadges } from './workspace/shared';

import { MessageArea } from './workspace/messageArea';
import { HeaderPanel, DetailsSidebar } from './workspace/details';
import { NewDmDialog, ServerDialog, ServerSettingsDialog } from './workspace/serverDialogs';
import { SettingsDialog } from './workspace/settings';
import { SearchDialog } from './workspace/search';
import { useVoiceSelfReporter, useSpeakingReporter, serverMutedNow, ConversationCallBanner } from './workspace/calls';
import { startLiveEvents, type IncomingCall } from './workspace/liveEvents';
import { listenForOpenRequests } from './workspace/openRequests';
import * as menus from './workspace/menus';
import * as callActions from './workspace/callActions';
import { ServerRail } from './workspace/serverRail';
import { BellDrops } from './workspace/bellDrops';
import { ConversationHeader } from './workspace/conversationHeader';
import { SecondarySidebar } from './workspace/secondarySidebar';
/** The bootstrap plus hidden chats unlocked with your PIN (marked hidden, so they stay out of the DM list). */
function withUnlockedHidden(data: Bootstrap, unlocked: Conversation[] | null): Bootstrap {
  if (!unlocked?.length) return data;
  const known = new Set(data.conversations.map((conversation) => conversation.id));
  return {
    ...data,
    conversations: [
      ...data.conversations,
      ...unlocked.filter((chat) => !known.has(chat.id)).map((chat) => ({ ...chat, hidden: true })),
    ],
  };
}
const ALONE_IN_CALL_MS = 3 * 60_000;
/** A copy of the bootstrap with a chat's, channel's or whole server's unread count set (optimistic badges). */
function withUnread(
  data: Bootstrap,
  target: { type: 'channel' | 'conversation' | 'server'; id: string },
  unread: number,
): Bootstrap {
  if (target.type === 'conversation')
    return {
      ...data,
      conversations: data.conversations.map((conversation) =>
        conversation.id === target.id
          ? { ...conversation, unread, ...(unread === 0 ? { mentions: 0 } : {}) }
          : conversation,
      ),
    };
  return {
    ...data,
    servers: data.servers.map((server) => ({
      ...server,
      channels: server.channels.map((channel) =>
        (target.type === 'server' ? server.id === target.id : channel.id === target.id)
          ? { ...channel, unread, ...(unread === 0 ? { mentions: 0 } : {}) }
          : channel,
      ),
    })),
  };
}
/** How long after Answer on the phone the call is still answered once Orbit is connected (it rings a minute). */
const ANSWER_WINDOW_MS = 60_000;

/** Settings heading that "Voice settings…" in the call menus scrolls to. */
const VOICE_SETTINGS_HEADING = 'Microphone, camera, and speakers';

/** No chat open: nothing has a look. */
const NO_CHAT = { type: 'conversation', id: '' } as const;

export default function Workspace({
  data: rawData,
  onSwitchAccount,
}: {
  data: Bootstrap;
  onSwitchAccount: () => void;
}) {
  // 0.40: hidden chats you unlocked with your PIN join the list (still marked hidden) until you lock them.
  const [unlockedHidden, setUnlockedHidden] = useState<Conversation[] | null>(null);
  // 0.59 bugs (#11): your nicknames for friends replace their names everywhere (only you see them).
  setFriendNames(rawData.settings.friendNicknames);
  const data = useMemo(
    () => withFriendNicknames(withUnlockedHidden(rawData, unlockedHidden)),
    [rawData, unlockedHidden],
  );
  // 0.59: what the host can do, as one list that only changes when the list does (messages read it).
  const featureKey = (data.features ?? []).join(',');
  const hostFeatures = useMemo(() => (featureKey ? featureKey.split(',') : []), [featureKey]);
  // 0.59 (#5, #20): your saved lists (the message menus read them), and the Saved window.
  const savedQuery = useSaved(hostFeatures.includes('saved-messages'));
  const laterCount = savedQuery.data?.filter((item) => item.list === 'later').length ?? 0;
  const [savedOpen, setSavedOpen] = useState(false);
  const bellNotes = useBellNotes((state) => state.notes);
  useUpdateNotes();
  // 0.59 (#11, #16, #17): the status window, and focus mode / quiet hours on this PC.
  const [statusOpen, setStatusOpen] = useState(false);
  const focusPrefs = useFocus(data.me.id);
  const [pinOpen, setPinOpen] = useState(false);
  const reduceMotion = useReducedInterfaceMotion(data.settings.reduceMotion);
  // 0.62 (#13, #18): text size and contrast on this PC; a chat's own wallpaper and colour.
  const access = useAccessibility(data.me.id);
  // 0.62 (#23): your accounts on this PC (desktop app, online servers).
  const accounts = useAccounts(data.me);
  const [lookFor, setLookFor] = useState<{ scope: { type: 'channel' | 'conversation'; id: string }; name: string } | null>(
    null,
  );
  useEffect(() => {
    const open = (event: Event) => setLookFor((event as CustomEvent<NonNullable<typeof lookFor>>).detail);
    window.addEventListener('orbit:chat-look', open);
    return () => window.removeEventListener('orbit:chat-look', open);
  }, []);
  // 0.62.1 (report 8): Orbit's welcome for a new account, and each server's welcome the first time you open it.
  // 0.73: arriving by an invite link, the join and the server's welcome come first; the tour waits for next time.
  const [appWelcome, setAppWelcome] = useState(() => shouldWelcome(data.me) && !hasPendingInvite());
  // 0.73: an invite link opened before signing in (or now) offers its server.
  usePendingInvite(data.servers);
  // 0.65.1: Settings → Help → "Take the tour again".
  useEffect(() => {
    const open = () => setAppWelcome(true);
    window.addEventListener(OPEN_TOUR_EVENT, open);
    return () => window.removeEventListener(OPEN_TOUR_EVENT, open);
  }, []);
  const [serverWelcome, setServerWelcome] = useState<string | null>(null);
  // 0.62.1 (report 2): making a temporary room (or letting people into your private one).
  const [tempRoomFor, setTempRoomFor] = useState<TempRoomRequest | null>(null);
  useEffect(() => {
    const open = (event: Event) => setTempRoomFor((event as CustomEvent<TempRoomRequest>).detail);
    window.addEventListener('orbit:temp-room', open);
    return () => window.removeEventListener('orbit:temp-room', open);
  }, []);
  const branding = useBranding();
  const brandName = useRef(branding.name);
  brandName.current = branding.name;
  const queryClient = useQueryClient();
  const notificationCountDescriptionId = useId();
  const liveRefreshRef = useRef<ReturnType<typeof createLiveRefresh> | null>(null);
  const requestLiveRefresh = useCallback(
    (key: readonly unknown[]) => liveRefreshRef.current?.enqueue(key),
    [],
  );
  const initialConversationIds = useRef(new Set(data.conversations.map((conversation) => conversation.id)));
  // 0.50: the details panel slides closed before it goes (it slides open on its own).
  const [detailsLeaving, setDetailsLeaving] = useState(false);
  const {
    selection,
    activeServerId,
    rightPanel,
    sidebar,
    select,
    phoneOpen,
    autoSelect,
    closePhoneView,
    setActiveServer,
    toggleRight,
    toggleSidebar,
    setSettingsOpen,
    openSettingsAt,
    openSearch,
    navigationByUser,
    setServerOrder,
    toggleShortcut,
    setShortcuts,
    pruneShortcuts,
  } = useUI();
  useEffect(() => {
    if (activeServerId && !welcomeSeen(data.me.id, activeServerId)) setServerWelcome(activeServerId);
  }, [activeServerId, data.me.id]);
  const appShellRef = useRef<HTMLDivElement>(null);
  const detailsToggleRef = useRef<HTMLButtonElement>(null);
  const [compactViewport, setCompactViewport] = useState(
    () => window.matchMedia('(max-width: 850px)').matches,
  );
  const [compactDetailsOpen, setCompactDetailsOpen] = useState(false);
  // 0.70 (phones): one column — the list, or what's open.
  const [phoneViewport, setPhoneViewport] = useState(() => window.matchMedia(PHONE_QUERY).matches);
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);
  const [presence, setPresence] = useState<Set<string>>(new Set());
  const [newDmOpen, setNewDmOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [serverSettingsOpen, setServerSettingsOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationTarget, setNotificationTarget] = useState<Message | null>(null);
  const [messageFocusOrigin, setMessageFocusOrigin] = useState<'notifications' | 'search'>('notifications');
  const [editedChannelMention, setEditedChannelMention] = useState<{
    id: string;
    sequence: number;
  } | null>(null);
  const searchReturnFocus = useRef<HTMLElement | null>(null);
  const sidebarRef = useRef<HTMLElement | null>(null);
  const sidebarDrag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem(`nexus-sidebar-width:${data.me.id}`));
    return Number.isFinite(saved) && saved >= 190 && saved <= 390 ? saved : 258;
  });
  const [renderedSidebarWidth, setRenderedSidebarWidth] = useState(sidebarWidth);
  const [toast, setToast] = useState<string | null>(null);
  const [incomingCalls, setIncomingCalls] = useState<IncomingCall[]>([]);
  // 0.74.1: Answer on the phone's ringing call — answered here once Orbit is connected.
  // 0.81.1 (security): ring — Orbit was opened at an address asking to answer; it only shows the call (a link can't answer).
  const [answerWanted, setAnswerWanted] = useState<{ conversationId: string; until: number; ring: boolean } | null>(null);
  // 0.53 (#3): calls hidden with the card's X — no card and no ringtone; the call itself isn't declined.
  const [hiddenCalls, setHiddenCalls] = useState<ReadonlySet<string>>(() => new Set());
  // 0.53 (#39): people you're ringing from inside a call → which ring, and until when.
  const [ringing, setRinging] = useState<Record<string, { invitationId: string; until: number }>>({});
  const addRinging = (userIds: string[], invitationId: string, until: number) =>
    setRinging((current) => ({
      ...current,
      ...Object.fromEntries(userIds.map((userId) => [userId, { invitationId, until }])),
    }));
  const [acceptingCallId, setAcceptingCallId] = useState<string | null>(null);
  const incomingRingtoneStop = useRef<(() => void) | null>(null);
  const ringingInvitationId = useRef<string | null>(null);
  const rungInvitationIds = useRef(new Set<string>());
  const pendingInvitationAction = useRef<string | null>(null);
  const acceptedInvitationEvents = useRef(new Set<string>());
  const declinedInvitationEvents = useRef(new Set<string>());
  const outgoingInvitationId = useRef<string | null>(null);
  const outgoingInviteRoomSeen = useRef(false);
  const callStartGeneration = useRef(0);
  /** 0.80: the call being connected ("channel:<id>"), so Join again while it connects doesn't start it over. */
  const connectingCall = useRef<string | null>(null);
  const [queueVersion, setQueueVersion] = useState(0);
  // What you're looking at and who's who, for alerts raised from socket handlers.
  const alertContext = useRef({ selection, notificationsOpen, users: data.users, servers: data.servers });
  alertContext.current = { selection, notificationsOpen, users: data.users, servers: data.servers };
  const notificationPrefs = useRef({
    conversations: data.conversations,
    enabled: data.settings.notifications,
    status: data.me.status,
    hiddenIds: data.settings.hiddenChats?.ids ?? [],
  });
  const call = useHybridCall(socket, data.me.id, data.calling.sfuAvailable);
  const callRoomRef = useRef(call.room);
  useEffect(() => {
    callRoomRef.current = call.room;
  }, [call.room]);
  // The newest call object for keyboard and desktop shortcut listeners (useHybridCall returns a new one each render).
  const callRef = useRef(call);
  callRef.current = call;
  const mediaPreferences = useMediaPreferences(data.me.id);
  const mediaPreferencesRef = useRef(mediaPreferences);
  // 0.62 (#19, #10): the call in its own window; who's talking in a corner over games (desktop app only).
  const [callPopped, setCallPopped] = useState(false);
  const talkOverlay = mediaPreferences.talkOverlay && !!window.nexusDesktop;
  // 0.67.3 (report 4): the desktop app puts the overlay's window where Settings says (now, and when it's made).
  const { talkOverlayX, talkOverlayY } = mediaPreferences;
  useEffect(() => {
    void window.nexusDesktop?.overlay?.place(talkOverlayX / 100, talkOverlayY / 100).catch(() => undefined);
  }, [talkOverlayX, talkOverlayY]);
  mediaPreferencesRef.current = mediaPreferences;
  const voiceMenus = useVoiceMenus(data.me.id, call, () => openSettingsAt(VOICE_SETTINGS_HEADING));
  const callRoomType = call.room?.type;
  const callRoomId = call.room?.id;
  // 0.59 (#7): people as a server or chat shows them (their nickname there in place of their name).
  const nicknamesOf = (type?: 'channel' | 'conversation', id?: string | null) =>
    type === 'channel'
      ? data.servers.find((server) => server.channels.some((channel) => channel.id === id))?.nicknames
      : type === 'conversation'
        ? data.conversations.find((conversation) => conversation.id === id)?.nicknames
        : undefined;
  const scopeNicknames = nicknamesOf(selection?.type, selection?.id);
  const callNicknames = nicknamesOf(callRoomType, callRoomId);
  // The keys stand for the maps (new objects after every refresh), so the lists stay the same while nothing changed.
  const scopeNicknameKey = JSON.stringify(scopeNicknames ?? {});
  const callNicknameKey = JSON.stringify(callNicknames ?? {});
  const scopeUsers = useMemo(
    () => withNicknames(data.users, scopeNicknames),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.users, scopeNicknameKey],
  );
  const callUsers = useMemo(
    () => withNicknames(data.users, callNicknames),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.users, callNicknameKey],
  );
  // 0.59 (#13, #25): soundboard and drawing on shares, and the voice channel's server (its sounds).
  const callServer =
    callRoomType === 'channel'
      ? data.servers.find((server) => server.channels.some((channel) => channel.id === callRoomId))
      : undefined;
  const callServerId = callServer?.id ?? null;
  // 0.62 (#3): clips go to the call's own chat, or (voice channels) the text chat you have open.
  const openTextChat =
    selection?.type === 'conversation' ||
    (selection?.type === 'channel' &&
      data.servers.some((server) => server.channels.some((c) => c.id === selection.id && c.type === 'text')));
  const clipChatType = callRoomType === 'conversation' ? 'conversation' : openTextChat ? selection!.type : null;
  const clipChatId = callRoomType === 'conversation' ? callRoomId : openTextChat ? selection!.id : null;
  const callServerManaged = !!callServer && callServer.role !== 'member';
  const callExtras = useMemo(
    () => ({
      soundboard: hostFeatures.includes('soundboard'),
      draw: hostFeatures.includes('screen-draw'),
      chat: hostFeatures.includes('call-chat'),
      watch: hostFeatures.includes('watch-together'),
      serverId: callServerId,
      canManageServer: callServerManaged,
      clipChat: clipChatType && clipChatId ? { type: clipChatType, id: clipChatId } : null,
    }),
    [hostFeatures, callServerId, callServerManaged, clipChatType, clipChatId],
  );
  const callRoomKey = callRoomType && callRoomId ? voiceKey(callRoomType, callRoomId) : '';
  // 0.57 (#3): who whispers to you (their id -> the call room), and telling the person you whisper to.
  const [whispers, setWhispers] = useState<Record<string, string>>({});
  const whisperTarget = call.whispering
    ? (call.participants?.find((participant) => participant.key === call.whispering)?.userId ?? null)
    : null;
  const whisperSent = useRef<{ type: 'channel' | 'conversation'; id: string; to: string } | null>(null);
  useEffect(() => {
    const previous = whisperSent.current;
    if (previous && (previous.to !== whisperTarget || previous.id !== callRoomId)) {
      socket?.emit('voice:whisper', { ...previous, active: false });
      whisperSent.current = null;
    }
    if (whisperTarget && callRoomType && callRoomId && !whisperSent.current) {
      whisperSent.current = { type: callRoomType, id: callRoomId, to: whisperTarget };
      socket?.emit('voice:whisper', { ...whisperSent.current, active: true });
    }
  }, [whisperTarget, callRoomType, callRoomId, socket]);

  // Voice presence: who is in which voice channel or conversation call ('type:id' → members), from new servers.
  const voicePresence = !!data.calling.voicePresence;
  const voicePresenceRef = useRef(voicePresence);
  voicePresenceRef.current = voicePresence;
  const [voiceRooms, setVoiceRooms] = useState<Record<string, VoiceMemberState[]>>({});
  const callJoinedAt = useRef({ key: '', at: 0 });
  if (callJoinedAt.current.key !== callRoomKey) callJoinedAt.current = { key: callRoomKey, at: Date.now() };
  // Your own entry follows your controls at once instead of waiting for the server round trip.
  const voiceState = useMemo(() => {
    if (!voicePresence) return {} as Record<string, VoiceMemberState[]>;
    if (!callRoomKey) return voiceRooms;
    const members = voiceRooms[callRoomKey] ?? [];
    const existing = members.find((member) => member.userId === data.me.id);
    const self: VoiceMemberState = {
      userId: data.me.id,
      muted: call.muted,
      deafened: call.deafened,
      cameraOn: call.cameraOn,
      screenSharing: call.screenSharing,
      joinedAt: existing?.joinedAt ?? callJoinedAt.current.at,
    };
    return {
      ...voiceRooms,
      [callRoomKey]: existing
        ? members.map((member) => (member.userId === data.me.id ? self : member))
        : [...members, self],
    };
  }, [
    voicePresence,
    voiceRooms,
    callRoomKey,
    data.me.id,
    call.muted,
    call.deafened,
    call.cameraOn,
    call.screenSharing,
  ]);
  const speakingUserIds = useMemo(
    () =>
      new Set(
        (call.participants ?? [])
          .filter((participant) => participant.userId && call.speaking?.has(participant.key))
          .map((participant) => participant.userId),
      ),
    [call.participants, call.speaking],
  );
  const usersById = useMemo(
    () => new Map([...data.users.map((user) => [user.id, user] as const), [data.me.id, data.me] as const]),
    [data.users, data.me],
  );
  // 0.57 (#1): the game this PC runs goes to the server while connected (it ends when you go offline).
  useGameReporter(connected && !!data.features?.includes('games'));
  useMusicReporter(connected && !!data.features?.includes('listening'));
  // 0.59 bugs (#7): a call problem goes away by itself after a while (not while the call is reconnecting).
  const callError = call.error;
  const callReconnecting = call.reconnecting;
  const clearCallError = call.setError;
  useEffect(() => {
    if (!callError || callReconnecting) return;
    const timer = window.setTimeout(() => clearCallError(null), 12_000);
    return () => window.clearTimeout(timer);
  }, [callError, callReconnecting, clearCallError]);
  // 0.57 (#14, #4): your own theme (saved on this PC) replaces the built-in colours.
  const customTheme = useCustomTheme(data.me.id);
  const ownTheme = customTheme?.enabled ? customTheme : null;
  const serverThemesShown = useServerThemesShown(data.me.id);
  // 0.65 (Day 1): badges next to names — the switch, and the server you're in (its badges show there).
  const badgesShown = useBadgesShown(data.me.id);
  const badgeServer =
    selection?.type === 'channel'
      ? (data.servers.find((s) => s.channels.some((c) => c.id === selection.id)) ?? null)
      : null;
  const badgeContext = useMemo(() => ({ shown: badgesShown, server: badgeServer }), [badgesShown, badgeServer]);
  const [boardOpen, setBoardOpen] = useState(false);
  // Switching chats closes the board (each chat or channel has its own).
  useEffect(() => setBoardOpen(false), [selection?.type, selection?.id]);
  const watchingUserId = useWatching((state) => state.userId);
  const setWatching = useWatching((state) => state.set);
  // 0.62.3 (report 1): the open chat's wallpaper and colour cover the whole window — the chat, the chat list on the
  // left, the details on the right and the background behind them, as one picture (painted once, on the frame).
  const openChatLook = useChatLook(data.me.id, selection ?? NO_CHAT);
  const chatLookShown = !!selection;
  const windowLook = chatLookShown ? chatLookStyle(openChatLook, true) : undefined;
  // 0.62.3 (report 5): the overlay only while a game is in front (never over Orbit), with the call's new messages.
  const overlayShown = useOverlayShown(!!call.room && talkOverlay);
  const overlayLines = useOverlayChat(
    overlayShown && callRoomType && callRoomId ? { type: callRoomType, id: callRoomId } : null,
    data.me.id,
    (authorId) => alertAllowed(data.me.id, authorId),
  );
  // 0.58.2: your share goes only to the people watching it (direct calls), and a share you don't watch doesn't come
  // to you (LiveKit calls). A host that doesn't report watching gets the share sent to everyone, as before.
  // 0.62.3 (report 6): kept in step here, not in the call screen — it's closed while you're in another chat.
  const callMembers = voicePresence && callRoomKey ? voiceState[callRoomKey] : undefined;
  const watchSupported = (callMembers ?? []).some((member) => 'watching' in member);
  const shareWatchers = (callMembers ?? [])
    .filter((member) => member.watching === data.me.id && member.userId !== data.me.id)
    .map((member) => member.userId)
    .join(',');
  const { setShareAudience, setWatchedShare } = call;
  useEffect(() => {
    setShareAudience?.(watchSupported ? (shareWatchers ? shareWatchers.split(',') : []) : null);
  }, [setShareAudience, watchSupported, shareWatchers]);
  useEffect(() => {
    setWatchedShare?.(watchingUserId);
  }, [setWatchedShare, watchingUserId]);
  // Stop watching someone who stopped sharing, and when the call ends.
  const sharingUserIds = (call.participants ?? [])
    .filter((person) => !person.local && (person.screenSharing || hasLiveVideo(person.screen)))
    .map((person) => person.userId)
    .join(',');
  useEffect(() => {
    if (watchingUserId && (!call.room || !sharingUserIds.split(',').includes(watchingUserId))) setWatching(null);
  }, [watchingUserId, sharingUserIds, call.room, setWatching]);
  const reportsWatching = !!data.features?.includes('watching');
  useVoiceSelfReporter(
    socket,
    connected,
    voicePresence && callRoomType && callRoomId
      ? {
          type: callRoomType,
          id: callRoomId,
          muted: call.muted,
          deafened: call.deafened,
          cameraOn: call.cameraOn,
          screenSharing: call.screenSharing,
          ...(reportsWatching ? { watching: watchingUserId } : {}),
        }
      : null,
    callRoomKey ? voiceRooms[callRoomKey]?.find((member) => member.userId === data.me.id) : undefined,
  );
  // 0.59 bugs (#2.3): whether you're talking, so people outside the call see it too.
  useSpeakingReporter(
    socket,
    connected,
    voicePresence && hostFeatures.includes('voice-speaking') && callRoomType && callRoomId
      ? { type: callRoomType, id: callRoomId }
      : null,
    !call.muted &&
      !call.deafened &&
      call.transmitGate &&
      !!call.speaking?.has(LOCAL_PARTICIPANT_KEY),
    (callRoomKey ? voiceRooms[callRoomKey]?.find((member) => member.userId === data.me.id)?.joinedAt : null) ?? null,
  );
  // After joining or leaving a LiveKit room, ask the server to list that room now instead of at its
  // next sweep. LiveKit drops you a moment after leave(), so the hint for a left room is repeated.
  const sfuRoom = useRef<{ type: 'channel' | 'conversation'; id: string } | null>(null);
  const syncTimers = useRef(new Set<number>());
  useEffect(() => {
    const previous = sfuRoom.current;
    if (previous && previous.type === callRoomType && previous.id === callRoomId) return;
    const sync = (room: { type: 'channel' | 'conversation'; id: string }) => {
      if (voicePresenceRef.current && socket?.connected) socket.emit('voice:sync', room);
    };
    if (previous) {
      sync(previous);
      const timer = window.setTimeout(() => {
        syncTimers.current.delete(timer);
        sync(previous);
      }, 2500);
      syncTimers.current.add(timer);
    }
    sfuRoom.current =
      callRoomType && callRoomId && data.calling.sfuAvailable ? { type: callRoomType, id: callRoomId } : null;
    if (sfuRoom.current) sync(sfuRoom.current);
  }, [callRoomType, callRoomId, socket, data.calling.sfuAvailable]);
  useEffect(() => {
    const timers = syncTimers.current;
    return () => {
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // Mute/deafen shortcuts: in the window, and system-wide through the desktop app when enabled.
  const lastVoiceShortcut = useRef<Record<VoiceShortcutAction, number>>({ toggleMute: 0, toggleDeafen: 0, clip: 0 });
  const runVoiceShortcut = useCallback((action: VoiceShortcutAction) => {
    // One press can arrive both from the window and from the system-wide shortcut.
    const now = Date.now();
    if (now - lastVoiceShortcut.current[action] < 200) return;
    lastVoiceShortcut.current[action] = now;
    if (action === 'toggleMute') callRef.current.toggleMute();
    else if (action === 'toggleDeafen') callRef.current.toggleDeafen();
    // 0.62.1 (report 3): the open call clips the share on screen (CallView listens).
    else if (!callRef.current.room) notify('Join a call with a screen share to clip it.');
    // Nobody took it (preventDefault) when no call view is open.
    else if (window.dispatchEvent(new Event('orbit:clip-now', { cancelable: true })))
      notify('Open the call to clip a screen share.');
  }, []);
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.repeat || event.isComposing || isCapturingShortcut()) return;
      const { muteShortcut, deafenShortcut, clipShortcut } = mediaPreferencesRef.current;
      const action: VoiceShortcutAction | null =
        muteShortcut && matchesShortcut(event, muteShortcut)
          ? 'toggleMute'
          : deafenShortcut && matchesShortcut(event, deafenShortcut)
            ? 'toggleDeafen'
            : clipShortcut && matchesShortcut(event, clipShortcut)
              ? 'clip'
              : null;
      if (!action || belongsToTextField(event)) return;
      event.preventDefault();
      runVoiceShortcut(action);
    };
    // 0.62.1 (report 3): the clip shortcut can be a mouse button (middle, back or forward).
    const onMouseDown = (event: globalThis.MouseEvent) => {
      const { clipShortcut } = mediaPreferencesRef.current;
      if (isCapturingShortcut() || !clipShortcut || mouseShortcutFromEvent(event) !== clipShortcut) return;
      event.preventDefault();
      keepPageOnRelease(event);
      runVoiceShortcut('clip');
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [runVoiceShortcut]);
  useEffect(() => {
    const bridge = window.nexusDesktop?.voiceShortcuts;
    if (typeof bridge?.onAction !== 'function') return;
    return bridge.onAction((action) => runVoiceShortcut(action));
  }, [runVoiceShortcut]);
  useEffect(() => {
    const bridge = window.nexusDesktop?.voiceShortcuts;
    if (typeof bridge?.set !== 'function') return;
    const enabled = mediaPreferences.globalShortcuts;
    const value = {
      toggleMute: enabled ? globalAccelerator(mediaPreferences.muteShortcut) : null,
      toggleDeafen: enabled ? globalAccelerator(mediaPreferences.deafenShortcut) : null,
      clip: enabled ? globalAccelerator(mediaPreferences.clipShortcut) : null,
    };
    let active = true;
    void Promise.resolve(bridge.set(value))
      .then((result) => {
        if (active) setGlobalShortcutStatus(result ?? {});
      })
      .catch(() => {
        if (active)
          setGlobalShortcutStatus({
            toggleMute: value.toggleMute ? false : null,
            toggleDeafen: value.toggleDeafen ? false : null,
            clip: value.clip ? false : null,
          });
      });
    return () => {
      active = false;
      void Promise.resolve(bridge.set({ toggleMute: null, toggleDeafen: null, clip: null })).catch(() => undefined);
    };
  }, [
    mediaPreferences.globalShortcuts,
    mediaPreferences.muteShortcut,
    mediaPreferences.deafenShortcut,
    mediaPreferences.clipShortcut,
  ]);
  // 0.62.1 (report 3): a mouse-button clip shortcut also works while a game is in front (desktop app).
  useEffect(() => {
    const setMouse = window.nexusDesktop?.pushToTalk?.setMouse;
    if (typeof setMouse !== 'function') return;
    const button = mediaPreferences.globalShortcuts ? (mouseButtonOf(mediaPreferences.clipShortcut) ?? 0) : 0;
    void setMouse(button).catch(() => undefined);
    return () => void setMouse(0).catch(() => undefined);
  }, [mediaPreferences.globalShortcuts, mediaPreferences.clipShortcut]);

  // Push-to-talk: the microphone sends sound only while the key is held. 0.57 (#6): in the desktop app the
  // key also works while another window is in front (the main process tells us when it goes down / up).
  const [pushToTalkHeld, setPushToTalkHeld] = useState(false);
  // 0.71.3: off on a phone — there's no key to hold, so the microphone would never send.
  const pushToTalkOn = mediaPreferences.pushToTalk && !TOUCH_ONLY;
  const pushToTalkKey = pushToTalkOn ? mediaPreferences.pushToTalkKey : '';
  useEffect(() => {
    if (!pushToTalkKey) return;
    let held = false;
    let releaseTimer = 0;
    const press = () => {
      window.clearTimeout(releaseTimer);
      releaseTimer = 0;
      if (held) return;
      held = true;
      setPushToTalkHeld(true);
    };
    const release = (delay: number) => {
      if (!held) return;
      window.clearTimeout(releaseTimer);
      const finish = () => {
        releaseTimer = 0;
        held = false;
        setPushToTalkHeld(false);
      };
      // A short tail keeps the end of the last word.
      if (delay) releaseTimer = window.setTimeout(finish, delay);
      else finish();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.code !== pushToTalkKey || event.isComposing || isCapturingShortcut()) return;
      if (event.repeat) {
        if (held) event.preventDefault();
        return;
      }
      if (belongsToTextField(event)) return;
      event.preventDefault();
      press();
    };
    const onKeyUp = (event: globalThis.KeyboardEvent) => {
      if (event.code === pushToTalkKey) release(150);
    };
    const releaseNow = () => release(0);
    const onVisibility = () => {
      if (!isAppVisible()) releaseNow();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', releaseNow);
    document.addEventListener('visibilitychange', onVisibility);
    const stopDesktopVisibility = window.nexusDesktop?.onVisibility?.((visible) => {
      if (!visible) releaseNow();
    });
    const background = window.nexusDesktop?.pushToTalk;
    void background?.set(pushToTalkKey).catch(() => {});
    const stopBackground = background?.onState((down) => (down ? press() : release(150)));
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', releaseNow);
      document.removeEventListener('visibilitychange', onVisibility);
      stopDesktopVisibility?.();
      stopBackground?.();
      void background?.set('').catch(() => {});
      window.clearTimeout(releaseTimer);
      setPushToTalkHeld(false);
    };
  }, [pushToTalkKey]);
  // The gate is closed whenever push-to-talk is on and the key is not held, and open otherwise. It is
  // also set outside calls so the next call starts with the right gate.
  const transmitGateOpen = !pushToTalkOn || pushToTalkHeld;
  const transmitGate = call.transmitGate;
  useEffect(() => {
    if (transmitGate !== transmitGateOpen) callRef.current.setTransmitGate(transmitGateOpen);
  }, [transmitGate, transmitGateOpen, callRoomKey]);

  // Sounds for your own joins, leaves, mutes and deafens (CallRuntime plays them for other people).
  const ownSounds = useRef({ room: callRoomKey, muted: call.muted, deafened: call.deafened, deafenedAt: 0 });
  useEffect(() => {
    const previous = ownSounds.current;
    const preferences = mediaPreferencesRef.current;
    const play = (sound: CallSound) => {
      if (preferences.callSounds)
        playCallSound(sound, { speakerId: preferences.speakerId, volume: preferences.outputVolume });
    };
    const now = Date.now();
    let deafenedAt = previous.deafenedAt;
    if (previous.room !== callRoomKey) play(callRoomKey ? 'self-join' : 'self-leave');
    else if (previous.deafened !== call.deafened) {
      // Deafening also mutes: only the deafen sound plays, and a mute change right after stays quiet.
      play(call.deafened ? 'deafen' : 'undeafen');
      deafenedAt = now;
    } else if (previous.muted !== call.muted && now - previous.deafenedAt > 600)
      play(call.muted ? 'mute' : 'unmute');
    ownSounds.current = { room: callRoomKey, muted: call.muted, deafened: call.deafened, deafenedAt };
  }, [callRoomKey, call.muted, call.deafened]);
  // 0.40 hosts: the bell only counts what's meant for you (mentions, @everyone, replies).
  setDoNotDisturb(data.me.status === 'dnd');
  const inboxForYou = !!data.features?.includes('inbox-for-you');
  setLinkPreviewSupport(!!data.features?.includes('link-previews'));
  // 0.68: end-to-end encryption — keys made, unlocked or approved here; chats reload when their keys arrive.
  const hostEncrypts = !!data.features?.includes('e2ee');
  // 0.68.1: and their files, pictures and voice messages.
  const hostSealsFiles = !!data.features?.includes('e2ee-files');
  // 0.68.3: and calls (the host pins each one to a chat key; a call the app asked to encrypt never falls back).
  const hostSealsCalls = !!data.features?.includes('e2ee-calls');
  // 0.68.4: and every server channel (text messages, files, voice-channel calls).
  const hostSealsChannels = !!data.features?.includes('e2ee-channels');
  // 0.80.1: tried again whenever the start-up data comes in again, so once the host is back. Started offline, the
  // check failed and stayed failed: every encrypted message showed as locked until Orbit restarted. (Once the keys
  // are loaded it returns at once.)
  useEffect(() => {
    void startE2ee(
      data.me.id,
      hostEncrypts,
      (chatId) => {
        const refresh = liveRefreshRef.current;
        if (!refresh) return void queryClient.invalidateQueries({ queryKey: ['messages'] });
        // 0.68.4: a chat or a server channel.
        if (chatId)
          for (const queryKey of [
            ['messages', 'conversation', chatId],
            ['messages', 'channel', chatId],
          ]) {
            // 0.80: a message that waited for this key hasn't changed on the host, so the live update (only what
            // changed) wouldn't bring it again to open: load the chat's messages again instead.
            const waiting = queryClient
              .getQueriesData<{ pages?: HistoryWindow[] }>({ queryKey })
              .some(([, data]) =>
                data?.pages?.some((page) => page.messages?.some((message) => message.sealed === 'waiting')),
              );
            if (waiting) void queryClient.invalidateQueries({ queryKey });
            else refresh.enqueue(queryKey);
          }
        else refresh.enqueue(['messages']);
        refresh.enqueue(['threads']);
        if (!chatId) {
          refresh.enqueue(['notifications']);
          refresh.enqueue(['scheduled']);
        }
      },
      hostSealsFiles,
      hostSealsCalls,
      hostSealsChannels,
    );
  }, [data.me.id, hostEncrypts, hostSealsFiles, hostSealsCalls, hostSealsChannels, queryClient, rawData]);
  const notificationSummary = useQuery({
    queryKey: ['notifications', 'summary', inboxForYou],
    queryFn: () => api<NotificationPage>(`/notifications?summary=1${inboxForYou ? '&forYou=1' : ''}`),
    retry: (failures, error) =>
      !(error instanceof ApiError && error.status >= 400 && error.status < 500) && failures < 2,
  });
  const notificationCount = notificationSummary.data?.unreadCount ?? 0;
  // 0.79: the live handlers ask whether the inbox can change, instead of fetching it after every message.
  const inboxState = useRef({ count: 0, forYouOnly: false });
  useEffect(() => {
    inboxState.current = { count: notificationCount, forYouOnly: inboxForYou };
  }, [notificationCount, inboxForYou]);
  // 0.53 (#51): a dot on the taskbar for unread messages, a number only for pings.
  const anyUnread =
    data.conversations.some((conversation) => conversation.unread > 0 && !conversation.muted) ||
    data.servers.some(
      (server) => !serverMutedNow(server) && server.channels.some((channel) => channel.unread > 0),
    );
  useEffect(() => {
    setTaskbarBadge(notificationCount, anyUnread);
  }, [notificationCount, anyUnread]);
  const notify = (message: string) => {
    setToast(message);
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    // Lets deeply nested parts (like message cards) raise a toast without prop drilling.
    const onNotify = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (typeof detail === 'string') notify(detail);
    };
    window.addEventListener('nexus:notify', onNotify);
    return () => window.removeEventListener('nexus:notify', onNotify);
  });
  const stopIncomingRingtone = useCallback(() => {
    incomingRingtoneStop.current?.();
    incomingRingtoneStop.current = null;
    ringingInvitationId.current = null;
  }, []);

  const markRingtoneHandled = useCallback((invitationId: string) => {
    rungInvitationIds.current.add(invitationId);
    if (rungInvitationIds.current.size > 100) {
      const oldest = rungInvitationIds.current.values().next().value;
      if (oldest) rungInvitationIds.current.delete(oldest);
    }
  }, []);

  useEffect(() => {
    const eligible =
      connected && !call.room && !acceptingCallId && data.me.status !== 'dnd'
        ? incomingCalls.filter(
            (item) =>
              item.fromUserId !== data.me.id &&
              !hiddenCalls.has(item.invitationId) &&
              !data.conversations.some(
                (conversation) => conversation.id === item.conversationId && conversation.muted,
              ) &&
              item.receivedAt + item.expiresAt - item.sentAt > Date.now(),
          )
        : [];
    const invite =
      eligible.find((item) => !rungInvitationIds.current.has(item.invitationId)) ??
      eligible.find((item) => item.invitationId === ringingInvitationId.current);
    if (!invite || ringingInvitationId.current !== invite.invitationId) stopIncomingRingtone();
    if (!invite || rungInvitationIds.current.has(invite.invitationId)) return;
    markRingtoneHandled(invite.invitationId);
    ringingInvitationId.current = invite.invitationId;
    if (notificationPrefs.current.status === 'dnd') return;
    incomingRingtoneStop.current = startRingtone(
      data.me.id,
      mediaPreferencesRef.current.speakerId,
      invite.receivedAt + invite.expiresAt - invite.sentAt - Date.now(),
    );
  }, [
    incomingCalls,
    hiddenCalls,
    connected,
    call.room,
    acceptingCallId,
    data.me.id,
    data.me.status,
    data.conversations,
    stopIncomingRingtone,
    markRingtoneHandled,
  ]);

  useEffect(() => () => stopIncomingRingtone(), [stopIncomingRingtone]);
  // 0.71.3 (the browser check-up): a call's notification goes with its card (answered, declined, ended, missed).
  const callCardShown = incomingCalls.some((item) => !hiddenCalls.has(item.invitationId));
  // 0.72: one a phone push brought goes too (answered on the PC while Orbit sat in the phone's background) — only
  // when a card was up here, so opening Orbit from "Missed call" doesn't take that away.
  const hadCallCard = useRef(false);
  useEffect(() => {
    if (callCardShown) hadCallCard.current = true;
    else {
      closeCallNotification(hadCallCard.current);
      hadCallCard.current = false;
    }
  }, [callCardShown]);

  useEffect(() => {
    if (!incomingCalls.length) return;
    const timer = window.setInterval(() => {
      setIncomingCalls((current) => {
        const live = current.filter(
          (invite) => Date.now() - invite.receivedAt < invite.expiresAt - invite.sentAt,
        );
        // 0.52: unchanged list = no redraw of the whole window every second while it rings.
        return live.length === current.length ? current : live;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [incomingCalls.length]);
  // 0.57: joining from the chat instead of the popup left the "is calling" popup up until it ran out.
  const callConversationId = call.room?.type === 'conversation' ? call.room.id : null;
  useEffect(() => {
    if (!callConversationId) return;
    setIncomingCalls((current) =>
      current.some((invite) => invite.conversationId === callConversationId)
        ? current.filter((invite) => invite.conversationId !== callConversationId)
        : current,
    );
  }, [callConversationId]);

  const cancelOutgoingInvitation = () => {
    const invitationId = outgoingInvitationId.current;
    outgoingInvitationId.current = null;
    outgoingInviteRoomSeen.current = false;
    if (invitationId && socket?.connected) socket.emit('call:cancel', { invitationId });
  };

  const leaveCall = () => {
    callStartGeneration.current++;
    cancelOutgoingInvitation();
    call.leave();
    forgetLastCall();
  };
  // 0.50: after a reload or restart, offer to rejoin the call you were in (for 15 minutes).
  const lastCallKey = `orbit-last-call:${data.me.id}`;
  const forgetLastCall = () => {
    try {
      localStorage.removeItem(lastCallKey);
    } catch {
      // Storage unavailable: nothing to forget.
    }
  };
  const [rejoinOffer, setRejoinOffer] = useState<{ type: 'channel' | 'conversation'; id: string } | null>(
    () => {
      try {
        const saved = JSON.parse(localStorage.getItem(lastCallKey) ?? 'null') as {
          type?: string;
          id?: string;
          at?: number;
        } | null;
        if (
          saved &&
          (saved.type === 'channel' || saved.type === 'conversation') &&
          typeof saved.id === 'string' &&
          typeof saved.at === 'number' &&
          Date.now() - saved.at < 15 * 60_000
        )
          return { type: saved.type, id: saved.id };
      } catch {
        // No saved call.
      }
      return null;
    },
  );
  const hadCall = useRef(false);
  const currentCallRoom = call.room ? `${call.room.type}:${call.room.id}` : '';
  useEffect(() => {
    if (!currentCallRoom) {
      // The call ended normally (not a reload): nothing to rejoin.
      if (hadCall.current) forgetLastCall();
      hadCall.current = false;
      return;
    }
    hadCall.current = true;
    setRejoinOffer(null);
    const [type, id] = currentCallRoom.split(':');
    const save = () => {
      try {
        localStorage.setItem(lastCallKey, JSON.stringify({ type, id, at: Date.now() }));
      } catch {
        // Storage unavailable: no rejoin offer after a restart.
      }
    };
    save();
    const timer = window.setInterval(save, 20_000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentCallRoom]);
  // 0.40: alone in any call for 3 minutes → Orbit hangs up for you, tells you, and keeps a note
  // in your inbox that only you can see.
  const othersInCall = (call.participants ?? []).filter((participant) => !participant.local).length;
  const aloneRoom =
    call.room && !othersInCall && !call.reconnecting ? `${call.room.type}:${call.room.id}` : '';
  const callTitleRef = useRef('');
  const leaveCallRef = useRef(leaveCall);
  // 0.50: pings drop down from the bell for a few seconds (not in Do not disturb, not for the chat you're in).
  const [pings, setPings] = useState<
    { id: string; type: 'channel' | 'conversation'; scopeId: string; authorId: string; everyone: boolean }[]
  >([]);
  const dismissPing = useCallback(
    (id: string) => setPings((current) => current.filter((ping) => ping.id !== id)),
    [],
  );
  // 0.53 (#3): the drop-downs hang centred under the bell, and a ringing call can be hidden with X.
  const bellButton = useRef<HTMLButtonElement>(null);
  const [bellSpot, setBellSpot] = useState<{ left: number; top: number; width: number } | null>(null);
  // 0.61.3: bell notes (update ready, reminders …) count too — alone they hung at the window's right edge, not the bell.
  const dropCount = pings.length + incomingCalls.length + (rejoinOffer ? 1 : 0) + bellNotes.length;
  useLayoutEffect(() => {
    if (!dropCount) return;
    const place = () => {
      const bell = bellButton.current?.getBoundingClientRect();
      if (!bell) return setBellSpot(null);
      const width = Math.min(340, window.innerWidth - 24);
      const centre = bell.left + bell.width / 2;
      const left = Math.round(Math.min(Math.max(centre - width / 2, 12), window.innerWidth - width - 12));
      const top = Math.round(bell.bottom + 10);
      setBellSpot((current) =>
        current?.left === left && current.top === top && current.width === width
          ? current
          : { left, top, width },
      );
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [dropCount]);
  const addPingRef = useRef(
    (type: 'channel' | 'conversation', scopeId: string, authorId: string, everyone: boolean) => {
      void type;
      void scopeId;
      void authorId;
      void everyone;
    },
  );
  addPingRef.current = (type, scopeId, authorId, everyone) => {
    if (notificationPrefs.current.status === 'dnd') return;
    const view = alertContext.current;
    if (document.hasFocus() && view.selection?.type === type && view.selection.id === scopeId) return;
    const id = crypto.randomUUID();
    setPings((current) => [...current.slice(-2), { id, type, scopeId, authorId, everyone }]);
    window.setTimeout(() => dismissPing(id), 6500);
  };
  leaveCallRef.current = leaveCall;
  useEffect(() => {
    if (!aloneRoom) return;
    const where = callTitleRef.current;
    const timer = window.setTimeout(() => {
      leaveCallRef.current();
      const body = `You were the only one in ${where || 'the call'} for 3 minutes, so Orbit hung up for you.`;
      addLocalNotice(data.me.id, 'You left an empty call', body);
      void confirmAction({ title: 'You left an empty call', body, confirmLabel: 'OK', notice: true });
    }, ALONE_IN_CALL_MS);
    return () => window.clearTimeout(timer);
  }, [aloneRoom, data.me.id]);

  useEffect(() => {
    if (call.room) {
      outgoingInviteRoomSeen.current = true;
      return;
    }
    if (!outgoingInviteRoomSeen.current || !outgoingInvitationId.current) return;
    const invitationId = outgoingInvitationId.current;
    outgoingInvitationId.current = null;
    outgoingInviteRoomSeen.current = false;
    if (socket?.connected) socket.emit('call:cancel', { invitationId });
  }, [call.room, socket]);

  const startCall = (type: 'channel' | 'conversation', id: string, video = false) =>
    callActions.startCall(
      {
        addRinging, call, callRoomRef, callStartGeneration, cancelOutgoingInvitation, connectingCall,
        data, notify, outgoingInvitationId, outgoingInviteRoomSeen, pendingInvitationAction, socket,
        voiceRooms,
      },
      type, id, video,
    );

  /** 0.53 (#39): ring people who aren't in your call (a group call, or the other person in a DM). */
  const ringIntoCall = async (userIds: string[]) => {
    const room = call.room;
    if (!room || room.type !== 'conversation' || !userIds.length) return;
    if (!socket?.connected) return notify('Reconnect to the host before ringing anyone.');
    try {
      const result = (await socket.timeout(12000).emitWithAck('call:invite', {
        conversationId: room.id,
        video: call.cameraOn,
        userIds,
      })) as { invitationId?: string; recipientIds?: string[]; expiresAt?: number; error?: string };
      if (result.error) throw new Error(result.error);
      if (result.invitationId && result.recipientIds?.length && result.expiresAt)
        addRinging(result.recipientIds, result.invitationId, result.expiresAt);
      const offline = userIds.filter((id) => !result.recipientIds?.includes(id));
      if (offline.length)
        notify(
          `${listNames(offline.map((id) => usersById.get(id)?.displayName ?? 'Someone'))} ${offline.length === 1 ? "isn't" : "aren't"} online right now.`,
        );
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not ring them');
    }
  };

  const acceptIncomingCall = (invite: IncomingCall) =>
    callActions.acceptIncomingCall(
      {
        acceptedInvitationEvents, call, callStartGeneration, cancelOutgoingInvitation, data, notify,
        pendingInvitationAction, queryClient, select, setAcceptingCallId, setActiveServer,
        setIncomingCalls, setNotificationsOpen, socket, stopIncomingRingtone,
      },
      invite,
    );

  const acceptIncomingCallRef = useRef(acceptIncomingCall);
  acceptIncomingCallRef.current = acceptIncomingCall;
  // A call can't be joined before this device's encryption is ready (it's still getting ready right after Orbit opens).
  const encryptionChecking = useE2ee((state) => state.status === 'checking');
  // 0.76: a server's welcome waits for the recovery key (two dialogs at once hide each other from screen readers).
  const recoveryShowing = useE2ee((state) => !!state.recoveryToShow);
  useEffect(() => {
    if (!answerWanted || !socket || encryptionChecking) return;
    const answer = async () => {
      if (!socket.connected) return;
      socket.off('connect', answer);
      setAnswerWanted(null);
      if (Date.now() > answerWanted.until) return;
      try {
        const reply = (await socket.timeout(5000).emitWithAck('call:pending', {
          conversationId: answerWanted.conversationId,
        })) as { invite?: Omit<IncomingCall, 'receivedAt'>; error?: string };
        if (!reply.invite) return notify(reply.error ?? 'The call is no longer ringing');
        const invite = { ...reply.invite, receivedAt: Date.now() };
        if (answerWanted.ring)
          return setIncomingCalls((current) =>
            [...current.filter((item) => item.invitationId !== invite.invitationId), invite].slice(-3),
          );
        await acceptIncomingCallRef.current(invite);
      } catch {
        notify('Could not answer the call. Open the chat and call back.');
      }
    };
    socket.on('connect', answer);
    void answer();
    return () => {
      socket.off('connect', answer);
    };
  }, [answerWanted, socket, encryptionChecking]);
  const declineIncomingCall = (invitationId: string) =>
    callActions.declineIncomingCall(
      {
        declinedInvitationEvents, notify, pendingInvitationAction, setAcceptingCallId, setIncomingCalls,
        socket, stopIncomingRingtone,
      },
      invitationId,
    );

  useEffect(() => {
    localStorage.setItem(`nexus-sidebar-width:${data.me.id}`, String(sidebarWidth));
  }, [data.me.id, sidebarWidth]);

  useEffect(() => {
    const element = sidebarRef.current;
    if (!element) return;
    // 0.80.1: its layout width. Measured on screen it came out 3 px short while the app was still scaling in as it
    // opened, and stayed that way (the layout width itself never changed, so this never ran again).
    const observer = new ResizeObserver(([entry]) =>
      setRenderedSidebarWidth(Math.round(entry?.borderBoxSize?.[0]?.inlineSize ?? element.offsetWidth)),
    );
    observer.observe(element, { box: 'border-box' });
    return () => observer.disconnect();
  }, [sidebar]);

  const clampSidebarWidth = (width: number) => Math.min(390, Math.max(190, Math.round(width)));

  useEffect(() => {
    const media = window.matchMedia('(max-width: 850px)');
    const phoneMedia = window.matchMedia(PHONE_QUERY);
    const onChange = () => {
      setCompactViewport(media.matches);
      setCompactDetailsOpen(false);
    };
    const onPhone = () => setPhoneViewport(phoneMedia.matches);
    media.addEventListener('change', onChange);
    phoneMedia.addEventListener('change', onPhone);
    return () => {
      media.removeEventListener('change', onChange);
      phoneMedia.removeEventListener('change', onPhone);
    };
  }, []);

  useEffect(() => {
    setCompactDetailsOpen(false);
  }, [selection?.type, selection?.id, notificationsOpen]);

  // 0.72 (Day 2 item 8, step 4): phone notifications — this device's push subscription follows the switch.
  usePushSubscription(data.me.id, data.settings.notifications);
  useEffect(() => {
    notificationPrefs.current = {
      conversations: data.conversations,
      enabled: data.settings.notifications,
      status: data.me.status,
      hiddenIds: data.settings.hiddenChats?.ids ?? [],
    };
  }, [data.conversations, data.settings.notifications, data.me.status, data.settings.hiddenChats?.ids]);

  // Day 2 #6: whoever runs the server hears about a nearly full disk at start (once a day).
  useEffect(() => {
    if (data.owner) void checkServerDisk();
  }, [data.owner]);
  useEffect(
    () =>
      startLiveEvents({
        acceptedInvitationEvents, addPingRef, alertContext, callRoomRef, data, declinedInvitationEvents,
        inboxState, liveRefreshRef, markRingtoneHandled, mediaPreferencesRef, notificationPrefs,
        outgoingInvitationId, outgoingInviteRoomSeen, pendingInvitationAction, queryClient,
        requestLiveRefresh, ringingInvitationId, setConnected, setEditedChannelMention, setIncomingCalls,
        setNotificationTarget, setPresence, setQueueVersion, setSocket, setVoiceRooms, setWhispers,
        stopIncomingRingtone, voicePresenceRef,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- moved as it was (liveEvents.ts), with the same dependencies
    [queryClient, data.me.id, stopIncomingRingtone, markRingtoneHandled, requestLiveRefresh],
  );
  useEffect(() => {
    const onOnline = () => void wakeQueue(data.me.id, () => setQueueVersion((v) => v + 1));
    const onVisible = () => {
      if (isAppVisible()) onOnline();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [data.me.id]);
  // Day 4: the Friends page shows when no chat is selected.
  const [friendsOpen, setFriendsOpen] = useState(false);
  useEffect(() => {
    if (selection || (friendsOpen && !activeServerId)) return;
    if (activeServerId) {
      const first = data.servers
        .find((s) => s.id === activeServerId)
        ?.channels.find((c) => c.type === 'text');
      if (first) autoSelect({ type: 'channel', id: first.id });
    } else {
      // Receiving a first DM must not open it and mark unseen messages as read.
      // Notes to self (only you in it) is never opened by itself.
      const first = data.conversations.find(
        (conversation) =>
          !conversation.hidden &&
          !conversation.request &&
          initialConversationIds.current.has(conversation.id) &&
          conversation.members.some((member) => member.id !== data.me.id),
      );
      if (first) autoSelect({ type: 'conversation', id: first.id });
    }
  }, [selection, friendsOpen, activeServerId, data.servers, data.conversations, data.me.id, autoSelect]);
  useEffect(() => {
    const handler = (event: globalThis.KeyboardEvent) => {
      if (!commandKey(event) || event.altKey || event.defaultPrevented) return;
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!useUI.getState().searchOpen && document.activeElement instanceof HTMLElement)
          searchReturnFocus.current = document.activeElement;
        openSearch('navigate');
      }
      if (event.key.toLowerCase() === 'f') {
        event.preventDefault();
        if (!useUI.getState().searchOpen && document.activeElement instanceof HTMLElement)
          searchReturnFocus.current = document.activeElement;
        openSearch(selection ? 'messages' : 'navigate');
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [openSearch, selection]);
  const selectedChannel =
    selection?.type === 'channel'
      ? data.servers.flatMap((s) => s.channels).find((c) => c.id === selection.id)
      : undefined;
  const selectedConversation =
    selection?.type === 'conversation' ? data.conversations.find((c) => c.id === selection.id) : undefined;
  // 0.59 (#26): one of the made-up chats the decoy PIN shows (drawn here, nothing goes to the host).
  const decoySelected = isDecoyId(selectedConversation?.id);
  // 0.59 (#27): admins hear when someone waits to join; people waiting hear the answer.
  useJoinNotices(data.servers);
  useEffect(() => {
    if (
      notificationTarget &&
      (selection?.type !== notificationTarget.scopeType || selection.id !== notificationTarget.scopeId)
    )
      setNotificationTarget(null);
  }, [notificationTarget, selection]);
  // 0.59 bugs (#10): a hidden chat you unlocked with your PIN stays open (it closed again at once, so hidden chats
  // — and the decoy's made-up ones — couldn't be read).
  const unlockedOpen = !!unlockedHidden?.some((chat) => chat.id === selectedConversation?.id);
  useEffect(() => {
    if (
      (selection?.type === 'channel' && !selectedChannel) ||
      (selection?.type === 'conversation' &&
        (!selectedConversation || (selectedConversation.hidden && !unlockedOpen)))
    )
      select(null);
  }, [selection, selectedChannel, selectedConversation, select, unlockedOpen]);
  const isSelfConversation = (conversation?: Conversation) =>
    !!conversation && conversation.members.length === 1 && conversation.members[0].id === data.me.id;
  const title =
    selectedChannel?.name ??
    (isSelfConversation(selectedConversation) ? 'Notes to self' : undefined) ??
    (selectedConversation?.name ||
      selectedConversation?.members
        .filter((m) => m.id !== data.me.id)
        .map((m) => m.displayName)
        .join(', ')) ??
    'Choose a conversation';
  const currentServer = data.servers.find((s) => s.id === activeServerId);
  // 0.57 (#3, #17): a server's own theme shows while you're in it (unless you switched server themes off);
  // the open channel's section colour becomes the accent, and its font is used for messages.
  const serverTheme = currentServer?.theme && serverThemesShown ? currentServer.theme : null;
  const themedChannel =
    serverTheme && selectedChannel?.serverId === currentServer?.id ? selectedChannel : undefined;
  const sectionAccent = themedChannel ? serverTheme?.sections[themedChannel.category] : undefined;
  const channelFont = themedChannel ? serverTheme?.fonts[themedChannel.id] : undefined;
  const ownPresenceLabel =
    data.me.status === 'dnd'
      ? 'Do not disturb'
      : data.me.status.charAt(0).toUpperCase() + data.me.status.slice(1);
  const peers =
    selectedConversation?.members ??
    (currentServer ? data.users.filter((u) => u.id === data.me.id || false) : []);
  const navigation = navigationByUser[data.me.id] ?? { serverOrder: [], shortcuts: [] };
  const availableShortcutKeys = useMemo(
    () => [
      ...data.servers.flatMap((server) =>
        server.channels
          .filter((channel) => channel.type === 'text' && channel.canView)
          .map((channel) => `channel:${channel.id}`),
      ),
      ...data.conversations
        .filter((conversation) => !conversation.hidden && !conversation.request)
        .map((conversation) => `conversation:${conversation.id}`),
    ],
    [data.servers, data.conversations],
  );
  useEffect(() => {
    pruneShortcuts(data.me.id, availableShortcutKeys);
  }, [data.me.id, availableShortcutKeys, pruneShortcuts]);
  // Pinned messages / shared files drop down from the conversation header.
  const [headerPanel, setHeaderPanel] = useState<'pins' | 'files' | 'threads' | null>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const headerPanelScope = selection ? `${selection.type}:${selection.id}` : '';
  useEffect(() => {
    setHeaderPanel(null);
  }, [headerPanelScope]);
  // Chats and servers are two modes of the top bar. No active server = chat mode.
  const chatMode = !activeServerId;
  useEffect(() => {
    if (!chatMode) setFriendsOpen(false);
  }, [chatMode]);
  const lastServerId = useRef<string | null>(null);
  if (activeServerId) lastServerId.current = activeServerId;
  const lastChatId = useRef<string | null>(null);
  if (selection?.type === 'conversation') lastChatId.current = selection.id;
  // The tab strips scroll sideways with an ordinary mouse wheel.
  // Glides toward the target instead of jumping a whole wheel step at a time.
  const sideScroll = useRef(new WeakMap<HTMLElement, { target: number; frame: number }>());
  const scrollSideways = (event: ReactWheelEvent<HTMLDivElement>) => {
    const strip = event.currentTarget;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || strip.scrollWidth <= strip.clientWidth) return;
    const state = sideScroll.current.get(strip) ?? { target: strip.scrollLeft, frame: 0 };
    sideScroll.current.set(strip, state);
    const max = strip.scrollWidth - strip.clientWidth;
    state.target = Math.max(0, Math.min(max, (state.frame ? state.target : strip.scrollLeft) + event.deltaY));
    if (state.frame) return;
    const step = () => {
      const distance = state.target - strip.scrollLeft;
      if (Math.abs(distance) < 1 || !strip.isConnected) {
        strip.scrollLeft = state.target;
        state.frame = 0;
        return;
      }
      const before = strip.scrollLeft;
      strip.scrollLeft += Math.abs(distance) < 3 ? distance : distance * 0.24;
      if (strip.scrollLeft === before) {
        state.frame = 0;
        return;
      }
      state.frame = requestAnimationFrame(step);
    };
    state.frame = requestAnimationFrame(step);
  };
  const orderedServers = [...data.servers].sort((first, second) => {
    const firstIndex = navigation.serverOrder.indexOf(first.id);
    const secondIndex = navigation.serverOrder.indexOf(second.id);
    if (firstIndex < 0 && secondIndex < 0) return 0;
    if (firstIndex < 0) return 1;
    if (secondIndex < 0) return -1;
    return firstIndex - secondIndex;
  });
  const visibleShortcuts = navigation.shortcuts.flatMap(
    (target): { target: NonNullable<Selection>; label: string; serverId: string | null }[] => {
      if (target.type === 'channel') {
        const server = data.servers.find((entry) =>
          entry.channels.some((channel) => channel.id === target.id),
        );
        const channel = server?.channels.find((entry) => entry.id === target.id);
        return server && channel?.type === 'text' && channel.canView
          ? [{ target, label: `#${channel.name} · ${server.name}`, serverId: server.id }]
          : [];
      }
      const conversation = data.conversations.find((entry) => entry.id === target.id && !entry.hidden);
      if (!conversation) return [];
      const label =
        conversation.name ||
        conversation.members
          .filter((member) => member.id !== data.me.id)
          .map((member) => member.displayName)
          .join(', ');
      return [{ target, label, serverId: null }];
    },
  );
  function moveServer(sourceId: string, targetId: string) {
    const ids = orderedServers.map((server) => server.id);
    const sourceIndex = ids.indexOf(sourceId),
      targetIndex = ids.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0 || sourceIndex === targetIndex) return;
    ids.splice(sourceIndex, 1);
    ids.splice(targetIndex, 0, sourceId);
    setServerOrder(data.me.id, ids);
  }
  const hasShortcut = (target: NonNullable<Selection>) =>
    navigation.shortcuts.some((item) => item.type === target.type && item.id === target.id);
  const togglePinnedShortcut = (target: NonNullable<Selection>) => {
    if (!toggleShortcut(data.me.id, target))
      notify(`You can keep up to ${MAX_SHORTCUTS} shortcuts. Remove one before adding another.`);
  };
  // 0.67.2: a chat dropped on the pinned bar is pinned; its copy flies the short way from the drop to its tab.
  const pinDroppedChat = (id: string, x: number, y: number) => {
    const target = { type: 'conversation' as const, id };
    if (hasShortcut(target) || !data.conversations.some((conversation) => conversation.id === id)) return;
    const row = document.querySelector(`[data-chat-row="${id}"]`)?.getBoundingClientRect();
    togglePinnedShortcut(target);
    if (row) flyToTop(id, new DOMRect(x - row.width / 2, y - row.height / 2, row.width, row.height));
  };
  const selectScope = (target: Selection) => {
    setNotificationsOpen(false);
    setNotificationTarget(null);
    setFriendsOpen(false);
    select(target);
  };
  const [invitesOpen, setInvitesOpen] = useState(false);
  const blocksQuery = useQuery({ queryKey: ['blocks'], queryFn: () => api<string[]>('/blocks') });
  const blockedIds = useMemo(() => new Set(blocksQuery.data ?? []), [blocksQuery.data]);
  const directConversationWith = (user: User) =>
    data.conversations.find(
      (conversation) =>
        conversation.kind === 'dm' && conversation.members.some((member) => member.id === user.id),
    );
  const openDirectMessage = async (user: User) => {
    if (user.id === data.me.id) return;
    const existing = directConversationWith(user);
    // An open DM you already have needs nothing from the host first.
    if (existing && !existing.hidden) {
      setActiveServer(null);
      selectScope({ type: 'conversation', id: existing.id });
      return;
    }
    try {
      if (existing?.hidden) await patch(`/conversations/${existing.id}`, { hidden: false });
      const id = existing?.id ?? (await post<{ id: string }>('/conversations', { userIds: [user.id] })).id;
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      setActiveServer(null);
      selectScope({ type: 'conversation', id });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not open a conversation');
    }
  };
  const toggleBlock = async (user: User) => {
    const blocked = blockedIds.has(user.id);
    if (
      !blocked &&
      !(await confirmAction({
        title: `Block ${user.displayName}?`,
        body: 'They will not be able to message or call you in direct conversations. You can unblock them at any time.',
        confirmLabel: 'Block',
        danger: true,
      }))
    )
      return;
    await setUserBlocked(
      queryClient,
      user.id,
      !blocked,
      notify,
      blocked ? `${user.displayName} unblocked` : `${user.displayName} blocked`,
      () => requestLiveRefresh(['call-history']),
    );
  };
  // 0.50: muting shows at once; the server catches up (and it flips back if that fails).
  // 0.53 (#43): toggles in a menu that stays open read the newest state, not the one the menu opened with.
  const latestBootstrap = () => queryClient.getQueryData<Bootstrap>(['bootstrap']);
  const toggleConversationMute = (conversation: Conversation) =>
    setConversationMuted(
      queryClient,
      conversation.id,
      !(
        latestBootstrap()?.conversations.find((entry) => entry.id === conversation.id)?.muted ??
        conversation.muted
      ),
      notify,
    );
  const markRead = async (target: { type: 'channel' | 'conversation' | 'server'; id: string }) => {
    // The badge clears at once; the server catches up in the background.
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) => current && withUnread(current, target, 0),
    );
    try {
      if (target.type === 'channel') await post(`/reads/channel/${target.id}`, {});
      else if (target.type === 'server') {
        const server = data.servers.find((entry) => entry.id === target.id);
        await Promise.all(
          (server?.channels ?? [])
            .filter((channel) => channel.unread > 0 && channel.type === 'text')
            .map((channel) => post(`/reads/channel/${channel.id}`, {})),
        );
      } else {
        // Session 5 hosts mark the whole conversation read with `all` (also when it's empty).
        // Older hosts only take message ids, so acknowledge every loaded page, newest first,
        // including your own messages (that also clears a manual "Mark unread").
        const path = `/reads/conversation/${target.id}`;
        // Updated hosts take "all" without message ids, so there's nothing to download first.
        const quick = await post<{ all?: boolean }>(path, { messageIds: [], all: true }).catch(() => null);
        if (quick?.all) {
          void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
          requestLiveRefresh(['notifications']);
          return;
        }
        let page = await api<HistoryWindow>(`/messages/conversation/${target.id}`, {
          headers: { 'X-Nexus-Account': data.me.id },
        });
        let ids = page.messages.slice(-100).map((message) => message.id);
        let wholeChat = false;
        try {
          wholeChat = !!(await post<{ all?: boolean }>(path, { messageIds: ids, all: true }))?.all;
        } catch (error) {
          if (ids.length) throw error;
        }
        for (let older = 0; !wholeChat && older < 10 && page.hasMoreBefore && page.messages.length; older++) {
          page = await api<HistoryWindow>(
            `/messages/conversation/${target.id}${historySuffix({ kind: 'before', id: page.messages[0].id })}`,
            { headers: { 'X-Nexus-Account': data.me.id } },
          );
          ids = page.messages.slice(-100).map((message) => message.id);
          if (ids.length) await post(path, { messageIds: ids, all: true });
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      requestLiveRefresh(['notifications']);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not mark as read');
    }
  };
  // ── Day 4: friends, read-receipt privacy, notes to self ──
  const friendsQuery = useQuery({
    queryKey: ['friends'],
    queryFn: () => api<FriendList>('/friends'),
    retry: (failures, error) => !friendsUnavailable(error) && failures < 2,
  });
  const friendsAvailable = !!data.social?.friends && !friendsUnavailable(friendsQuery.error);

  const friendState = (userId: string) =>
    friendsQuery.data?.friends.some((entry) => entry.userId === userId)
      ? 'friend'
      : friendsQuery.data?.incoming.some((entry) => entry.userId === userId)
        ? 'incoming'
        : friendsQuery.data?.outgoing.some((entry) => entry.userId === userId)
          ? 'outgoing'
          : 'none';
  const friendIds = useMemo(
    () => new Set((friendsQuery.data?.friends ?? []).map((entry) => entry.userId)),
    [friendsQuery.data],
  );
  // 0.59 (#9): a note under the bell on a friend's birthday.
  useFriendBirthdays(data.me.id, data.users, friendIds);
  const receiptsHiddenFrom = new Set(data.settings.receiptsHiddenFrom ?? []);
  const friendAction = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      void queryClient.invalidateQueries({ queryKey: ['friends'] });
      notify(done);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'That did not work. Try again.');
    }
  };
  const friendMenuItem = (user: User) =>
    menus.friendMenuItem({ friendAction, friendState }, user);
  const setReceiptsHidden = async (user: User, hidden: boolean) => {
    // Shown at once (the menu stays open), corrected by the refresh below.
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) =>
        current && {
          ...current,
          settings: {
            ...current.settings,
            receiptsHiddenFrom: hidden
              ? [...new Set([...(current.settings.receiptsHiddenFrom ?? []), user.id])]
              : (current.settings.receiptsHiddenFrom ?? []).filter((id) => id !== user.id),
          },
        },
    );
    try {
      await api(`/privacy/read-receipts/${user.id}`, { method: 'PUT', body: JSON.stringify({ hidden }) });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      notify(
        hidden
          ? `${user.displayName} won't see when you read their messages`
          : `${user.displayName} can see when you read their messages again`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change read receipts');
    }
  };
  useEffect(() => {
    if (!socket) return;
    // 1.0.2: who you can see follows your friends and requests, so the people list reloads with them.
    const refreshFriends = () => {
      void queryClient.invalidateQueries({ queryKey: ['friends'] });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    };
    const nameOf = (id: string) =>
      alertContext.current.users.find((entry) => entry.id === id)?.displayName ?? 'Someone';
    const requested = ({ fromId, displayName }: { fromId: string; displayName?: string }) => {
      refreshFriends();
      // Someone new on the host may not be in the list of people yet.
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      const name = displayName ?? nameOf(fromId);
      notify(`${name} sent you a friend request`);
      if (notificationPrefs.current.status === 'dnd' || !alertAllowed(data.me.id, fromId)) return;
      playNotificationSound(data.me.id, mediaPreferencesRef.current.speakerId);
      if (!(document.hasFocus() && isAppVisible()) && notificationPrefs.current.enabled && canNotify())
        desktopNotification(name.slice(0, 100), 'Sent you a friend request');
    };
    const accepted = ({ userId, displayName }: { userId: string; displayName?: string }) => {
      refreshFriends();
      notify(`${displayName ?? nameOf(userId)} accepted your friend request`);
    };
    socket.on('friends:changed', refreshFriends);
    socket.on('friends:request', requested);
    socket.on('friends:accepted', accepted);
    return () => {
      socket.off('friends:changed', refreshFriends);
      socket.off('friends:request', requested);
      socket.off('friends:accepted', accepted);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, data.me.id]);
  const selfConversationId = data.conversations.find((conversation) => isSelfConversation(conversation))?.id;
  /** 0.53 (#26): deletes every note (pictures and files too) after asking. */
  const clearNotes = async () => {
    if (
      !(await confirmAction({
        title: 'Clear all your notes?',
        body: 'Every note in Notes to self is deleted, with its pictures and files. This can’t be undone.',
        confirmLabel: 'Clear all',
        danger: true,
      }))
    )
      return;
    try {
      const result = await post<{ removed: number }>('/conversations/self/clear', {});
      if (selfConversationId) requestLiveRefresh(['messages', 'conversation', selfConversationId]);
      notify(result.removed ? 'Notes cleared' : 'There were no notes to clear');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not clear your notes');
    }
  };
  // Compact header: pins, files, threads, whiteboard, wallpaper and clear-notes, each named, in one menu.
  const chatHeaderTools =
    !notificationsOpen &&
    !!selection &&
    !decoySelected &&
    (selection.type === 'conversation' || selectedChannel?.type === 'text');
  const togglePanel = (kind: 'pins' | 'files' | 'threads') => () =>
    setHeaderPanel((open) => (open === kind ? null : kind));
  const moreItems: (MenuItem | false | null | undefined)[] =
    notificationsOpen || !selection || decoySelected
      ? []
      : [
          chatHeaderTools && { type: 'label', label: 'In this chat' },
          chatHeaderTools && { label: 'Pinned messages', icon: <Pin size={16} />, onSelect: togglePanel('pins') },
          chatHeaderTools && { label: 'Shared files', icon: <Paperclip size={16} />, onSelect: togglePanel('files') },
          chatHeaderTools &&
            data.features?.includes('thread-list') && {
              label: 'Threads',
              icon: <MessagesSquare size={16} />,
              onSelect: togglePanel('threads'),
            },
          { type: 'separator' },
          { type: 'label', label: 'Look and tools' },
          data.features?.includes('whiteboards') && {
            label: 'Whiteboard',
            icon: <PenTool size={16} />,
            onSelect: () => setBoardOpen(true),
          },
          chatHeaderTools && {
            label: 'Wallpaper & theme',
            icon: <Palette size={16} />,
            onSelect: () =>
              setLookFor({
                scope: { type: selection.type === 'conversation' ? 'conversation' : 'channel', id: selection.id },
                name:
                  selection.type === 'conversation'
                    ? selectedConversation
                      ? conversationLabel(selectedConversation)
                      : 'This chat'
                    : `#${selectedChannel?.name ?? 'channel'}`,
              }),
          },
          isSelfConversation(selectedConversation) &&
            data.features?.includes('notes-clear') && { type: 'separator' },
          isSelfConversation(selectedConversation) &&
            data.features?.includes('notes-clear') && {
              label: 'Clear all notes',
              icon: <Trash2 size={16} />,
              danger: true,
              onSelect: () => void clearNotes(),
            },
        ];
  const openNotes = async () => {
    // Session-1 fix (#1): your notes chat is already known after the first time, so it opens without asking the host.
    if (selfConversationId) {
      setActiveServer(null);
      selectScope({ type: 'conversation', id: selfConversationId });
      return;
    }
    try {
      const { id } = await post<{ id: string }>('/conversations/self', {});
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      setActiveServer(null);
      selectScope({ type: 'conversation', id });
    } catch (error) {
      notify(
        error instanceof ApiError && (error.status === 404 || error.status === 405)
          ? "Notes to self need your online server's latest update."
          : error instanceof Error
            ? error.message
            : 'Could not open your notes',
      );
    }
  };
  const openFriends = () => {
    setNotificationsOpen(false);
    setNotificationTarget(null);
    setFriendsOpen(true);
    select(null);
  };
  // 0.70 (phones): what's open shows instead of the list; Back (on screen, or the phone's own) returns to it.
  const phoneMain = phoneOpen || notificationsOpen || (friendsOpen && !selection);
  const leavePhoneMain = useCallback(() => {
    closePhoneView();
    setNotificationsOpen(false);
    setNotificationTarget(null);
    setFriendsOpen(false);
  }, [closePhoneView]);
  useBackCloses(phoneViewport && phoneMain, leavePhoneMain);
  useBackCloses(compactViewport && compactDetailsOpen && !!selection && !notificationsOpen, () =>
    setCompactDetailsOpen(false),
  );
  const phoneBack = () => {
    if ((window.history.state as { orbitPhone?: boolean } | null)?.orbitPhone) window.history.back();
    else leavePhoneMain();
  };
  // 0.71: on a phone, swiping right across what's open goes back too.
  const phoneMainRef = useRef<HTMLElement>(null);
  useSwipe(phoneMainRef, 'right', SWIPE_BACK_PX, phoneBack, phoneViewport && phoneMain);
  // 0.59 (#7): a nickname in the server or chat you're looking at.
  const nicknameItem = (user: User) =>
    menus.nicknameItem({ data, hostFeatures, queryClient, selection }, user);
  const copyUsernameOf = (user: User) =>
    void copyText(`@${user.username}`).then((ok) => notify(ok ? 'Username copied' : 'Could not copy'));
  // 0.72.1: a chat's notification choices together (the chat menu, design D).
  const chatNotifyGroup = (conversation: Conversation): MenuItem => ({
    type: 'group',
    label: 'Notifications',
    icon: <Bell size={16} />,
    items: [
      { type: 'label', label: 'Notifications' },
      {
        type: 'check',
        look: 'switch',
        icon: <BellOff size={16} />,
        label: 'Mute conversation',
        checked: conversation.muted,
        keepOpen: true,
        onSelect: () => void toggleConversationMute(conversation),
      },
      chatNotifyItem(data.me.id, { type: 'conversation', id: conversation.id }, 'Notification settings…'),
    ],
  });
  // 0.72.1 (the chat menu, design D — feedback: "lets do D"): someone else's menu in parts, so a direct chat's
  // menu can put its own lines between them. The rarely used ones sit in groups that open beside the menu.
  const personMenu = (user: User) =>
    menus.personMenu(
      {
        blockedIds, chatNotifyGroup, copyUsernameOf, data, directConversationWith, friendIds,
        friendMenuItem, friendsAvailable, hostFeatures, latestBootstrap, nicknameItem, openDirectMessage,
        queryClient, receiptsHiddenFrom, setReceiptsHidden, toggleBlock,
      },
      user,
    );
  const userMenu = (user: User) =>
    menus.userMenu(
      {
        copyUsernameOf, data, nicknameItem, notify, personMenu, setSettingsOpen, setStatusOpen,
      },
      user,
    );
  const [deletingServer, setDeletingServer] = useState<Server | null>(null);
  // ── Broadcasts (session 5) ──
  const [broadcasts, setBroadcasts] = useState<BroadcastInfo[]>(data.broadcasts ?? []);
  useEffect(() => setBroadcasts(data.broadcasts ?? []), [data.broadcasts]);
  const [dismissedBroadcasts, setDismissedBroadcasts] = useState<ReadonlySet<string>>(new Set());
  const broadcastOf = (channelId?: string | null) =>
    channelId ? broadcasts.find((entry) => entry.channelId === channelId) : undefined;
  const broadcastStaff = (info: BroadcastInfo) =>
    info.hostId === data.me.id ||
    ['owner', 'admin'].includes(data.servers.find((server) => server.id === info.serverId)?.role ?? '');
  const broadcastStaffRef = useRef(broadcastStaff);
  broadcastStaffRef.current = broadcastStaff;
  const canSpeakInBroadcast = (info: BroadcastInfo) =>
    broadcastStaff(info) || info.speakerIds.includes(data.me.id);
  useEffect(() => {
    if (!socket) return;
    const started = (info: BroadcastInfo) => {
      setBroadcasts((current) => [...current.filter((entry) => entry.channelId !== info.channelId), info]);
      if (
        info.hostId === data.me.id ||
        notificationPrefs.current.status === 'dnd' ||
        !alertAllowed(data.me.id, info.hostId)
      )
        return;
      const host =
        alertContext.current.users.find((user) => user.id === info.hostId)?.displayName ?? 'Someone';
      const server =
        alertContext.current.servers.find((entry) => entry.id === info.serverId)?.name ?? 'a server';
      playNotificationSound(data.me.id, mediaPreferencesRef.current.speakerId);
      if (document.hasFocus() && isAppVisible()) return;
      requestAttention();
      if (notificationPrefs.current.enabled && canNotify())
        desktopNotification(`📡 ${info.name}`.slice(0, 100), `${host} went live in ${server}`.slice(0, 300));
    };
    const ended = ({ channelId }: { channelId: string }) =>
      setBroadcasts((current) => current.filter((entry) => entry.channelId !== channelId));
    const changed = (info: BroadcastInfo) =>
      setBroadcasts((current) => {
        // 0.59 (#15): the host and admins hear about a newly raised hand.
        const before = current.find((entry) => entry.channelId === info.channelId);
        const raised = (info.hands ?? []).filter((userId) => !(before?.hands ?? []).includes(userId));
        if (raised.length && broadcastStaffRef.current(info))
          queueMicrotask(() =>
            notify(
              `✋ ${raised.map((userId) => alertContext.current.users.find((user) => user.id === userId)?.displayName ?? 'Someone').join(', ')} raised a hand in ${info.name}`,
            ),
          );
        return current.map((entry) => (entry.channelId === info.channelId ? info : entry));
      });
    const recording = ({ userId }: { channelId: string; userId: string }) => {
      if (userId === data.me.id) return;
      const name = alertContext.current.users.find((user) => user.id === userId)?.displayName ?? 'An admin';
      notify(`${name} is recording this broadcast.`);
    };
    socket.on('broadcast:started', started);
    socket.on('broadcast:ended', ended);
    socket.on('broadcast:state', changed);
    socket.on('broadcast:recording', recording);
    return () => {
      socket.off('broadcast:started', started);
      socket.off('broadcast:ended', ended);
      socket.off('broadcast:state', changed);
      socket.off('broadcast:recording', recording);
    };
  }, [socket, data.me.id]);
  const [pendingWatch, setPendingWatch] = useState<BroadcastInfo | null>(null);
  const startBroadcast = async (server: Server) => {
    const name = await promptText({
      title: `Go live in ${server.name}`,
      label: 'WHAT ARE YOU STREAMING?',
      maxLength: 60,
      confirmLabel: 'Go live',
    });
    if (!name?.trim()) return;
    try {
      const info = await post<BroadcastInfo>(`/servers/${server.id}/broadcasts`, { name: name.trim() });
      setBroadcasts((current) => [...current.filter((entry) => entry.channelId !== info.channelId), info]);
      // Open it once the new live channel has arrived in the server list.
      setPendingWatch(info);
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not start the broadcast');
    }
  };
  // A server that disappeared (deleted, or you were removed) drops you back to your chats. Only one that just left
  // the list: a server you just made or joined is opened a moment before the new list reaches this screen (0.80.1:
  // that dropped you back to your chats under the new server's welcome).
  const serversBefore = useRef(data.servers);
  useEffect(() => {
    const before = serversBefore.current;
    serversBefore.current = data.servers;
    if (!activeServerId || data.servers.some((server) => server.id === activeServerId)) return;
    if (before.some((server) => server.id === activeServerId)) setActiveServer(null);
  }, [activeServerId, data.servers, setActiveServer]);
  const leaveServer = async (server: Server) => {
    const confirmed = await confirmAction({
      title: `Leave ${server.name}?`,
      body: 'You will need a new invite to join again.',
      confirmLabel: 'Leave server',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await remove(`/servers/${server.id}/members/${data.me.id}`);
      if (activeServerId === server.id) setActiveServer(null);
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      notify(`You left ${server.name}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not leave the server');
    }
  };
  // 0.53 (#20): mute a server for a while or until you unmute it. Pings still come through.
  const muteServer = async (server: Server, minutes: number | null | false) => {
    const muted = minutes !== false;
    const until = typeof minutes === 'number' ? Date.now() + minutes * 60_000 : null;
    queryClient.setQueryData<Bootstrap>(
      ['bootstrap'],
      (current) =>
        current && {
          ...current,
          servers: current.servers.map((entry) =>
            entry.id === server.id ? { ...entry, muted, mutedUntil: muted ? until : null } : entry,
          ),
        },
    );
    try {
      await api(`/servers/${server.id}/mute`, { method: 'PUT', body: JSON.stringify({ muted, until }) });
      notify(
        !muted
          ? `${server.name} unmuted`
          : until
            ? `${server.name} muted until ${new Date(until).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}`
            : `${server.name} muted until you unmute it`,
      );
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change the mute');
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    }
  };
  const SERVER_MUTE_CHOICES: [string, number | null][] = [
    ['For 15 minutes', 15],
    ['For 1 hour', 60],
    ['For 8 hours', 8 * 60],
    ['For 24 hours', 24 * 60],
    ['Until I turn it back on', null],
  ];
  const serverMenu = (server: Server, index: number) =>
    menus.serverMenu(
      {
        data, leaveServer, markRead, moveServer, muteServer, notify, orderedServers, SERVER_MUTE_CHOICES,
        setActiveServer, setDeletingServer, setInvitesOpen, setNotificationsOpen, setServerSettingsOpen,
        setTempRoomFor, startBroadcast,
      },
      server, index,
    );
  // Chat mode's top bar shows only the chats you pinned, in the order you pinned them.
  const pinnedChats = navigation.shortcuts.flatMap((target) => {
    if (target.type !== 'conversation') return [];
    const conversation = data.conversations.find((entry) => entry.id === target.id && !entry.hidden);
    return conversation ? [conversation] : [];
  });
  // 0.50: what's waiting on the other side of the chats/servers switch.
  const serverActivity = data.servers.reduce(
    (sum, server) => ({
      unread:
        sum.unread ||
        (!serverMutedNow(server) &&
          server.channels.some((channel) => channel.type === 'text' && channel.unread > 0)),
      mentions: sum.mentions + server.channels.reduce((count, channel) => count + (channel.mentions ?? 0), 0),
    }),
    { unread: false, mentions: 0 },
  );
  const chatActivity = data.conversations
    .filter((conversation) => !conversation.hidden && !conversation.muted)
    .reduce(
      (sum, conversation) => ({
        unread: sum.unread || conversation.unread > 0,
        // A direct message is always for you; groups count their mentions.
        mentions:
          sum.mentions + (conversation.kind === 'dm' ? conversation.unread : (conversation.mentions ?? 0)),
      }),
      { unread: false, mentions: 0 },
    );
  // 0.50: hold and drag to reorder pinned chats and servers in the top bar.
  const [chatDragOrder, setChatDragOrder] = useState<string[] | null>(null);
  const chatDrag = useRef<string[] | null>(null);
  // 0.53 (#11): a dragged tab stays inside its strip.
  const chatStrip = useRef<HTMLDivElement>(null);
  const serverStrip = useRef<HTMLDivElement>(null);
  const chatOrder = chatDragOrder ?? pinnedChats.map((conversation) => conversation.id);
  const orderedPinnedChats = chatOrder.flatMap(
    (id) => pinnedChats.find((conversation) => conversation.id === id) ?? [],
  );
  const commitChatOrder = () => {
    const ids = chatDrag.current;
    chatDrag.current = null;
    setChatDragOrder(null);
    if (!ids) return;
    const others = navigation.shortcuts.filter((target) => target.type !== 'conversation');
    setShortcuts(data.me.id, [...ids.map((id) => ({ type: 'conversation' as const, id })), ...others]);
  };
  // 0.53 (#32): server folders, and the servers' own drag — drop a server on the middle of another to
  // put them in a folder (and name it), on a folder to add it, near an edge to move it there.
  const storedFolders = useServerFolders((state) => state.byUser[data.me.id]);
  const setFolders = useServerFolders((state) => state.setFolders);
  const serverIdSet = useMemo(() => new Set(data.servers.map((server) => server.id)), [data.servers]);
  const folders = useMemo(() => cleanFolders(storedFolders ?? [], serverIdSet), [storedFolders, serverIdSet]);
  const railItems = railEntries(orderedServers, folders);
  const saveFolders = (next: ServerFolder[]) => setFolders(data.me.id, cleanFolders(next, serverIdSet));
  const nameFolder = async (folder: ServerFolder, title = 'Name this folder') => {
    const name = await promptText({
      title,
      label: 'FOLDER NAME',
      initial: folder.name,
      maxLength: 40,
      confirmLabel: 'Save',
    });
    if (name === null) return;
    const current = useServerFolders.getState().byUser[data.me.id] ?? [];
    setFolders(
      data.me.id,
      current.map((entry) => (entry.id === folder.id ? { ...entry, name: name.trim() } : entry)),
    );
  };
  const folderLabel = (folder: ServerFolder, servers: Server[]) =>
    folder.name || listNames(servers.slice(0, 3).map((server) => server.name));
  const dropServer = (draggedId: string, target: DropTarget) => {
    if (target.zone === 'merge') {
      const result = mergeIntoFolder(folders, draggedId, target.id, crypto.randomUUID());
      saveFolders(result.folders);
      const created = result.created
        ? result.folders.find((folder) => folder.id === result.created)
        : undefined;
      if (created) void nameFolder(created);
      return;
    }
    const targetFolder =
      target.kind === 'folder' ? folders.find((folder) => folder.id === target.id) : undefined;
    const anchor = targetFolder
      ? orderedServers
          .filter((server) => targetFolder.serverIds.includes(server.id))
          .map((server) => server.id)
      : [target.id];
    const ids = orderedServers.map((server) => server.id).filter((id) => id !== draggedId);
    const at = target.zone === 'before' ? ids.indexOf(anchor[0]) : ids.indexOf(anchor[anchor.length - 1]) + 1;
    ids.splice(Math.max(0, at), 0, draggedId);
    setServerOrder(data.me.id, ids);
    // Next to a server inside an open folder it joins that folder; anywhere else it leaves its folder.
    const hostFolder =
      target.kind === 'server' ? folders.find((folder) => folder.serverIds.includes(target.id)) : undefined;
    if (hostFolder && !hostFolder.serverIds.includes(draggedId))
      saveFolders(mergeIntoFolder(folders, draggedId, hostFolder.id, '').folders);
    else if (!hostFolder) saveFolders(withoutServer(folders, draggedId));
  };
  const serverDragging = useServerDrag(serverStrip, dropServer);
  const renderServerTab = (server: Server, index: number, folderId: string | null) => (
    <div
      key={server.id}
      className="rail-server-item"
      data-rail-entry={server.id}
      data-rail-kind="server"
      data-in-folder={folderId ?? undefined}
      data-drop={dropZoneOf(server.id)}
      data-rail-dragging={serverDragging.dragging === server.id ? '' : undefined}
      onContextMenu={(event) => openContextMenu(event, serverMenu(server, index))}
      {...serverDragging.bind(server.id)}
    >
      <Button
        className={`rail-icon ${activeServerId === server.id && !notificationsOpen ? 'active' : ''}`}
        data-muted={serverMutedNow(server) || undefined}
        title={serverMutedNow(server) ? `${server.name} (muted)` : server.name}
        onClick={() => {
          setNotificationsOpen(false);
          setNotificationTarget(null);
          setActiveServer(server.id);
        }}
      >
        {/* 0.65 (Day 1): the server's picture, or its initials. */}
        {server.iconUrl ? (
          <span className="rail-server-picture" aria-hidden="true">
            <img src={server.iconUrl} alt="" draggable={false} />
          </span>
        ) : (
          <span className="rail-tag">{initials(server.name)}</span>
        )}
        <span className="rail-name">{server.name}</span>
        {(() => {
          const mentions = server.channels.reduce((sum, c) => sum + (c.mentions ?? 0), 0);
          return mentions > 0 ? (
            <span className="rail-chat-unread rail-mentions">{mentions > 99 ? '99+' : mentions}</span>
          ) : (
            // 0.53 (#20): a muted server shows pings, not its other unread messages.
            !serverMutedNow(server) && server.channels.some((c) => c.unread > 0) && (
              <i className="rail-unread" />
            )
          );
        })()}
      </Button>
      <Button
        type="button"
        className="rail-order-button"
        aria-label={`Options for ${server.name}`}
        aria-haspopup="menu"
        onClick={(event) => openMenuAt(event.currentTarget, serverMenu(server, index))}
      >
        <MoreHorizontal size={12} />
      </Button>
    </div>
  );
  const dropZoneOf = (id: string) =>
    serverDragging.target?.id === id ? serverDragging.target.zone : undefined;
  const folderMenu = (folder: ServerFolder, servers: Server[]) =>
    menus.folderMenu({ folders, markRead, nameFolder, saveFolders }, folder, servers);
  const conversationAction = async (
    conversation: Conversation,
    type: 'mute' | 'hide' | 'unread' | 'leave',
  ) => {
    try {
      if (type === 'mute') return void toggleConversationMute(conversation);
      if (type === 'hide') {
        await patch(`/conversations/${conversation.id}`, { hidden: true });
        if (selection?.id === conversation.id) select(null);
      }
      if (type === 'unread') {
        queryClient.setQueryData<Bootstrap>(
          ['bootstrap'],
          (current) =>
            current &&
            withUnread(
              current,
              { type: 'conversation', id: conversation.id },
              Math.max(1, conversation.unread),
            ),
        );
        await post(`/conversations/${conversation.id}/unread`, {});
      }
      if (type === 'leave') {
        let silent = false;
        const owner = conversation.ownerId === data.me.id;
        const confirmed = await confirmAction({
          title: 'Leave this group?',
          body: (
            <div className="leave-group-body">
              <p>
                You'll stop getting its messages.
                {owner ? ' The person who joined first becomes the owner.' : ''}
              </p>
              <label className="check-row">
                <input type="checkbox" onChange={(event) => (silent = event.target.checked)} /> Leave quietly
                (don't tell the group)
              </label>
            </div>
          ),
          confirmLabel: 'Leave group',
          danger: true,
        });
        if (!confirmed) return;
        await post(`/conversations/${conversation.id}/leave`, { silent });
        if (selection?.id === conversation.id) select(null);
      }
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Conversation action failed');
    }
  };
  const renameGroup = async (conversation: Conversation) => {
    const name = await promptText({
      title: 'Rename group',
      label: 'GROUP NAME',
      initial: conversation.name ?? '',
      maxLength: 60,
      confirmLabel: 'Save',
    });
    if (!name?.trim()) return;
    try {
      await patch(`/conversations/${conversation.id}`, { name: name.trim() });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      notify('Group renamed');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not rename the group');
    }
  };
  const setGroupIcon = async (conversation: Conversation, file: File | null) => {
    try {
      let iconId: string | null = null;
      if (file) {
        const form = new FormData();
        form.append('file', file);
        iconId = (await api<{ id: string }>('/uploads', { method: 'POST', body: form })).id;
      }
      await patch(`/conversations/${conversation.id}`, { iconId });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      notify(file ? 'Group picture updated' : 'Group picture removed');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change the group picture');
    }
  };
  const pickGroupIcon = (conversation: Conversation) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      if (file.size > 25 * 1024 * 1024) {
        notify('Group pictures must be 25 MiB or smaller.');
        return;
      }
      void setGroupIcon(conversation, file);
    };
    input.click();
  };
  // 0.53 (#8, #23): who may do what in a group. Older hosts: only the owner, and nobody adds people.
  const groupFeatures = !!data.features?.includes('group-members');
  const isGroupOwner = (conversation: Conversation) => conversation.ownerId === data.me.id;
  const canEditGroup = (conversation: Conversation) =>
    isGroupOwner(conversation) || (groupFeatures && conversation.membersCanEdit !== false);
  const canAddToGroup = (conversation: Conversation) =>
    groupFeatures && (isGroupOwner(conversation) || conversation.membersCanAdd !== false);
  const [addingTo, setAddingTo] = useState<Conversation | null>(null);
  const [groupSettingsFor, setGroupSettingsFor] = useState<Conversation | null>(null);
  const friendUsers = useMemo(() => {
    const ids = new Set(friendsQuery.data?.friends.map((friend) => friend.userId) ?? []);
    return data.users.filter((user) => ids.has(user.id));
  }, [friendsQuery.data, data.users]);
  /** One menu for a chat, used by right-click and the ⋯ button everywhere a chat is listed. */
  const conversationMenu = (conversation: Conversation) =>
    menus.conversationMenu(
      {
        canAddToGroup, canEditGroup, chatNotifyGroup, conversationAction, data, groupFeatures,
        hasShortcut, isGroupOwner, markRead, personMenu, pickGroupIcon, renameGroup, setAddingTo,
        setGroupIcon, setGroupSettingsFor, togglePinnedShortcut,
      },
      conversation,
    );
  // Back and forward through the places you visited, like a browser.
  const navHistory = useRef<{
    entries: { serverId: string | null; selection: Selection; notifications: boolean }[];
    index: number;
    restoring: boolean;
  }>({ entries: [], index: -1, restoring: false });
  const [, setNavVersion] = useState(0);
  useEffect(() => {
    const history = navHistory.current;
    const entry = { serverId: activeServerId, selection, notifications: notificationsOpen };
    if (history.restoring) {
      history.restoring = false;
      return;
    }
    const current = history.entries[history.index];
    const same = (a: typeof entry, b: typeof entry) =>
      a.serverId === b.serverId &&
      a.notifications === b.notifications &&
      a.selection?.type === b.selection?.type &&
      a.selection?.id === b.selection?.id;
    if (current && same(current, entry)) return;
    // Opening a server first selects nothing and then its first channel; keep only the second step.
    if (current && current.serverId === entry.serverId && !current.selection && !current.notifications)
      history.entries[history.index] = entry;
    else {
      history.entries = [...history.entries.slice(0, history.index + 1), entry].slice(-50);
      history.index = history.entries.length - 1;
    }
    setNavVersion((version) => version + 1);
  }, [activeServerId, selection, notificationsOpen]);
  const goHistory = useCallback(
    (step: -1 | 1) => {
      const history = navHistory.current;
      const target = history.entries[history.index + step];
      if (!target) return;
      history.index += step;
      history.restoring = true;
      setNotificationsOpen(target.notifications);
      setNotificationTarget(null);
      setActiveServer(target.serverId);
      select(target.selection);
      setNavVersion((version) => version + 1);
    },
    [select, setActiveServer],
  );
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        goHistory(event.key === 'ArrowLeft' ? -1 : 1);
      }
    };
    const mouse = (event: MouseEvent) => {
      if (event.button === 3 || event.button === 4) {
        event.preventDefault();
        goHistory(event.button === 3 ? -1 : 1);
      }
    };
    window.addEventListener('keydown', keys);
    window.addEventListener('mouseup', mouse);
    return () => {
      window.removeEventListener('keydown', keys);
      window.removeEventListener('mouseup', mouse);
    };
  }, [goHistory]);
  // The title bar simply names the app (the mode button and tabs already show where you are).
  const workspaceBranding = useBranding();
  const locationLabel = workspaceBranding.name || 'Orbit';
  const openNotification = (item: NotificationItem) => {
    if (item.message.scopeType === 'channel' && !item.serverId) {
      notify('This channel is no longer available.');
      requestLiveRefresh(['notifications']);
      return;
    }
    setActiveServer(item.serverId);
    select({ type: item.message.scopeType, id: item.message.scopeId });
    setMessageFocusOrigin('notifications');
    setNotificationTarget(item.message);
    setNotificationsOpen(false);
  };
  const openSearchMessage = (message: Message) => {
    const server =
      message.scopeType === 'channel'
        ? data.servers.find((entry) => entry.channels.some((channel) => channel.id === message.scopeId))
        : null;
    const conversation =
      message.scopeType === 'conversation'
        ? data.conversations.find((entry) => entry.id === message.scopeId && !entry.hidden)
        : null;
    if (
      (message.scopeType === 'channel' && !server) ||
      (message.scopeType === 'conversation' && !conversation)
    ) {
      notify('This conversation is no longer available.');
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      requestLiveRefresh(['search']);
      return false;
    }
    setActiveServer(server?.id ?? null);
    select({ type: message.scopeType, id: message.scopeId });
    setMessageFocusOrigin('search');
    setNotificationTarget(message);
    setNotificationsOpen(false);
    return true;
  };
  // 0.62 (#16): clicking a message link opens that message.
  useOpenMessageLinks(openSearchMessage);
  // 0.59 (#22): a reminder going off opens the chat it was set in.
  const openScopeRef = useRef<(type: 'channel' | 'conversation', id: string) => void>(() => undefined);
  openScopeRef.current = (type, id) => {
    const server =
      type === 'channel' ? data.servers.find((entry) => entry.channels.some((channel) => channel.id === id)) : null;
    if (type === 'channel' && !server) return notify('That channel is no longer available.');
    setActiveServer(server?.id ?? null);
    setNotificationsOpen(false);
    select({ type, id });
  };
  useReminderAlerts(
    data.me.id,
    useCallback((reminder) => openScopeRef.current(reminder.scopeType, reminder.scopeId), []),
  );
  // 0.81 (release): an event you're interested in starts or is cancelled.
  useServerEventAlerts(data.me.id);
  // 0.72: a tap on a notification opens its chat — sw.js tells the open Orbit, or opens Orbit with ?open=type:id.
  // 0.81.1 (security): which of them may answer a call is decided in workspace/openRequests.ts.
  useEffect(
    () =>
      listenForOpenRequests((scope, answer) => {
        const match =
          typeof scope === 'string' ? /^(channel|conversation):([A-Za-z0-9_-]{1,64})$/.exec(scope) : null;
        if (!match) return;
        openScopeRef.current(match[1] as 'channel' | 'conversation', match[2]);
        if (answer && match[1] === 'conversation')
          setAnswerWanted({ conversationId: match[2], until: Date.now() + ANSWER_WINDOW_MS, ring: answer === 'ring' });
      }),
    [],
  );
  const openMissedCall = async (item: MissedCallItem) => {
    const conversation = data.conversations.find((entry) => entry.id === item.conversationId);
    if (!conversation) {
      notify('This conversation is no longer available.');
      requestLiveRefresh(['call-history']);
      return;
    }
    try {
      if (conversation.hidden) {
        await patch(`/conversations/${conversation.id}`, { hidden: false });
        await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      }
      setActiveServer(null);
      selectScope({ type: 'conversation', id: conversation.id });
    } catch {
      notify('Could not open this conversation. Try again.');
    }
  };
  const conversationLabel = (conversation: Conversation) =>
    (isSelfConversation(conversation) ? 'Notes to self' : '') ||
    conversation.name ||
    conversation.members
      .filter((member) => member.id !== data.me.id)
      .map((member) => member.displayName)
      .join(', ') ||
    'Direct conversation';
  const callChannel =
    callRoomType === 'channel'
      ? data.servers.flatMap((server) => server.channels).find((channel) => channel.id === callRoomId)
      : undefined;
  const callConversation =
    callRoomType === 'conversation'
      ? data.conversations.find((conversation) => conversation.id === callRoomId)
      : undefined;
  const callTitle =
    callRoomType === 'channel'
      ? `#${callChannel?.name ?? 'voice'}`
      : callConversation
        ? conversationLabel(callConversation)
        : 'Call';
  callTitleRef.current = callTitle;
  // 0.74.0: the Android app shows the call in the notification bar and keeps it going with the screen locked.
  useAppCall(!!call.room, callTitle, call.muted, call.toggleMute, leaveCall);
  // "Open" on the voice panel: show the call's channel or conversation.
  const openCallScope = async () => {
    const room = callRef.current.room;
    if (!room) return;
    if (room.type === 'channel') {
      const server = data.servers.find((entry) => entry.channels.some((channel) => channel.id === room.id));
      if (server && server.id !== activeServerId) setActiveServer(server.id);
      selectScope({ type: 'channel', id: room.id });
      return;
    }
    try {
      if (callConversation?.hidden) {
        await patch(`/conversations/${room.id}`, { hidden: false });
        await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      }
      setActiveServer(null);
      selectScope({ type: 'conversation', id: room.id });
    } catch {
      notify('Could not open this conversation. Try again.');
    }
  };
  const voiceMembersOf = (type: CallScope['type'], id: string) => voiceState[voiceKey(type, id)] ?? [];
  // 0.57 (#3): only people still in your call count (their "stopped" may never arrive if they drop out).
  const whisperingToYou =
    callRoomType && callRoomId
      ? Object.entries(whispers)
          .filter(
            ([from, room]) =>
              room === callRoomKey &&
              voiceMembersOf(callRoomType, callRoomId).some((member) => member.userId === from),
          )
          .map(([from]) => usersById.get(from))
          .filter((user): user is User => !!user)
      : [];
  // 0.53 (#39): a ring ends when they answer, decline or it runs out (the host says so), when they
  // turn up in the call, or when you leave it.
  useEffect(() => {
    if (!socket) return;
    const ended = ({ userId, invitationId }: { userId: string; invitationId: string }) =>
      setRinging((current) => {
        if (current[userId]?.invitationId !== invitationId) return current;
        const next = { ...current };
        delete next[userId];
        return next;
      });
    socket.on('call:ring-ended', ended);
    return () => {
      socket.off('call:ring-ended', ended);
    };
  }, [socket]);
  const callMemberIds = call.room
    ? voiceMembersOf(call.room.type, call.room.id)
        .map((member) => member.userId)
        .join(',')
    : '';
  useEffect(() => {
    const ids = Object.keys(ringing);
    if (!ids.length) return;
    const inCall = new Set(callMemberIds ? callMemberIds.split(',') : []);
    const now = Date.now();
    const gone = ids.filter((id) => !call.room || inCall.has(id) || ringing[id].until <= now);
    if (gone.length) {
      setRinging((current) => {
        const next = { ...current };
        for (const id of gone) delete next[id];
        return next;
      });
      return;
    }
    const soonest = Math.min(...ids.map((id) => ringing[id].until));
    const timer = window.setTimeout(() => setRinging((current) => ({ ...current })), soonest - now + 50);
    return () => window.clearTimeout(timer);
  }, [ringing, callMemberIds, call.room]);
  const ringingUsers = Object.keys(ringing)
    .map((id) => usersById.get(id))
    .filter((user): user is User => !!user);
  // 0.71.1: you hear it ring while the people you're calling are being rung and nobody has joined yet (feedback: "add
  // a ringtone for when im calling someone"). It stops when they answer, decline, it runs out, or you leave.
  const ringingBack =
    !!call.room &&
    ringingUsers.length > 0 &&
    !call.deafened &&
    !callMemberIds.split(',').some((id) => id && id !== data.me.id);
  useEffect(() => {
    if (!ringingBack) return;
    const preferences = mediaPreferencesRef.current;
    if (!preferences.callSounds) return; // Voice settings → Call sounds off: no ringback either
    return startRingback({ speakerId: preferences.speakerId, volume: preferences.outputVolume });
  }, [ringingBack]);
  const callConversationMembers =
    call.room?.type === 'conversation'
      ? (data.conversations.find((conversation) => conversation.id === call.room?.id)?.members ?? [])
      : [];
  /** Members of the call's chat who aren't in it and aren't being rung yet. */
  const ringCandidates = callConversationMembers.filter(
    (member) =>
      member.id !== data.me.id &&
      !ringing[member.id] &&
      !(callMemberIds ? callMemberIds.split(',') : []).includes(member.id),
  );
  const liveBroadcast = callRoomType === 'channel' ? broadcastOf(callRoomId) : undefined;
  const listenerOnly = !!liveBroadcast && !canSpeakInBroadcast(liveBroadcast);
  // 0.53 (#27): away from the PC → idle for others, nothing marked read, the "are you sleeping?" screen.
  const away = useAwayDetector({
    socket,
    connected,
    reportToHost: !!data.features?.includes('away'),
    inCall: !!call.room,
  });
  // Watching a broadcast: your microphone stays off unless the host or an admin lets you speak.
  useEffect(() => {
    if (!listenerOnly || call.muted) return;
    callRef.current.toggleMute();
    notify("You're watching this broadcast. Only speakers can talk — ask the host to let you speak.");
  }, [listenerOnly, call.muted]);
  const watchBroadcast = (info: BroadcastInfo) => {
    setNotificationsOpen(false);
    setNotificationTarget(null);
    setActiveServer(info.serverId);
    selectScope({ type: 'channel', id: info.channelId });
    if (!inCallScope('channel', info.channelId)) void startCall('channel', info.channelId);
  };
  useEffect(() => {
    if (!pendingWatch) return;
    const arrived = data.servers.some((server) =>
      server.channels.some((channel) => channel.id === pendingWatch.channelId),
    );
    if (!arrived) return;
    setPendingWatch(null);
    watchBroadcast(pendingWatch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingWatch, data.servers]);
  const endBroadcast = async (info: BroadcastInfo) => {
    const confirmed = await confirmAction({
      title: `End ${info.name}?`,
      body: 'Everyone watching leaves and the live channel is removed.',
      confirmLabel: 'End broadcast',
      danger: true,
    });
    if (!confirmed) return;
    try {
      await remove(`/broadcasts/${info.channelId}`);
      setBroadcasts((current) => current.filter((entry) => entry.channelId !== info.channelId));
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not end the broadcast');
    }
  };
  const setBroadcastSpeaker = async (info: BroadcastInfo, userId: string, speak: boolean) => {
    try {
      const next = await post<BroadcastInfo>(`/broadcasts/${info.channelId}/speakers/${userId}`, { speak });
      setBroadcasts((current) => current.map((entry) => (entry.channelId === next.channelId ? next : entry)));
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not change who can speak');
    }
  };
  const inCallScope = (type: CallScope['type'], id: string) => callRoomType === type && callRoomId === id;
  const selectedVoiceMembers =
    selectedChannel?.type === 'voice' ? voiceMembersOf('channel', selectedChannel.id) : [];
  // A call in the open conversation that you are not in (and are not being rung for).
  const conversationCallMembers =
    selectedConversation &&
    !notificationsOpen &&
    !inCallScope('conversation', selectedConversation.id) &&
    !incomingCalls.some((invite) => invite.conversationId === selectedConversation.id)
      ? voiceMembersOf('conversation', selectedConversation.id)
      : [];
  // 0.62 (#19): the call in its own window (not for broadcasts) instead of here.
  const callInWindow = callPopped && !!call.room && !liveBroadcast;
  const callOn = !!call.room;
  useEffect(() => {
    if (!callOn) setCallPopped(false);
  }, [callOn]);
  const showCallDock =
    !callInWindow &&
    !notificationsOpen &&
    selection?.type === 'conversation' &&
    inCallScope('conversation', selection.id);
  const showCallStage =
    !callInWindow &&
    !notificationsOpen &&
    selectedChannel?.type === 'voice' &&
    inCallScope('channel', selectedChannel.id);

  return (
    <LiveRefreshContext.Provider value={requestLiveRefresh}>
      <BadgeContext.Provider value={badgeContext}>
      <FeaturesContext.Provider value={hostFeatures}>
      <BlockedContext.Provider value={blockedIds}>
        <UserMenuContext.Provider value={userMenu}>
          <MotionConfig
            reducedMotion={reduceMotion ? 'always' : 'never'}
            transition={reduceMotion ? { duration: 0 } : undefined}
          >
            <div
              ref={appShellRef}
              className={`app-shell theme-${serverTheme?.base ?? ownTheme?.base ?? data.settings.theme} ${reduceMotion ? 'reduce-motion' : ''} ${access.contrast ? 'high-contrast' : ''}`}
              data-text-size={access.textSize}
              data-interface-size={access.interfaceSize}
              data-phone={phoneViewport ? (phoneMain ? 'main' : 'list') : undefined}
              data-details-leaving={detailsLeaving || undefined}
              data-custom-image={(serverTheme ? serverTheme.imageUrl : ownTheme?.image) ? 'true' : undefined}
              data-channel-font={channelFont && channelFont !== 'default' ? channelFont : undefined}
              data-chat-look={
                chatLookShown && openChatLook.wallpaper ? 'wallpaper' : chatLookShown && openChatLook.accent ? 'colour' : undefined
              }
              style={{
                ...(serverTheme
                  ? themeVariables(serverTheme, serverTheme.imageUrl, sectionAccent)
                  : ownTheme
                    ? themeStyle(data.me.id, ownTheme)
                    : accentVariables(data.settings.theme, data.settings.accentColor)),
                ...windowLook,
              }}
            >
              <TitleBar
                location={locationLabel}
                canGoBack={navHistory.current.index > 0}
                canGoForward={navHistory.current.index < navHistory.current.entries.length - 1}
                onBack={() => goHistory(-1)}
                onForward={() => goHistory(1)}
              />
              <a
                href="#conversation-main"
                className="skip-link"
                onClick={(event) => {
                  event.preventDefault();
                  document.getElementById('conversation-main')?.focus();
                }}
              >
                Skip to conversation
              </a>
              <ServerRail
                accounts={accounts} activeServerId={activeServerId} autoSelect={autoSelect} bellButton={bellButton}
                call={call} chatActivity={chatActivity} chatDrag={chatDrag} chatMode={chatMode} chatOrder={chatOrder}
                chatStrip={chatStrip} commitChatOrder={commitChatOrder} connected={connected}
                conversationLabel={conversationLabel} conversationMenu={conversationMenu} data={data}
                dropZoneOf={dropZoneOf} focusPrefs={focusPrefs} folderLabel={folderLabel} folderMenu={folderMenu}
                folders={folders} hostFeatures={hostFeatures} lastChatId={lastChatId} lastServerId={lastServerId}
                laterCount={laterCount} mediaPreferences={mediaPreferences} notificationCount={notificationCount}
                notificationCountDescriptionId={notificationCountDescriptionId} notificationsOpen={notificationsOpen}
                notify={notify} openSearch={openSearch} orderedPinnedChats={orderedPinnedChats}
                orderedServers={orderedServers} ownPresenceLabel={ownPresenceLabel} pinDroppedChat={pinDroppedChat}
                pinnedChats={pinnedChats} presence={presence} pushToTalkHeld={pushToTalkHeld} queryClient={queryClient}
                railItems={railItems} renderServerTab={renderServerTab} savedOpen={savedOpen} saveFolders={saveFolders}
                scrollSideways={scrollSideways} searchReturnFocus={searchReturnFocus} select={select}
                selection={selection} serverActivity={serverActivity} serverDragging={serverDragging}
                serverStrip={serverStrip} setActiveServer={setActiveServer} setChatDragOrder={setChatDragOrder}
                setNewDmOpen={setNewDmOpen} setNotificationsOpen={setNotificationsOpen}
                setNotificationTarget={setNotificationTarget} setSavedOpen={setSavedOpen} setServerOpen={setServerOpen}
                setSettingsOpen={setSettingsOpen} setStatusOpen={setStatusOpen}
                togglePinnedShortcut={togglePinnedShortcut} userMenu={userMenu} visibleShortcuts={visibleShortcuts}
                voiceMenus={voiceMenus}
              />
              {(sidebar || phoneViewport) && (
                <SecondarySidebar
                  blockedIds={blockedIds} broadcasts={broadcasts} call={call} callRoomId={callRoomId}
                  callRoomType={callRoomType} callTitle={callTitle} clampSidebarWidth={clampSidebarWidth}
                  conversationMenu={conversationMenu} currentServer={currentServer} data={data}
                  friendsOpen={friendsOpen} friendsQuery={friendsQuery} hasShortcut={hasShortcut}
                  invitesOpen={invitesOpen} leaveCall={leaveCall} notify={notify} openCallScope={openCallScope}
                  openFriends={openFriends} openNotes={openNotes} openSearch={openSearch} presence={presence}
                  queryClient={queryClient} renderedSidebarWidth={renderedSidebarWidth}
                  searchReturnFocus={searchReturnFocus} select={select} selection={selection} selectScope={selectScope}
                  selfConversationId={selfConversationId} serverTheme={serverTheme} setInvitesOpen={setInvitesOpen}
                  setNewDmOpen={setNewDmOpen} setPinOpen={setPinOpen} setServerSettingsOpen={setServerSettingsOpen}
                  setSidebarWidth={setSidebarWidth} setUnlockedHidden={setUnlockedHidden} sidebarDrag={sidebarDrag}
                  sidebarRef={sidebarRef} sidebarWidth={sidebarWidth} speakingUserIds={speakingUserIds}
                  startCall={startCall} togglePinnedShortcut={togglePinnedShortcut} unlockedHidden={unlockedHidden}
                  usersById={usersById} voiceState={voiceState}
                />
              )}
              <main
                ref={phoneMainRef}
                className="workspace-main"
                id="conversation-main"
                tabIndex={-1}
                aria-label="Conversation"
              >
                <ConversationHeader
                  broadcastOf={broadcastOf} compactDetailsOpen={compactDetailsOpen} compactViewport={compactViewport}
                  data={data} decoySelected={decoySelected} detailsLeaving={detailsLeaving}
                  detailsToggleRef={detailsToggleRef} friendsOpen={friendsOpen} headerPanel={headerPanel}
                  hostEncrypts={hostEncrypts} isSelfConversation={isSelfConversation} moreItems={moreItems}
                  moreRef={moreRef} notificationsOpen={notificationsOpen} openSearch={openSearch} phoneBack={phoneBack}
                  phoneViewport={phoneViewport} reduceMotion={reduceMotion} rightPanel={rightPanel}
                  searchReturnFocus={searchReturnFocus} selectedChannel={selectedChannel}
                  selectedConversation={selectedConversation} selection={selection}
                  setCompactDetailsOpen={setCompactDetailsOpen} setDetailsLeaving={setDetailsLeaving}
                  startCall={startCall} title={title} toggleRight={toggleRight} toggleSidebar={toggleSidebar}
                />
                <ConnectionBar connected={connected} userId={data.me.id} />
                {broadcasts
                  .filter(
                    (info) =>
                      !dismissedBroadcasts.has(info.channelId) &&
                      !inCallScope('channel', info.channelId) &&
                      info.hostId !== data.me.id,
                  )
                  .map((info) => {
                    const host = data.users.find((user) => user.id === info.hostId);
                    const server = data.servers.find((entry) => entry.id === info.serverId);
                    return (
                      <section className="broadcast-banner" role="status" key={info.channelId}>
                        <span className="broadcast-live" aria-hidden="true">
                          <i /> LIVE
                        </span>
                        <div className="broadcast-banner-copy">
                          <strong>{info.name}</strong>
                          <span>
                            {host?.displayName ?? 'Someone'} is broadcasting in {server?.name ?? 'a server'}
                          </span>
                        </div>
                        <Button className="primary-button" onClick={() => watchBroadcast(info)}>
                          <Radio size={15} /> Watch
                        </Button>
                        <IconButton
                          title="Hide"
                          onClick={() =>
                            setDismissedBroadcasts((current) => new Set([...current, info.channelId]))
                          }
                        >
                          <X size={16} />
                        </IconButton>
                      </section>
                    );
                  })}
                {selectedConversation && conversationCallMembers.length > 0 && (
                  <ConversationCallBanner
                    conversationId={selectedConversation.id}
                    members={conversationCallMembers}
                    users={usersById}
                    onJoin={() => void startCall('conversation', selectedConversation.id)}
                  />
                )}
                {notificationsOpen && (
                  <NotificationsView
                    userId={data.me.id}
                    connected={connected}
                    forYou={inboxForYou}
                    onOpen={openNotification}
                    onOpenCall={openMissedCall}
                  />
                )}
                {!notificationsOpen &&
                  selection &&
                  (selectedChannel?.type === 'voice' ? (
                    showCallStage && call.room ? (
                      <CallView
                        key={`${data.me.id}:${call.room.type}:${call.room.id}`}
                        call={call}
                        me={data.me}
                        users={callUsers}
                        layout="stage"
                        title={liveBroadcast ? `📡 ${liveBroadcast.name}` : callTitle}
                        voiceMembers={voicePresence ? selectedVoiceMembers : undefined}
                        whisperSupported={!!data.features?.includes('whisper')}
                        whisperingToYou={whisperingToYou}
                        onLeave={leaveCall}
                        extras={callExtras}
                        popout={liveBroadcast ? undefined : { popped: false, toggle: () => setCallPopped(true) }}
                        broadcast={
                          liveBroadcast
                            ? {
                                staff: broadcastStaff(liveBroadcast),
                                canSpeak: canSpeakInBroadcast(liveBroadcast),
                                speakerIds: liveBroadcast.speakerIds,
                                hostId: liveBroadcast.hostId,
                                onEnd: () => void endBroadcast(liveBroadcast),
                                onSetSpeaker: (userId, speak) =>
                                  void setBroadcastSpeaker(liveBroadcast, userId, speak),
                                hands: liveBroadcast.hands ?? [],
                                onHand: hostFeatures.includes('raise-hand')
                                  ? (raised, userId) =>
                                      void post(`/broadcasts/${liveBroadcast.channelId}/hand`, {
                                        raised,
                                        ...(userId ? { userId } : {}),
                                      }).catch((error) =>
                                        notify(error instanceof Error ? error.message : 'Could not do that'),
                                      )
                                  : undefined,
                              }
                            : undefined
                        }
                      />
                    ) : (
                      <div className="voice-lobby">
                        {broadcastOf(selectedChannel.id) ? <Radio size={46} /> : <Volume2 size={46} />}
                        <h2>{broadcastOf(selectedChannel.id)?.name ?? selectedChannel.name}</h2>
                        {broadcastOf(selectedChannel.id) && (
                          <span className="broadcast-live" aria-label="Live now">
                            <i /> LIVE
                          </span>
                        )}
                        {selectedVoiceMembers.length ? (
                          <>
                            <p>
                              {selectedVoiceMembers.length === 1
                                ? '1 person is talking here.'
                                : `${selectedVoiceMembers.length} people are talking here.`}
                            </p>
                            <ul
                              className="voice-lobby-members"
                              aria-label={`People in ${selectedChannel.name}`}
                            >
                              {selectedVoiceMembers.map((member) => {
                                const user = usersById.get(member.userId) ?? unknownVoiceUser(member.userId);
                                return (
                                  <li
                                    key={member.userId}
                                    aria-label={describeVoiceMember(user.displayName, member, false)}
                                  >
                                    <Avatar user={user} size="large" />
                                    <span>{user.displayName}</span>
                                    <VoiceMemberBadges member={member} />
                                  </li>
                                );
                              })}
                            </ul>
                          </>
                        ) : (
                          <p>
                            {voicePresence
                              ? 'No one is here yet. Join to start talking.'
                              : 'Join this voice channel to speak with other members.'}
                          </p>
                        )}
                        <Button
                          className="primary-button"
                          disabled={!selectedChannel.canJoin}
                          onClick={() => void startCall('channel', selectedChannel.id)}
                        >
                          {broadcastOf(selectedChannel.id) ? 'Watch the broadcast' : 'Join voice'}
                        </Button>
                      </div>
                    )
                  ) : (
                    <>
                      {showCallDock && call.room && (
                        <CallView
                          key={`${data.me.id}:${call.room.type}:${call.room.id}`}
                          call={call}
                          me={data.me}
                          users={callUsers}
                          layout="docked"
                          title={callTitle}
                          voiceMembers={
                            voicePresence ? voiceMembersOf(call.room.type, call.room.id) : undefined
                          }
                          whisperSupported={!!data.features?.includes('whisper')}
                          whisperingToYou={whisperingToYou}
                          onLeave={leaveCall}
                          extras={callExtras}
                          popout={{ popped: false, toggle: () => setCallPopped(true) }}
                          ringing={ringingUsers}
                          ringCandidates={data.features?.includes('ring-member') ? ringCandidates : undefined}
                          onRing={(userIds) => void ringIntoCall(userIds)}
                        />
                      )}
                      {decoySelected && selectedConversation ? (
                        <DecoyChat key={selectedConversation.id} conversation={selectedConversation} me={data.me} />
                      ) : (
                      <MessageArea
                        key={`${selection.type}:${selection.id}`}
                        selection={selection}
                        data={data}
                        me={data.me}
                        notificationTarget={notificationTarget}
                        focusOrigin={messageFocusOrigin}
                        editedChannelMention={editedChannelMention}
                        onClearNotificationTarget={() => setNotificationTarget(null)}
                        users={scopeUsers}
                        queueVersion={queueVersion}
                        canSend={selection.type !== 'channel' || !!selectedChannel?.canSend}
                        onQueueChange={() => setQueueVersion((v) => v + 1)}
                        notify={notify}
                        inCall={
                          selection.type === 'conversation' && inCallScope('conversation', selection.id)
                        }
                        onJoinCall={
                          selection.type === 'conversation'
                            ? () => void startCall('conversation', selection.id)
                            : undefined
                        }
                        onOpenMessage={(message) => void openSearchMessage(message)}
                      />
                      )}
                    </>
                  ))}
                {!notificationsOpen && !selection && friendsOpen && (
                  <FriendsView
                    me={data.me}
                    users={data.users}
                    presence={presence}
                    friends={friendsQuery.data}
                    available={friendsAvailable}
                    error={friendsQuery.isError && friendsAvailable}
                    onMessage={(user) => void openDirectMessage(user)}
                    userMenu={userMenu}
                    notify={notify}
                  />
                )}
                {!notificationsOpen && !selection && !friendsOpen && (
                  // 0.73 (Day 2 item 11): first steps until they're done or hidden.
                  <GetStarted
                    userId={data.me.id}
                    onTour={() => window.dispatchEvent(new CustomEvent(OPEN_TOUR_EVENT))}
                    steps={[
                      ...(friendsAvailable
                        ? [
                            {
                              title: 'Add a friend',
                              text: 'Type their username. Once they accept, you see when they’re online.',
                              icon: <UserPlus size={16} />,
                              action: 'Add friend',
                              done:
                                !!friendsQuery.data &&
                                (friendsQuery.data.friends.length > 0 || friendsQuery.data.outgoing.length > 0),
                              run: openFriends,
                            },
                          ]
                        : []),
                      {
                        title: 'Make or join a server',
                        text: 'Your own place with channels — or join one with an invite link or code.',
                        icon: <LayoutGrid size={16} />,
                        action: 'Make or join',
                        done: data.servers.length > 0,
                        run: () => setServerOpen(true),
                      },
                      {
                        title: 'Say hello',
                        text: 'Start a chat with someone, or a group.',
                        icon: <MessageCircle size={16} />,
                        action: 'New message',
                        done: data.conversations.some(
                          (conversation) => conversation.members.length > 1 && !!conversation.lastMessageAt,
                        ),
                        run: () => setNewDmOpen(true),
                      },
                    ]}
                    fallback={
                      <div className="empty-state">
                        <div className="empty-orb">
                          <MessageCircle size={42} />
                        </div>
                        <h2>{t('Find your people')}</h2>
                        <p>{t('Start a direct message or create a server to begin.')}</p>
                        <Button className="primary-button" onClick={() => setNewDmOpen(true)}>
                          {t('New message')}
                        </Button>
                      </div>
                    }
                  />
                )}
                {/* Last in the panel: it floats, and must not change which view the motion layer sees. */}
                <AnimatePresence>
                  {headerPanel && selection && !notificationsOpen && (
                    <HeaderPanel
                      key={`${headerPanel}:${selection.type}:${selection.id}`}
                      kind={headerPanel}
                      selection={selection}
                      data={data}
                      onClose={() => setHeaderPanel(null)}
                      onJump={(message) => void openSearchMessage(message)}
                    />
                  )}
                </AnimatePresence>
              </main>
              {!compactViewport && rightPanel && selection && !notificationsOpen && !decoySelected && (
                <DetailsSidebar
                  selection={selection}
                  data={data}
                  peers={peers}
                  presence={presence}
                  notify={notify}
                />
              )}
              <Dialog.Root
                open={compactViewport && compactDetailsOpen && !!selection && !notificationsOpen}
                onOpenChange={setCompactDetailsOpen}
              >
                <Dialog.Portal container={appShellRef.current ?? undefined}>
                  <Dialog.Overlay className="details-drawer-overlay" />
                  <Dialog.Content
                    aria-modal="true"
                    className="details-drawer"
                    {...dialogKeepsMenu}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      detailsToggleRef.current?.focus();
                    }}
                  >
                    <div className="details-drawer-header">
                      <Dialog.Title>Conversation details</Dialog.Title>
                      <Dialog.Close className="icon-button" aria-label="Close details">
                        <X size={19} />
                      </Dialog.Close>
                    </div>
                    <Dialog.Description className="visually-hidden">
                      Members, pinned messages, shared files, and recent activity.
                    </Dialog.Description>
                    {selection && (
                      <DetailsSidebar
                        selection={selection}
                        data={data}
                        peers={peers}
                        presence={presence}
                        notify={notify}
                      />
                    )}
                  </Dialog.Content>
                </Dialog.Portal>
              </Dialog.Root>
              <NewDmDialog
                friendIds={friendIds}
                open={newDmOpen}
                onOpenChange={setNewDmOpen}
                data={data}
                onCreated={(id) => {
                  void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }).then(() => {
                    setActiveServer(null);
                    selectScope({ type: 'conversation', id });
                  });
                }}
                notify={notify}
              />
              <ServerDialog
                open={serverOpen}
                onOpenChange={setServerOpen}
                onCreated={(id) => {
                  void queryClient
                    .invalidateQueries({ queryKey: ['bootstrap'] })
                    .then(() => setActiveServer(id));
                }}
                notify={notify}
              />
              {boardOpen && selection && (
                <Whiteboard
                  key={`${selection.type}:${selection.id}`}
                  socket={socket}
                  scope={{ type: selection.type, id: selection.id }}
                  title={title}
                  me={data.me}
                  users={data.users}
                  open={boardOpen}
                  onOpenChange={setBoardOpen}
                  notify={notify}
                />
              )}
              {currentServer && currentServer.role !== 'member' && (
                <ServerSettingsDialog
                  key={currentServer.id}
                  server={currentServer}
                  userId={data.me.id}
                  open={serverSettingsOpen}
                  onOpenChange={setServerSettingsOpen}
                  onChanged={() => queryClient.invalidateQueries({ queryKey: ['bootstrap'] })}
                  notify={notify}
                />
              )}
              <SettingsDialog
                data={data}
                onChanged={() => queryClient.invalidateQueries({ queryKey: ['bootstrap'] })}
                notify={notify}
                onSwitchAccount={onSwitchAccount}
                onDevicesChanged={() => {
                  if (callRef.current.room) void callRef.current.switchDevices();
                }}
              />
              <SearchDialog
                selection={selection}
                data={data}
                onSelect={selectScope}
                onOpenMessage={openSearchMessage}
                onOpenPerson={(user) => void openDirectMessage(user)}
                returnFocus={searchReturnFocus}
              />
              {/* 0.81 (Day 1, gap day): Ctrl+/ lists every keyboard shortcut. */}
              <ShortcutHelp userId={data.me.id} />
              {call.room && (
                <CallRuntime
                  key={`${data.me.id}:${call.room.type}:${call.room.id}`}
                  call={call}
                  socket={socket}
                  me={data.me}
                  users={data.users}
                  recordingConsent={!!data.calling.recordingConsent}
                />
              )}
              {call.room && !listenerOnly && <MutedTalkPrompt call={call} meId={data.me.id} />}
              {/* 0.80.1: after the birthday question (it can't be closed), not under it. */}
              {appWelcome && !(data.settings.needsBirthDate && hostFeatures.includes('birthdays')) && (
                <AppWelcome
                  me={data.me}
                  onClose={() => setAppWelcome(false)}
                  onMessage={() => setNewDmOpen(true)}
                  onServer={() => setServerOpen(true)}
                  onSettings={openSettingsAt}
                />
              )}
              {!appWelcome &&
                !recoveryShowing &&
                serverWelcome &&
                (() => {
                  const server = data.servers.find((item) => item.id === serverWelcome);
                  return server ? (
                    <ServerWelcome server={server} userId={data.me.id} onClose={() => setServerWelcome(null)} />
                  ) : null;
                })()}
              {tempRoomFor && (
                <TempRoomDialog
                  request={tempRoomFor}
                  me={data.me}
                  notify={notify}
                  onClose={() => setTempRoomFor(null)}
                  onCreated={(roomId) => {
                    const serverId = tempRoomFor.server.id;
                    setTempRoomFor(null);
                    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }).then(() => {
                      setActiveServer(serverId);
                      void startCall('channel', roomId);
                    });
                  }}
                />
              )}
              {lookFor && (
                <ChatLookDialog
                  userId={data.me.id}
                  scope={lookFor.scope}
                  name={lookFor.name}
                  onClose={() => setLookFor(null)}
                />
              )}
              {callInWindow && call.room && (
                <PopoutWindow
                  name="orbit-call"
                  title={`${callTitle} · Orbit`}
                  features="width=960,height=620"
                  className="popout-call"
                  onClose={() => setCallPopped(false)}
                >
                  <CallView
                    key={`${data.me.id}:${call.room.type}:${call.room.id}`}
                    call={call}
                    me={data.me}
                    users={callUsers}
                    layout="stage"
                    title={callTitle}
                    voiceMembers={voicePresence ? voiceMembersOf(call.room.type, call.room.id) : undefined}
                    whisperSupported={!!data.features?.includes('whisper')}
                    whisperingToYou={whisperingToYou}
                    onLeave={leaveCall}
                    extras={callExtras}
                    popout={{ popped: true, toggle: () => setCallPopped(false) }}
                  />
                </PopoutWindow>
              )}
              {/* 0.62.1 (report 7): a small window with the call while you look at another chat or server. */}
              {call.room && !callInWindow && !showCallDock && !showCallStage && !liveBroadcast && (
                <MiniCall
                  call={call}
                  me={data.me}
                  users={callUsers}
                  title={callTitle}
                  onOpen={() => void openCallScope()}
                  onLeave={leaveCall}
                />
              )}
              {/* 0.62 (#10): who's talking, in a corner over games (desktop app, when switched on). */}
              {call.room && talkOverlay && (
                <PopoutWindow
                  name="orbit-overlay"
                  title="Orbit overlay"
                  features="width=300,height=480"
                  className="popout-overlay"
                  onClose={() => undefined}
                >
                  {overlayShown && (
                    <TalkOverlay
                      call={call}
                      users={callUsers}
                      me={data.me}
                      opacity={mediaPreferences.talkOverlayOpacity}
                      x={talkOverlayX}
                      y={talkOverlayY}
                      lines={overlayLines}
                    />
                  )}
                </PopoutWindow>
              )}
              {/* 0.50: incoming calls and pings drop down from the bell; 0.53: centred under it. */}
              <BellDrops
                acceptIncomingCall={acceptIncomingCall} acceptingCallId={acceptingCallId} bellNotes={bellNotes}
                bellSpot={bellSpot} call={call} conversationLabel={conversationLabel} data={data}
                declineIncomingCall={declineIncomingCall} dismissPing={dismissPing} forgetLastCall={forgetLastCall}
                hiddenCalls={hiddenCalls} incomingCalls={incomingCalls} pings={pings} rejoinOffer={rejoinOffer}
                select={select} setActiveServer={setActiveServer} setHiddenCalls={setHiddenCalls}
                setNotificationsOpen={setNotificationsOpen} setRejoinOffer={setRejoinOffer} usersById={usersById}
                voiceMembersOf={voiceMembersOf}
              />
              <StatusDialog me={data.me} open={statusOpen} onOpenChange={setStatusOpen} />
              {/* 0.59 (#9): accounts from before birth dates were asked answer once. */}
              {data.settings.needsBirthDate && hostFeatures.includes('birthdays') && (
                <BirthdayPrompt onLocked={() => window.location.reload()} onSignOut={onSwitchAccount} />
              )}
              <SavedDialog
                open={savedOpen}
                onOpenChange={setSavedOpen}
                users={data.users}
                onJump={(message) => void openSearchMessage(message)}
                reminders={hostFeatures.includes('reminders')}
              />
              <AddPeopleDialog
                conversation={addingTo}
                friends={friendUsers}
                onClose={() => setAddingTo(null)}
                onDone={() => {
                  setAddingTo(null);
                  void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
                }}
                notify={notify}
              />
              {groupSettingsFor && (
                <GroupSettingsDialog
                  key={groupSettingsFor.id}
                  conversation={groupSettingsFor}
                  onClose={() => setGroupSettingsFor(null)}
                  onDone={() => {
                    setGroupSettingsFor(null);
                    void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
                  }}
                  notify={notify}
                />
              )}
              <PinDialog
                open={pinOpen}
                onClose={() => setPinOpen(false)}
                decoySupported={hostFeatures.includes('decoy-pin')}
                onUnlocked={(chats, decoy) => {
                  setPinOpen(false);
                  setUnlockedHidden(decoy ? decoyConversations(data.me) : chats);
                }}
              />
              <ScreenPickerHost call={call} meId={data.me.id} />
              <RecordingConsentHost socket={socket} users={data.users} />
              <DeleteServerDialog
                server={deletingServer}
                onClose={() => setDeletingServer(null)}
                onDeleted={(server) => {
                  setDeletingServer(null);
                  if (activeServerId === server.id) setActiveServer(null);
                  void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
                  notify(`${server.name} was deleted`);
                }}
              />
              <OverlayHost
                users={data.users}
                me={data.me}
                presence={presence}
                servers={data.servers}
                currentServerId={currentServer?.id}
                onMessage={(user) => void openDirectMessage(user)}
                onEditProfile={() => setSettingsOpen(true)}
                features={hostFeatures}
                userMenu={userMenu}
              />
              <AwayScreen away={away} />
              {/* Waits for the welcome tour and the birthday question, so the recovery key isn't hidden under them. */}
              <E2eeHost
                waitFor={appWelcome || (!!data.settings.needsBirthDate && hostFeatures.includes('birthdays'))}
              />
              {/* 0.59 bugs (#7): call problems pop up like the rest of Orbit's notes, saying what happened. */}
              <AnimatePresence>
                {call.error && (
                  <motion.div
                    key="call-error"
                    className="call-error call-error-popup"
                    role="alert"
                    initial={reduceMotion ? false : { opacity: 0, y: -16, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={reduceMotion ? undefined : { opacity: 0, y: -16, scale: 0.96 }}
                    transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                  >
                    <AlertCircle size={18} aria-hidden="true" />
                    <span className="call-error-popup-text">
                      <strong>{call.reconnecting ? 'Reconnecting' : 'Call problem'}</strong>
                      <span>{call.error}</span>
                    </span>
                    <IconButton title="Dismiss call error" onClick={() => call.setError(null)}>
                      <X size={16} />
                    </IconButton>
                  </motion.div>
                )}
              </AnimatePresence>
              <AnimatePresence>
                {toast && (
                  <motion.div
                    className="toast"
                    role="status"
                    initial={reduceMotion ? false : { opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduceMotion ? undefined : { opacity: 0, y: 10 }}
                  >
                    {toast}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </MotionConfig>
        </UserMenuContext.Provider>
      </BlockedContext.Provider>
      </FeaturesContext.Provider>
      </BadgeContext.Provider>
    </LiveRefreshContext.Provider>
  );
}
const SWIPE_BACK_PX = 90;
