// 0.80.5 (the Workspace split, part 2): the right-click menus for people, servers, folders and chats. Moved out of
// Workspace.tsx as they were; Workspace's own menu functions call these with the values they use, read when the menu
// opens (as before).
import { type User, type Bootstrap, type Conversation, type Server } from '../../shared/types';
import { type MenuItem, confirmAction, openProfile, openMenuAtPointer, copyText } from '../overlays';
import {
  UserMinus,
  UserCheck,
  UserX,
  UserPlus,
  Copy,
  UserRound,
  MessageCircle,
  Volume2,
  MicOff,
  Music,
  Shield,
  EyeOff,
  Ban,
  Smile,
  Pencil,
  AtSign,
  CheckCheck,
  Bell,
  BellOff,
  Radio,
  Hourglass,
  Settings,
  ChevronRight,
  LogOut,
  Trash2,
  FolderOpen,
  FolderMinus,
  CircleDot,
  PinOff,
  Pin,
  MessageSquare,
  Palette,
  X,
  Image,
} from 'lucide-react';
import { remove, post } from '../api';
import { nicknameMenuItem, friendNicknameMenuItem } from '../people';
import { type Selection } from '../store';
import { readMediaPreferences, saveMediaPreferences } from '../mediaPreferences';
import { Avatar } from '../ui/Avatar';
import { focusActive, readFocus, saveFocus } from '../focus';
import { serverMutedNow } from './calls';
import { type TempRoomRequest } from '../tempRooms';
import { type ServerFolder } from '../serverFolders';
import { flyToTop, flyFromTop } from './shared';

export type FriendMenuItemContext = {
  friendAction: (work: () => Promise<unknown>, done: string) => Promise<void>;
  friendState: (userId: string) => 'friend' | 'incoming' | 'outgoing' | 'none';
};
export function friendMenuItem({ friendAction, friendState }: FriendMenuItemContext, user: User): MenuItem {
  const state = friendState(user.id);
  if (state === 'friend')
    return {
      label: 'Remove friend',
      icon: <UserMinus size={16} />,
      onSelect: async () => {
        if (
          await confirmAction({
            title: `Remove ${user.displayName} as a friend?`,
            body: 'You can still message each other. You can send a new request any time.',
            confirmLabel: 'Remove friend',
            danger: true,
          })
        )
          void friendAction(() => remove(`/friends/${user.id}`), `${user.displayName} removed from friends`);
      },
    };
  if (state === 'incoming')
    return {
      label: 'Accept friend request',
      icon: <UserCheck size={16} />,
      onSelect: () =>
        void friendAction(
          () => post(`/friends/${user.id}/accept`, {}),
          `You and ${user.displayName} are now friends`,
        ),
    };
  if (state === 'outgoing')
    return {
      label: 'Cancel friend request',
      icon: <UserX size={16} />,
      onSelect: () => void friendAction(() => remove(`/friends/${user.id}`), 'Request cancelled'),
    };
  return {
    label: 'Add friend',
    icon: <UserPlus size={16} />,
    onSelect: () =>
      void friendAction(
        () => post('/friends/requests', { username: user.username }),
        `Friend request sent to ${user.displayName}`,
      ),
  };
}

export type NicknameItemContext = {
  data: Bootstrap;
  hostFeatures: string[];
  queryClient: import('@tanstack/react-query').QueryClient;
  selection: Selection;
};
export function nicknameItem(
  { data, hostFeatures, queryClient, selection }: NicknameItemContext,
  user: User,
): MenuItem | false {
  const nicknameServer =
    selection?.type === 'channel'
      ? data.servers.find((server) => server.channels.some((channel) => channel.id === selection.id))
      : undefined;
  const nicknameChat =
    selection?.type === 'conversation'
      ? data.conversations.find((item) => item.id === selection.id)
      : undefined;
  return (
    (hostFeatures.includes('nicknames') &&
      ((nicknameServer &&
        nicknameMenuItem({
          me: data.me,
          target: user,
          scope: { type: 'server', server: nicknameServer },
          onChanged: () => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }),
        })) ||
        (nicknameChat &&
          nicknameChat.members.some((member) => member.id === user.id) &&
          nicknameMenuItem({
            me: data.me,
            target: user,
            scope: {
              type: 'conversation',
              id: nicknameChat.id,
              kind: nicknameChat.kind,
              ownerId: nicknameChat.ownerId,
              nicknames: nicknameChat.nicknames,
            },
            onChanged: () => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }),
          })))) ||
    false
  );
}

export type PersonMenuContext = {
  blockedIds: Set<string>;
  chatNotifyGroup: (conversation: Conversation) => MenuItem;
  copyUsernameOf: (user: User) => undefined;
  data: Bootstrap;
  directConversationWith: (user: User) => Conversation | undefined;
  friendIds: Set<string>;
  friendMenuItem: (user: User) => MenuItem;
  friendsAvailable: boolean;
  hostFeatures: string[];
  latestBootstrap: () => Bootstrap | undefined;
  nicknameItem: (user: User) => MenuItem | false;
  openDirectMessage: (user: User) => Promise<void>;
  queryClient: import('@tanstack/react-query').QueryClient;
  receiptsHiddenFrom: Set<string>;
  setReceiptsHidden: (user: User, hidden: boolean) => Promise<void>;
  toggleBlock: (user: User) => Promise<void>;
};
export function personMenu(
  {
    blockedIds,
    chatNotifyGroup,
    copyUsernameOf,
    data,
    directConversationWith,
    friendIds,
    friendMenuItem,
    friendsAvailable,
    hostFeatures,
    latestBootstrap,
    nicknameItem,
    openDirectMessage,
    queryClient,
    receiptsHiddenFrom,
    setReceiptsHidden,
    toggleBlock,
  }: PersonMenuContext,
  user: User,
) {
  const conversation = directConversationWith(user);
  const blocked = blockedIds.has(user.id);
  // 0.59 (#14): their call volume and "mute for me" are remembered on this PC, also outside calls.
  const voice = readMediaPreferences(data.me.id);
  const setVoice = (change: Partial<typeof voice>) =>
    saveMediaPreferences(data.me.id, { ...readMediaPreferences(data.me.id), ...change });
  const header: MenuItem = {
    type: 'header',
    avatar: <Avatar user={user} />,
    title: user.displayName,
    subtitle: `@${user.username}`,
    action: { label: 'Copy username', icon: <Copy size={16} />, onSelect: () => copyUsernameOf(user) },
  };
  const actions: (MenuItem | false)[] = [
    { label: 'Profile', icon: <UserRound size={16} />, onSelect: () => openProfile(user) },
    // 1.0.2: with the friends rules a new chat is only with friends (a chat you already have still opens).
    (!!conversation || !hostFeatures.includes('dm-rules') || friendIds.has(user.id)) && {
      label: 'Message',
      icon: <MessageCircle size={16} />,
      onSelect: () => void openDirectMessage(user),
    },
    nicknameItem(user),
  ];
  const voiceGroup: MenuItem = {
    type: 'group',
    label: 'Voice and calls',
    icon: <Volume2 size={16} />,
    items: [
      { type: 'label', label: 'In calls' },
      {
        type: 'slider',
        label: 'Call volume',
        value: voice.userVolumes[user.id] ?? 100,
        min: 0,
        max: 200,
        step: 5,
        format: (value) => `${value}%`,
        onChange: (value) => {
          const userVolumes = { ...readMediaPreferences(data.me.id).userVolumes };
          if (value === 100) delete userVolumes[user.id];
          else userVolumes[user.id] = value;
          setVoice({ userVolumes });
        },
      },
      {
        type: 'toggles',
        toggles: [
          {
            label: 'Mute voice',
            icon: <MicOff size={16} />,
            checked: voice.mutedUsers.includes(user.id),
            onSelect: () => {
              const muted = readMediaPreferences(data.me.id).mutedUsers;
              setVoice({
                mutedUsers: muted.includes(user.id)
                  ? muted.filter((id) => id !== user.id)
                  : [...muted, user.id],
              });
            },
          },
          // 0.59 bugs (#8): their soundboard sounds are muted on their own.
          {
            label: 'Mute soundboard',
            icon: <Music size={16} />,
            checked: voice.soundboardMutedUsers.includes(user.id),
            onSelect: () => {
              const muted = readMediaPreferences(data.me.id).soundboardMutedUsers;
              setVoice({
                soundboardMutedUsers: muted.includes(user.id)
                  ? muted.filter((id) => id !== user.id)
                  : [...muted, user.id],
              });
            },
          },
        ],
      },
    ],
  };
  const friendGroup: MenuItem = {
    type: 'group',
    label: 'Friend and privacy',
    icon: <Shield size={16} />,
    items: [
      { type: 'label', label: 'Friend and privacy' },
      // 0.59 bugs (#11): a nickname for a friend that only you see (or taking one away from an old friend).
      hostFeatures.includes('friend-nicknames') &&
        (friendIds.has(user.id) || !!data.settings.friendNicknames?.[user.id]) &&
        friendNicknameMenuItem(
          user,
          data.settings.friendNicknames?.[user.id] ?? '',
          () => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] }),
        ),
      !!data.social && {
        type: 'check',
        look: 'switch',
        icon: <EyeOff size={16} />,
        label: 'Hide my read receipts',
        checked: receiptsHiddenFrom.has(user.id),
        keepOpen: true,
        onSelect: () =>
          void setReceiptsHidden(
            user,
            !(latestBootstrap()?.settings.receiptsHiddenFrom ?? []).includes(user.id),
          ),
      },
      friendsAvailable && !blocked && friendMenuItem(user),
    ],
  };
  const block: MenuItem = {
    label: blocked ? 'Unblock' : 'Block',
    icon: <Ban size={16} />,
    danger: !blocked,
    onSelect: () => void toggleBlock(user),
  };
  return {
    header,
    actions,
    notifications: !!conversation && chatNotifyGroup(conversation),
    voice: voiceGroup,
    friend: friendGroup,
    block,
  };
}

export type UserMenuContext = {
  copyUsernameOf: (user: User) => undefined;
  data: Bootstrap;
  nicknameItem: (user: User) => MenuItem | false;
  notify: (message: string) => void;
  personMenu: (user: User) => {
    header: {
      type: 'header';
      avatar: import('react').ReactNode;
      title: string;
      subtitle?: string;
      action?: { label: string; icon: import('react').ReactNode; onSelect: () => void };
    };
    actions: (false | MenuItem)[];
    notifications: false | MenuItem;
    voice: {
      type: 'group';
      label: string;
      icon?: import('react').ReactNode;
      items: (MenuItem | false | null | undefined)[];
    };
    friend: {
      type: 'group';
      label: string;
      icon?: import('react').ReactNode;
      items: (MenuItem | false | null | undefined)[];
    };
    block: {
      type?: 'item';
      label: string;
      icon?: import('react').ReactNode;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };
  };
  setSettingsOpen: (value: boolean) => void;
  setStatusOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
};
export function userMenu(
  { copyUsernameOf, data, nicknameItem, notify, personMenu, setSettingsOpen, setStatusOpen }: UserMenuContext,
  user: User,
): (MenuItem | false)[] {
  if (user.id !== data.me.id) {
    const person = personMenu(user);
    return [
      person.header,
      { type: 'separator' },
      ...person.actions,
      { type: 'separator' },
      person.notifications,
      person.voice,
      person.friend,
      { type: 'separator' },
      person.block,
    ];
  }
  return [
    { label: 'Profile', icon: <UserRound size={16} />, onSelect: () => openProfile(user) },
    { label: 'Set a status…', icon: <Smile size={16} />, onSelect: () => setStatusOpen(true) },
    {
      type: 'check',
      label: 'Focus mode',
      hint: 'Only your chosen people',
      checked: focusActive(readFocus(data.me.id)),
      keepOpen: true,
      onSelect: () => {
        const current = readFocus(data.me.id);
        const on = !focusActive(current);
        saveFocus(data.me.id, { ...current, focus: on, focusUntil: null });
        notify(
          on
            ? current.people.length
              ? 'Focus mode on — only your chosen people can reach you'
              : 'Focus mode on — pick who can still reach you in Settings → Focus and quiet hours'
            : 'Focus mode off',
        );
      },
    },
    nicknameItem(user),
    { label: 'Edit profile', icon: <Pencil size={16} />, onSelect: () => setSettingsOpen(true) },
    { type: 'separator' },
    { label: 'Copy username', icon: <AtSign size={16} />, onSelect: () => copyUsernameOf(user) },
  ];
}

export type ServerMenuContext = {
  data: Bootstrap;
  leaveServer: (server: Server) => Promise<void>;
  markRead: (target: { type: 'channel' | 'conversation' | 'server'; id: string }) => Promise<void>;
  moveServer: (sourceId: string, targetId: string) => void;
  muteServer: (server: Server, minutes: number | null | false) => Promise<void>;
  notify: (message: string) => void;
  orderedServers: Server[];
  SERVER_MUTE_CHOICES: [string, number | null][];
  setActiveServer: (id: string | null) => void;
  setDeletingServer: import('react').Dispatch<import('react').SetStateAction<Server | null>>;
  setInvitesOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setNotificationsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setServerSettingsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setTempRoomFor: import('react').Dispatch<import('react').SetStateAction<TempRoomRequest | null>>;
  startBroadcast: (server: Server) => Promise<void>;
};
export function serverMenu(
  {
    data,
    leaveServer,
    markRead,
    moveServer,
    muteServer,
    notify,
    orderedServers,
    SERVER_MUTE_CHOICES,
    setActiveServer,
    setDeletingServer,
    setInvitesOpen,
    setNotificationsOpen,
    setServerSettingsOpen,
    setTempRoomFor,
    startBroadcast,
  }: ServerMenuContext,
  server: Server,
  index: number,
): (MenuItem | false)[] {
  const admin = server.role !== 'member';
  const unread = server.channels.some((channel) => channel.unread > 0 && channel.type === 'text');
  const mutable = !!data.features?.includes('server-mute');
  const mutedNow = serverMutedNow(server);
  return [
    {
      label: 'Mark as read',
      icon: <CheckCheck size={16} />,
      disabled: !unread,
      onSelect: () => void markRead({ type: 'server', id: server.id }),
    },
    mutable && { type: 'separator' },
    mutable &&
      mutedNow && {
        label: 'Unmute server',
        icon: <Bell size={16} />,
        hint: server.mutedUntil
          ? `until ${new Date(server.mutedUntil).toLocaleTimeString(undefined, { timeStyle: 'short' })}`
          : undefined,
        onSelect: () => void muteServer(server, false),
      },
    // 0.63.2 (report 2): one "Mute server" item; the times show when you pick it.
    mutable &&
      !mutedNow && {
        label: 'Mute server…',
        icon: <BellOff size={16} />,
        onSelect: () =>
          openMenuAtPointer([
            { type: 'label', label: 'Mute server (pings still come through)' },
            ...SERVER_MUTE_CHOICES.map(([label, minutes]): MenuItem => ({
              label,
              icon: <BellOff size={16} />,
              onSelect: () => void muteServer(server, minutes),
            })),
          ]),
      },
    mutable && { type: 'separator' },
    admin &&
      !!data.calling.broadcasts && {
        label: 'Start a broadcast…',
        icon: <Radio size={16} />,
        onSelect: () => void startBroadcast(server),
      },
    admin && {
      label: 'Invite people',
      icon: <UserPlus size={16} />,
      onSelect: () => {
        setNotificationsOpen(false);
        setActiveServer(server.id);
        setInvitesOpen(true);
      },
    },
    // 0.62 (#2): a voice room that goes away when everyone has left. 0.63.2 (report 2): owners, admins and roles
    // with "Can make temporary rooms" only.
    !!data.features?.includes('temp-rooms') &&
      (admin ||
        !data.features.includes('temp-room-roles') ||
        server.roles.some((entry) => entry.tempRooms && entry.memberIds.includes(data.me.id))) && {
        label: 'New temporary room…',
        icon: <Hourglass size={16} />,
        onSelect: () => setTempRoomFor({ server }),
      },
    { type: 'separator' },
    admin && {
      label: 'Server settings',
      icon: <Settings size={16} />,
      onSelect: () => {
        setNotificationsOpen(false);
        setActiveServer(server.id);
        setServerSettingsOpen(true);
      },
    },
    {
      label: 'Move left',
      icon: <ChevronRight size={16} style={{ rotate: '180deg' }} />,
      disabled: index === 0,
      onSelect: () => moveServer(server.id, orderedServers[index - 1].id),
    },
    {
      label: 'Move right',
      icon: <ChevronRight size={16} />,
      disabled: index === orderedServers.length - 1,
      onSelect: () => moveServer(server.id, orderedServers[index + 1].id),
    },
    {
      label: 'Copy server name',
      icon: <Copy size={16} />,
      onSelect: () =>
        void copyText(server.name).then((ok) => notify(ok ? 'Server name copied' : 'Could not copy')),
    },
    { type: 'separator' },
    server.role !== 'owner' && {
      label: 'Leave server',
      icon: <LogOut size={16} />,
      danger: true,
      onSelect: () => void leaveServer(server),
    },
    server.role === 'owner' && {
      label: 'Delete server',
      icon: <Trash2 size={16} />,
      danger: true,
      onSelect: () => setDeletingServer(server),
    },
  ];
}

export type FolderMenuContext = {
  folders: { serverIds: string[]; id: string; name: string; open: boolean }[];
  markRead: (target: { type: 'channel' | 'conversation' | 'server'; id: string }) => Promise<void>;
  nameFolder: (folder: ServerFolder, title?: string) => Promise<void>;
  saveFolders: (next: ServerFolder[]) => void;
};
export function folderMenu(
  { folders, markRead, nameFolder, saveFolders }: FolderMenuContext,
  folder: ServerFolder,
  servers: Server[],
): (MenuItem | false)[] {
  return [
    {
      label: folder.open ? 'Close folder' : 'Open folder',
      icon: <FolderOpen size={16} />,
      onSelect: () =>
        saveFolders(
          folders.map((entry) => (entry.id === folder.id ? { ...entry, open: !entry.open } : entry)),
        ),
    },
    {
      label: 'Mark all as read',
      icon: <CheckCheck size={16} />,
      onSelect: () => {
        for (const server of servers) void markRead({ type: 'server', id: server.id });
      },
    },
    {
      label: 'Rename folder',
      icon: <Pencil size={16} />,
      onSelect: () => void nameFolder(folder, 'Rename folder'),
    },
    { type: 'separator' },
    {
      label: 'Remove folder',
      hint: 'keeps the servers',
      icon: <FolderMinus size={16} />,
      danger: true,
      onSelect: () => saveFolders(folders.filter((entry) => entry.id !== folder.id)),
    },
  ];
}

export type ConversationMenuContext = {
  canAddToGroup: (conversation: Conversation) => boolean;
  canEditGroup: (conversation: Conversation) => boolean;
  chatNotifyGroup: (conversation: Conversation) => MenuItem;
  conversationAction: (
    conversation: Conversation,
    type: 'mute' | 'hide' | 'unread' | 'leave',
  ) => Promise<undefined>;
  data: Bootstrap;
  groupFeatures: boolean;
  hasShortcut: (target: NonNullable<Selection>) => boolean;
  isGroupOwner: (conversation: Conversation) => boolean;
  markRead: (target: { type: 'channel' | 'conversation' | 'server'; id: string }) => Promise<void>;
  personMenu: (user: User) => {
    header: {
      type: 'header';
      avatar: import('react').ReactNode;
      title: string;
      subtitle?: string;
      action?: { label: string; icon: import('react').ReactNode; onSelect: () => void };
    };
    actions: (false | MenuItem)[];
    notifications: false | MenuItem;
    voice: {
      type: 'group';
      label: string;
      icon?: import('react').ReactNode;
      items: (MenuItem | false | null | undefined)[];
    };
    friend: {
      type: 'group';
      label: string;
      icon?: import('react').ReactNode;
      items: (MenuItem | false | null | undefined)[];
    };
    block: {
      type?: 'item';
      label: string;
      icon?: import('react').ReactNode;
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      onSelect: () => void;
    };
  };
  pickGroupIcon: (conversation: Conversation) => void;
  renameGroup: (conversation: Conversation) => Promise<void>;
  setAddingTo: import('react').Dispatch<import('react').SetStateAction<Conversation | null>>;
  setGroupIcon: (conversation: Conversation, file: File | null) => Promise<void>;
  setGroupSettingsFor: import('react').Dispatch<import('react').SetStateAction<Conversation | null>>;
  togglePinnedShortcut: (target: NonNullable<Selection>) => void;
};
export function conversationMenu(
  {
    canAddToGroup,
    canEditGroup,
    chatNotifyGroup,
    conversationAction,
    data,
    groupFeatures,
    hasShortcut,
    isGroupOwner,
    markRead,
    personMenu,
    pickGroupIcon,
    renameGroup,
    setAddingTo,
    setGroupIcon,
    setGroupSettingsFor,
    togglePinnedShortcut,
  }: ConversationMenuContext,
  conversation: Conversation,
): (MenuItem | false)[] {
  const others = conversation.members.filter((member) => member.id !== data.me.id);
  const shortcut = { type: 'conversation' as const, id: conversation.id };
  // 0.72.1 (design D): a direct chat's menu is about the person too — their name on top, their lines woven in.
  const person = others.length === 1 && conversation.kind !== 'group' ? personMenu(others[0]) : null;
  return [
    person?.header ?? false,
    !!person && { type: 'separator' },
    // One line for read/unread: whichever applies.
    conversation.unread > 0
      ? {
          label: 'Mark as read',
          icon: <CheckCheck size={16} />,
          onSelect: () => void markRead({ type: 'conversation', id: conversation.id }),
        }
      : {
          label: 'Mark unread',
          icon: <CircleDot size={16} />,
          onSelect: () => void conversationAction(conversation, 'unread'),
        },
    {
      label: hasShortcut(shortcut) ? 'Unpin from top' : 'Pin to top',
      icon: hasShortcut(shortcut) ? <PinOff size={16} /> : <Pin size={16} />,
      onSelect: () => {
        const pinning = !hasShortcut(shortcut);
        const from = document.querySelector(`[data-chat-row="${conversation.id}"]`)?.getBoundingClientRect();
        const tab = pinning
          ? null
          : (document
              .querySelector(`[data-chat-tab="${conversation.id}"]`)
              ?.closest<HTMLElement>('.rail-chat-item') ?? null);
        togglePinnedShortcut(shortcut);
        if (pinning && from) flyToTop(conversation.id, from);
        if (!pinning) flyFromTop(conversation.id, tab);
      },
    },
    ...(person?.actions ?? []),
    { type: 'separator' },
    {
      type: 'group',
      label: 'Chat',
      icon: <MessageSquare size={16} />,
      items: [
        { type: 'label', label: 'Chat' },
        {
          label: 'Wallpaper and colour…',
          icon: <Palette size={16} />,
          onSelect: () =>
            window.dispatchEvent(
              new CustomEvent('orbit:chat-look', {
                detail: {
                  scope: { type: 'conversation', id: conversation.id },
                  name: conversation.name || others.map((member) => member.displayName).join(', ') || 'Notes',
                },
              }),
            ),
        },
        {
          label: 'Hide conversation',
          icon: <X size={16} />,
          onSelect: () => void conversationAction(conversation, 'hide'),
        },
      ],
    },
    chatNotifyGroup(conversation),
    person?.voice ?? false,
    person?.friend ?? false,
    !!person && { type: 'separator' },
    person?.block ?? false,
    conversation.kind === 'group' && { type: 'separator' },
    // 0.53 (#8): add friends — the owner, or everyone while the owner allows it.
    conversation.kind === 'group' &&
      canAddToGroup(conversation) && {
        label: 'Add people',
        icon: <UserPlus size={16} />,
        onSelect: () => setAddingTo(conversation),
      },
    conversation.kind === 'group' &&
      groupFeatures &&
      isGroupOwner(conversation) && {
        label: 'Group settings',
        icon: <Settings size={16} />,
        onSelect: () => setGroupSettingsFor(conversation),
      },
    // 0.40: the group's owner names it and picks its picture. 0.53 (#23): everyone may, unless the owner said no.
    conversation.kind === 'group' &&
      canEditGroup(conversation) && {
        label: 'Rename group',
        icon: <Pencil size={16} />,
        onSelect: () => void renameGroup(conversation),
      },
    conversation.kind === 'group' &&
      canEditGroup(conversation) && {
        label: conversation.iconUrl ? 'Change group picture' : 'Add group picture',
        icon: <Image size={16} />,
        onSelect: () => pickGroupIcon(conversation),
      },
    conversation.kind === 'group' &&
      canEditGroup(conversation) &&
      !!conversation.iconUrl && {
        label: 'Remove group picture',
        icon: <X size={16} />,
        onSelect: () => void setGroupIcon(conversation, null),
      },
    conversation.kind === 'group' && {
      label: 'Leave group',
      icon: <LogOut size={16} />,
      danger: true,
      onSelect: () => void conversationAction(conversation, 'leave'),
    },
  ];
}
