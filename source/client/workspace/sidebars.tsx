// 0.78 (Day 2 item 14): split out of Workspace.tsx — the chat list (direct chats and groups) and a server's channel list.
import {
  voiceKey,
  unknownVoiceUser,
  describeVoiceMember,
  VoiceMemberBadges,
  memoryDraftsOf,
  CHAT_DRAG,
  prefetchChat,
} from './shared';
import {
  ChannelDialog,
  ServerRolesDialog,
  ServerInvitesDialog,
  ChannelSettingsDialog,
  ChannelPermissionsDialog,
} from './serverDialogs';
import { VoiceCount } from '../channelRules';
import {
  type VoiceMemberState,
  type User,
  type Bootstrap,
  type Conversation,
  type Server,
  type BroadcastInfo,
  type Channel,
} from '../../shared/types';
import { useRoomSpeakers } from '../speakingNow';
import {
  openProfile,
  type MenuItem,
  openContextMenu,
  presenceOf,
  activityLine,
  ActivityLine,
  openMenuAt,
  confirmAction,
  promptText,
  copyText,
} from '../overlays';
import { Avatar, GroupAvatar } from '../ui/Avatar';
import { type Selection } from '../store';
import { useQueryClient } from '@tanstack/react-query';
import { useState, useEffect, type FormEvent, type CSSProperties, Fragment } from 'react';
import { patch, remove, post } from '../api';
import { Button } from '../ui/button';
import {
  Users,
  NotebookPen,
  LockOpen,
  Lock as LockIcon,
  Eye,
  Plus,
  Phone,
  BellOff,
  Ban,
  MoreHorizontal,
  UserPlus,
  CheckCheck,
  Pin,
  Palette,
  Copy,
  Settings,
  Pencil,
  Shield,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  Trash2,
  Radio,
  Hourglass,
  Volume2,
  MessagesSquare,
  Megaphone,
  Hash,
} from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { t } from '../i18n';
import { readDraft } from '../drafts';
import { motion } from 'motion/react';
import { spoilerSafePreview } from '../SafeMarkdown';
import { UnreadBadge } from '../UnreadBadge';
import { chatNotifyItem } from '../chatNotify';
import { Modal } from '../ui/Modal';
import { TextField } from '../ui/TextField';
import { MessageRequests } from '../messageRequests';
import { ServerEventsEntry } from '../serverEvents';

/** People in a voice channel, listed under it in the server sidebar. */
function VoiceChannelMembers({
  channelId,
  channelName,
  members,
  users,
  speaking,
}: {
  channelId: string;
  channelName: string;
  members: VoiceMemberState[];
  users: Map<string, User>;
  /** Who your own call hears talking; null when you aren't in this call (then the server says who talks). */
  speaking: ReadonlySet<string> | null;
}) {
  const reported = useRoomSpeakers(voiceKey('channel', channelId));
  return (
    <ul className="voice-members" aria-label={`In ${channelName}`}>
      {members.map((member) => {
        const user = users.get(member.userId) ?? unknownVoiceUser(member.userId);
        const talking = speaking ? speaking.has(member.userId) : reported.includes(member.userId);
        return (
          <li key={member.userId}>
            <button
              type="button"
              className={`voice-member ${talking ? 'speaking' : ''}`}
              aria-label={describeVoiceMember(user.displayName, member, talking)}
              onClick={() => openProfile(user)}
            >
              <span className="voice-member-avatar">
                <Avatar user={user} size="small" />
              </span>
              <span className="voice-member-name">{user.displayName}</span>
              <VoiceMemberBadges member={member} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function DirectSidebar({
  data,
  presence,
  blockedIds,
  conversationMenu,
  selection,
  onSelect,
  onNew,
  onChange,
  notify,
  voiceState = {},
  callConversationId = null,
  social,
}: {
  data: Bootstrap;
  presence: Set<string>;
  blockedIds: Set<string>;
  /** The same menu opens on right-click and from the ⋯ button. */
  conversationMenu: (conversation: Conversation) => (MenuItem | false)[];
  /** Day 4 hosts: Friends and Notes to self at the top. */
  social?: {
    friendsOpen: boolean;
    pendingFriends: number;
    notesId: string | null;
    onOpenFriends: () => void;
    onOpenNotes: () => void;
    hiddenPinSet: boolean;
    /** Hidden chats while unlocked with your PIN; null while locked. */
    hiddenUnlocked: Conversation[] | null;
    onOpenHidden: () => void;
    onLockHidden: () => void;
    onUnhide: (conversation: Conversation) => void;
  };
  selection: Selection;
  onSelect: (value: Selection) => void;
  onNew: () => void;
  onChange: () => Promise<void>;
  notify: (text: string) => void;
  /** Voice presence ('type:id' → members); empty on old servers. */
  voiceState?: Record<string, VoiceMemberState[]>;
  callConversationId?: string | null;
}) {
  const queryClient = useQueryClient();
  // With a PIN, hidden chats live under "Hidden chats" (unlocked with the PIN) instead.
  const hiddenConversations = social?.hiddenPinSet
    ? []
    : data.conversations.filter((conversation) => conversation.hidden && !conversation.request);
  // 0.81 (release): message requests sit under their own row until they're accepted.
  const listed = data.conversations.filter(
    (c) => !c.hidden && !c.request && c.members.some((member) => member.id !== data.me.id),
  );
  const [pendingRestore, setPendingRestore] = useState<string | null>(null);
  useEffect(() => {
    if (!pendingRestore || !data.conversations.some((c) => c.id === pendingRestore && !c.hidden)) return;
    onSelect({ type: 'conversation', id: pendingRestore });
    setPendingRestore(null);
  }, [data.conversations, pendingRestore, onSelect]);
  async function restore(conversation: Conversation) {
    try {
      await patch(`/conversations/${conversation.id}`, { hidden: false });
      setPendingRestore(conversation.id);
      await onChange();
    } catch (error) {
      setPendingRestore(null);
      notify(error instanceof Error ? error.message : 'Conversation action failed');
    }
  }
  return (
    <div className="sidebar-scroll">
      {social && (
        <div className="social-rows">
          <div className={`nav-row-wrap ${social.friendsOpen ? 'selected' : ''}`}>
            <Button className="nav-row friends-row" onClick={social.onOpenFriends}>
              <Users size={18} />
              <span className="nav-label">Friends</span>
              {social.pendingFriends > 0 && <span className="unread-pill">{social.pendingFriends}</span>}
            </Button>
          </div>
          <div
            className={`nav-row-wrap ${social.notesId && selection?.id === social.notesId ? 'selected' : ''}`}
          >
            <Button className="nav-row notes-row" onClick={social.onOpenNotes}>
              <NotebookPen size={18} />
              <span className="nav-label">Notes to self</span>
            </Button>
          </div>
          {social.hiddenPinSet && (
            <div className="nav-row-wrap">
              <Button
                className="nav-row hidden-row"
                onClick={social.hiddenUnlocked ? social.onLockHidden : social.onOpenHidden}
                title={
                  social.hiddenUnlocked ? 'Lock hidden chats again' : 'Enter your PIN to see hidden chats'
                }
              >
                {social.hiddenUnlocked ? <LockOpen size={18} /> : <LockIcon size={18} />}
                <span className="nav-label">Hidden chats</span>
                {social.hiddenUnlocked && <span className="hidden-lock-hint">Lock</span>}
              </Button>
            </div>
          )}
          {social.hiddenUnlocked?.map((conversation) => {
            const others = conversation.members.filter((member) => member.id !== data.me.id);
            const label =
              conversation.name || others.map((member) => member.displayName).join(', ') || 'Chat';
            return (
              <div
                key={conversation.id}
                className={`nav-row-wrap hidden-chat ${selection?.id === conversation.id ? 'selected' : ''}`}
              >
                <Button
                  className="nav-row dm-row"
                  onClick={() => onSelect({ type: 'conversation', id: conversation.id })}
                >
                  {others.length === 1 && conversation.kind !== 'group' ? (
                    <Avatar user={others[0]} size="small" />
                  ) : (
                    <GroupAvatar iconUrl={conversation.iconUrl} size={15} />
                  )}
                  <span className="nav-label">{label}</span>
                </Button>
                <IconButton title="Unhide this chat" onClick={() => social.onUnhide(conversation)}>
                  <Eye size={15} />
                </IconButton>
              </div>
            );
          })}
          {social.hiddenUnlocked && !social.hiddenUnlocked.length && (
            <p className="sidebar-hint">No hidden chats. Right-click a chat → Hide conversation.</p>
          )}
        </div>
      )}
      <Button className="quick-search" onClick={onNew}>
        <Plus size={17} /> Start a conversation
      </Button>
      <div className="section-heading">
        <span>DIRECT MESSAGES</span>
        <IconButton title="New direct message" onClick={onNew}>
          <Plus size={16} />
        </IconButton>
      </div>
      <MessageRequests
        data={data}
        onOpen={(conversation) => onSelect({ type: 'conversation', id: conversation.id })}
        onChange={onChange}
        notify={notify}
      />
      {/* 0.73 (Day 2 item 11): an empty list says what to do. */}
      {!listed.length && (
        <p className="sidebar-hint">{t('No chats yet. Add a friend, or start a conversation above.')}</p>
      )}
      {listed
        // 0.50: the chat with the newest message is on top.
        .sort((first, second) => (second.lastMessageAt ?? 0) - (first.lastMessageAt ?? 0))
        .map((conversation, index) => {
          const others = conversation.members.filter((m) => m.id !== data.me.id);
          const label = conversation.name || others.map((m) => m.displayName).join(', ');
          const blocked =
            others.length === 1 && conversation.kind !== 'group' && blockedIds.has(others[0].id);
          // 0.53 (#40): an unsent message (text or files) shows as a draft in the list.
          const draftText =
            selection?.id === conversation.id
              ? ''
              : readDraft(data.me.id, { type: 'conversation', id: conversation.id }).trim();
          const draftFiles =
            selection?.id === conversation.id
              ? 0
              : memoryDraftsOf(`${data.me.id}:conversation:${conversation.id}`).length;
          return (
            <motion.div
              layout="position"
              // 0.54: only measure (and slide) when the row's place changes, not on every redraw of the window.
              layoutDependency={index}
              transition={{ type: 'spring', stiffness: 460, damping: 38 }}
              key={conversation.id}
              className={`nav-row-wrap ${selection?.id === conversation.id ? 'selected' : ''}`}
              onContextMenu={(event) => openContextMenu(event, conversationMenu(conversation))}
            >
              <Button
                className="nav-row dm-row"
                data-chat-row={conversation.id}
                // 0.67.2: drag it onto the bar at the top to pin it there.
                draggable
                onDragStart={(event) => {
                  event.dataTransfer.setData(CHAT_DRAG, conversation.id);
                  event.dataTransfer.effectAllowed = 'link';
                  document.body.setAttribute('data-chat-dragging', '');
                }}
                onDragEnd={() => document.body.removeAttribute('data-chat-dragging')}
                onPointerEnter={() =>
                  prefetchChat(queryClient, data.me.id, { type: 'conversation', id: conversation.id })
                }
                onClick={() => onSelect({ type: 'conversation', id: conversation.id })}
              >
                {others.length === 1 && conversation.kind !== 'group' ? (
                  <Avatar
                    user={others[0]}
                    size="small"
                    presence={presenceOf(others[0], presence, data.me.id)}
                  />
                ) : (
                  <GroupAvatar iconUrl={conversation.iconUrl} size={18} />
                )}
                <span className="nav-label dm-label">
                  <span>{label}</span>
                  {draftText || draftFiles ? (
                    <small className="dm-draft">
                      <b>Draft:</b>{' '}
                      {draftText
                        ? spoilerSafePreview(draftText, 60)
                        : `${draftFiles} file${draftFiles === 1 ? '' : 's'}`}
                    </small>
                  ) : (
                    others.length === 1 &&
                    conversation.kind !== 'group' &&
                    activityLine(others[0], presenceOf(others[0], presence, data.me.id)) && (
                      <small className="dm-activity">
                        <ActivityLine
                          user={others[0]}
                          presence={presenceOf(others[0], presence, data.me.id)}
                        />
                      </small>
                    )
                  )}
                </span>
                {(callConversationId === conversation.id ||
                  !!voiceState[voiceKey('conversation', conversation.id)]?.length) && (
                  <Phone
                    size={13}
                    className={`row-state-icon in-call ${callConversationId === conversation.id ? 'joined' : ''}`}
                    aria-label={
                      callConversationId === conversation.id ? 'You are in this call' : 'Call in progress'
                    }
                    role="img"
                  />
                )}
                {conversation.muted && (
                  <BellOff size={14} className="row-state-icon" aria-label="Muted" role="img" />
                )}
                {blocked && (
                  <Ban size={14} className="row-state-icon blocked" aria-label="Blocked" role="img" />
                )}
                <UnreadBadge
                  unread={conversation.unread}
                  mentions={conversation.mentions}
                  direct={conversation.kind === 'dm'}
                />
              </Button>
              <Button
                type="button"
                className="row-menu"
                aria-label={`Options for ${label}`}
                aria-haspopup="menu"
                onClick={(event) => openMenuAt(event.currentTarget, conversationMenu(conversation))}
              >
                <MoreHorizontal size={17} />
              </Button>
            </motion.div>
          );
        })}
      {hiddenConversations.length > 0 && (
        <details className="hidden-conversations">
          <summary>Hidden conversations ({hiddenConversations.length})</summary>
          {hiddenConversations.map((conversation) => {
            const others = conversation.members.filter((member) => member.id !== data.me.id);
            const label = conversation.name || others.map((member) => member.displayName).join(', ');
            return (
              <div className="hidden-conversation-row" key={conversation.id}>
                {others.length === 1 && conversation.kind !== 'group' ? (
                  <Avatar user={others[0]} size="small" />
                ) : (
                  <GroupAvatar iconUrl={conversation.iconUrl} size={18} />
                )}
                <span className="nav-label">{label}</span>
                <Button
                  className="hidden-conversation-restore"
                  aria-label={`Restore ${label}`}
                  onClick={() => void restore(conversation)}
                >
                  Restore
                </Button>
              </div>
            );
          })}
        </details>
      )}
    </div>
  );
}

export function ServerSidebar({
  server,
  selection,
  onSelect,
  onChange,
  notify,
  hasShortcut,
  onToggleShortcut,
  onJoinVoice,
  invitesOpen,
  setInvitesOpen,
  voice,
  broadcasts = [],
  sections,
}: {
  server: Server;
  selection: Selection;
  onSelect: (value: Selection) => void;
  onChange: () => void;
  notify: (text: string) => void;
  hasShortcut: (target: NonNullable<Selection>) => boolean;
  onToggleShortcut: (target: NonNullable<Selection>) => void;
  onJoinVoice: (id: string) => void;
  invitesOpen: boolean;
  setInvitesOpen: (open: boolean) => void;
  /** Who is in which voice channel (new servers) and who is speaking in your own call. */
  voice?: {
    state: Record<string, VoiceMemberState[]>;
    users: Map<string, User>;
    speaking: ReadonlySet<string>;
    callChannelId: string | null;
  };
  /** Live broadcasts in this server (their channels show as LIVE). */
  broadcasts?: BroadcastInfo[];
  /** 0.57 (#17): section colours from the server's theme (when you show server themes). */
  sections?: Record<string, string>;
}) {
  const queryClient = useQueryClient();
  const prefetchChannel = (channel: Channel) => {
    const userId = queryClient.getQueryData<Bootstrap>(['bootstrap'])?.me.id;
    if (channel.type === 'text' && userId)
      prefetchChat(queryClient, userId, { type: 'channel', id: channel.id });
  };
  const [channelOpen, setChannelOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const [permissionsChannel, setPermissionsChannel] = useState<Channel | null>(null);
  const [permissionsCategory, setPermissionsCategory] = useState<string | null>(null);
  const [settingsChannel, setSettingsChannel] = useState<Channel | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [channelCategory, setChannelCategory] = useState('GENERAL');
  const [renamingCategory, setRenamingCategory] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const categories = [...new Set(server.channels.map((c) => c.category))];
  const groupedChannelIds = categories.flatMap((category) =>
    server.channels.filter((channel) => channel.category === category).map((channel) => channel.id),
  );
  function openChannelDialog(category = 'GENERAL') {
    setChannelCategory(category);
    setChannelOpen(true);
  }
  async function channelAction(channel: Channel, action: 'rename' | 'delete') {
    try {
      if (action === 'delete') {
        const confirmed = await confirmAction({
          title: `Delete #${channel.name}?`,
          body: 'The channel and its whole history will be removed for everyone. This cannot be undone.',
          confirmLabel: 'Delete channel',
          danger: true,
        });
        if (!confirmed) return;
        await remove(`/channels/${channel.id}`);
      } else {
        const name = await promptText({
          title: 'Rename channel',
          label: 'CHANNEL NAME',
          initial: channel.name,
          maxLength: 60,
        });
        if (!name || name === channel.name) return;
        await patch(`/channels/${channel.id}`, { name });
      }
      onChange();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Channel action failed');
    }
  }
  async function markChannelRead(channel: Channel) {
    try {
      await post(`/reads/channel/${channel.id}`, {});
      onChange();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not mark the channel as read');
    }
  }
  function channelMenu(channel: Channel): (MenuItem | false)[] {
    const meId = queryClient.getQueryData<Bootstrap>(['bootstrap'])?.me.id;
    const admin = server.role !== 'member';
    const shortcut = { type: 'channel' as const, id: channel.id };
    const siblings = server.channels.filter((item) => item.category === channel.category);
    const position = siblings.findIndex((item) => item.id === channel.id);
    return [
      // 0.62.1 (report 2): the maker of a private temporary room lets more people in.
      !!channel.privateRoom &&
        !!channel.tempMine && {
          label: 'Let people in…',
          icon: <UserPlus size={16} />,
          onSelect: () =>
            window.dispatchEvent(
              new CustomEvent('orbit:temp-room', {
                detail: { server, invite: { roomId: channel.id, roomName: channel.name } },
              }),
            ),
        },
      channel.type === 'text' && {
        label: 'Mark as read',
        icon: <CheckCheck size={16} />,
        disabled: channel.unread === 0,
        onSelect: () => void markChannelRead(channel),
      },
      channel.type === 'text' && {
        label: hasShortcut(shortcut) ? 'Remove shortcut' : 'Pin shortcut',
        icon: <Pin size={16} />,
        onSelect: () => onToggleShortcut(shortcut),
      },
      channel.type === 'text' && !!meId && chatNotifyItem(meId, { type: 'channel', id: channel.id }),
      channel.type === 'text' && {
        label: 'Wallpaper and colour…',
        icon: <Palette size={16} />,
        onSelect: () =>
          window.dispatchEvent(
            new CustomEvent('orbit:chat-look', {
              detail: { scope: { type: 'channel', id: channel.id }, name: `#${channel.name}` },
            }),
          ),
      },
      {
        label: 'Copy channel name',
        icon: <Copy size={16} />,
        onSelect: () =>
          void copyText(`#${channel.name}`).then((ok) =>
            notify(ok ? 'Channel name copied' : 'Could not copy'),
          ),
      },
      admin && { type: 'separator' },
      admin && {
        label: 'Channel settings',
        icon: <Settings size={16} />,
        onSelect: () => setSettingsChannel(channel),
      },
      admin && {
        label: 'Rename',
        icon: <Pencil size={16} />,
        onSelect: () => void channelAction(channel, 'rename'),
      },
      admin && {
        label: 'Permissions',
        icon: <Shield size={16} />,
        onSelect: () => setPermissionsChannel(channel),
      },
      admin && { type: 'separator' },
      admin && {
        label: 'Move up',
        icon: <ChevronUp size={16} />,
        disabled: position === 0,
        onSelect: () => void moveChannelByStep(channel, -1),
      },
      admin && {
        label: 'Move down',
        icon: <ChevronDown size={16} />,
        disabled: position === siblings.length - 1,
        onSelect: () => void moveChannelByStep(channel, 1),
      },
      ...(admin
        ? categories
            .filter((name) => name !== channel.category)
            .map((name): MenuItem => ({
              label: `Move to ${name}`,
              icon: <ChevronRight size={16} />,
              onSelect: () => void moveChannelToCategory(channel.id, name),
            }))
        : []),
      admin && { type: 'separator' },
      admin && {
        label: 'Delete channel',
        icon: <Trash2 size={16} />,
        danger: true,
        onSelect: () => void channelAction(channel, 'delete'),
      },
    ];
  }
  function categoryMenu(category: string): (MenuItem | false)[] {
    if (server.role === 'member') return [];
    const position = categories.indexOf(category);
    return [
      { label: 'Add channel', icon: <Plus size={16} />, onSelect: () => openChannelDialog(category) },
      {
        label: 'Category permissions',
        icon: <Shield size={16} />,
        onSelect: () => setPermissionsCategory(category),
      },
      {
        label: 'Rename category',
        icon: <Pencil size={16} />,
        onSelect: () => {
          setRenamingCategory(category);
          setNewCategoryName(category);
        },
      },
      { type: 'separator' },
      {
        label: 'Move category up',
        icon: <ChevronUp size={16} />,
        disabled: position === 0,
        onSelect: () => void moveCategoryByStep(category, -1),
      },
      {
        label: 'Move category down',
        icon: <ChevronDown size={16} />,
        disabled: position === categories.length - 1,
        onSelect: () => void moveCategoryByStep(category, 1),
      },
    ];
  }
  async function moveChannel(sourceId: string, targetId: string) {
    const source = server.channels.find((c) => c.id === sourceId),
      target = server.channels.find((c) => c.id === targetId);
    if (!source || !target || sourceId === targetId) return;
    const ordered = [...groupedChannelIds];
    ordered.splice(ordered.indexOf(sourceId), 1);
    ordered.splice(ordered.indexOf(targetId), 0, sourceId);
    await submitChannelOrder(
      ordered,
      source.category === target.category ? [] : [{ id: sourceId, category: target.category }],
    );
  }
  async function moveChannelToCategory(sourceId: string, category: string) {
    const source = server.channels.find((channel) => channel.id === sourceId);
    if (!source || source.category === category) return;
    const ordered = groupedChannelIds.filter((id) => id !== sourceId);
    const destinationIds = server.channels
      .filter((channel) => channel.category === category)
      .map((channel) => channel.id);
    const lastDestination = destinationIds.at(-1);
    if (!lastDestination) return;
    ordered.splice(ordered.indexOf(lastDestination) + 1, 0, sourceId);
    await submitChannelOrder(ordered, [{ id: sourceId, category }]);
  }
  async function moveChannelByStep(channel: Channel, step: -1 | 1) {
    const siblings = server.channels.filter((item) => item.category === channel.category);
    const position = siblings.findIndex((item) => item.id === channel.id);
    const neighbor = siblings[position + step];
    if (!neighbor) return;
    const ordered = [...groupedChannelIds];
    const sourceIndex = ordered.indexOf(channel.id);
    const neighborIndex = ordered.indexOf(neighbor.id);
    [ordered[sourceIndex], ordered[neighborIndex]] = [ordered[neighborIndex], ordered[sourceIndex]];
    await submitChannelOrder(ordered);
  }
  async function moveCategoryByStep(category: string, step: -1 | 1) {
    const nextCategories = [...categories];
    const index = nextCategories.indexOf(category);
    if (index < 0 || index + step < 0 || index + step >= nextCategories.length) return;
    [nextCategories[index], nextCategories[index + step]] = [
      nextCategories[index + step],
      nextCategories[index],
    ];
    await submitChannelOrder(
      nextCategories.flatMap((name) =>
        server.channels.filter((channel) => channel.category === name).map((channel) => channel.id),
      ),
    );
  }
  async function submitChannelOrder(
    ordered: string[],
    categoryUpdates: { id: string; category: string }[] = [],
  ) {
    try {
      await post(`/servers/${server.id}/channels/order`, { channelIds: ordered, categoryUpdates });
      onChange();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not reorder channels');
    }
  }
  async function renameCategory(event: FormEvent) {
    event.preventDefault();
    if (!renamingCategory) return;
    try {
      const nextName = newCategoryName.trim();
      if (nextName !== renamingCategory) {
        await patch(`/servers/${server.id}/categories`, { from: renamingCategory, to: nextName });
        setCollapsed((previous) => {
          const next = new Set(previous);
          if (next.delete(renamingCategory)) next.add(nextName);
          return next;
        });
        onChange();
      }
      setRenamingCategory(null);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not rename category');
    }
  }
  return (
    <div className="sidebar-scroll">
      {/* 0.81 (release): scheduled events, with how many are coming up. */}
      <ServerEventsEntry server={server} />
      {server.role !== 'member' && (
        <Button className="quick-search" onClick={() => setRolesOpen(true)}>
          <Shield size={17} /> Manage roles
        </Button>
      )}
      {server.role !== 'member' && (
        <Button className="quick-search" onClick={() => setInvitesOpen(true)}>
          <Plus size={17} /> Manage invite codes
        </Button>
      )}
      {categories.map((category) => (
        <div
          key={category}
          className="channel-category"
          data-section-color={sections?.[category] ? 'true' : undefined}
          style={
            sections?.[category] ? ({ '--section-color': sections[category] } as CSSProperties) : undefined
          }
        >
          <div
            className="section-heading"
            onContextMenu={(event) => openContextMenu(event, categoryMenu(category))}
            onDragOver={(event) => {
              if (server.role !== 'member') event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              void moveChannelToCategory(event.dataTransfer.getData('text/plain'), category);
            }}
          >
            <Button
              className="category-toggle"
              aria-label={`${collapsed.has(category) ? 'Expand' : 'Collapse'} ${category} category`}
              title={category}
              onClick={() =>
                setCollapsed((previous) => {
                  const next = new Set(previous);
                  if (next.has(category)) next.delete(category);
                  else next.add(category);
                  return next;
                })
              }
            >
              {collapsed.has(category) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
              <span>{category}</span>
            </Button>
            {server.role !== 'member' && (
              <div className="category-actions">
                <IconButton title={`Add channel to ${category}`} onClick={() => openChannelDialog(category)}>
                  <Plus size={16} />
                </IconButton>
                <Button
                  type="button"
                  className="category-menu"
                  aria-label={`Manage ${category} category`}
                  aria-haspopup="menu"
                  onClick={(event) => openMenuAt(event.currentTarget, categoryMenu(category))}
                >
                  <MoreHorizontal size={16} />
                </Button>
              </div>
            )}
          </div>
          {!collapsed.has(category) &&
            server.channels
              .filter((c) => c.category === category)
              .map((channel) => (
                <Fragment key={channel.id}>
                  <div
                    className={`nav-row-wrap ${selection?.id === channel.id ? 'selected' : ''}`}
                    onContextMenu={(event) => openContextMenu(event, channelMenu(channel))}
                    draggable={server.role !== 'member'}
                    onDragStart={(event) => event.dataTransfer.setData('text/plain', channel.id)}
                    onDragOver={(event) => {
                      if (server.role !== 'member') event.preventDefault();
                    }}
                    onDrop={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      void moveChannel(event.dataTransfer.getData('text/plain'), channel.id);
                    }}
                  >
                    <Button
                      className="nav-row"
                      onPointerEnter={() => prefetchChannel(channel)}
                      onClick={() => {
                        if (channel.type === 'voice') {
                          onSelect({ type: 'channel', id: channel.id });
                          if (channel.canJoin) onJoinVoice(channel.id);
                          else notify('You do not have permission to join this voice channel.');
                        } else onSelect({ type: 'channel', id: channel.id });
                      }}
                    >
                      {broadcasts.some((info) => info.channelId === channel.id) ? (
                        <Radio size={18} className="broadcast-icon" />
                      ) : channel.temporary ? (
                        <span
                          className="temp-room-icon"
                          aria-label={channel.privateRoom ? 'Private temporary room' : 'Temporary room'}
                        >
                          <Hourglass size={18} aria-hidden="true" />
                          {channel.privateRoom && <LockIcon size={11} aria-hidden="true" />}
                        </span>
                      ) : channel.type === 'voice' ? (
                        <Volume2 size={18} />
                      ) : channel.forum ? (
                        <MessagesSquare size={18} />
                      ) : channel.announcement ? (
                        <Megaphone size={18} />
                      ) : (
                        <Hash size={18} />
                      )}
                      <span className="nav-label">
                        {broadcasts.find((info) => info.channelId === channel.id)?.name ?? channel.name}
                      </span>
                      {broadcasts.some((info) => info.channelId === channel.id) && (
                        <span className="broadcast-live small" aria-label="Live">
                          <i /> LIVE
                        </span>
                      )}
                      {/* 0.81 (release): "3/5" in a voice channel with a user limit. */}
                      {channel.type === 'voice' && (
                        <VoiceCount
                          count={voice?.state[voiceKey('channel', channel.id)]?.length ?? 0}
                          limit={channel.userLimit}
                        />
                      )}
                      <UnreadBadge unread={channel.unread} mentions={channel.mentions} />
                    </Button>
                    <Button
                      type="button"
                      className="row-menu"
                      aria-label={`Manage ${channel.name}`}
                      aria-haspopup="menu"
                      onClick={(event) => openMenuAt(event.currentTarget, channelMenu(channel))}
                    >
                      <MoreHorizontal size={17} />
                    </Button>
                  </div>
                  {channel.type === 'voice' &&
                    voice &&
                    !!voice.state[voiceKey('channel', channel.id)]?.length && (
                      <VoiceChannelMembers
                        channelId={channel.id}
                        channelName={channel.name}
                        members={voice.state[voiceKey('channel', channel.id)]}
                        users={voice.users}
                        speaking={voice.callChannelId === channel.id ? voice.speaking : null}
                      />
                    )}
                </Fragment>
              ))}
        </div>
      ))}
      {server.role !== 'member' && (
        <Button className="add-channel" onClick={() => openChannelDialog()}>
          <Plus size={16} /> Add channel
        </Button>
      )}
      <ChannelDialog
        open={channelOpen}
        onOpenChange={setChannelOpen}
        serverId={server.id}
        initialCategory={channelCategory}
        onCreated={onChange}
        notify={notify}
        modesSupported={server.channels.some(
          (channel) => channel.type === 'text' && channel.slowMode !== undefined,
        )}
      />
      <Modal
        open={renamingCategory !== null}
        onOpenChange={(open) => !open && setRenamingCategory(null)}
        title="Rename category"
      >
        <form className="modal-form" onSubmit={(event) => void renameCategory(event)}>
          <TextField label="CATEGORY NAME" value={newCategoryName} onChange={setNewCategoryName} />
          <Button className="primary-button" disabled={!newCategoryName.trim()}>
            Save category
          </Button>
        </form>
      </Modal>
      <ServerRolesDialog
        server={server}
        open={rolesOpen}
        onOpenChange={setRolesOpen}
        onChange={onChange}
        notify={notify}
      />
      <ServerInvitesDialog server={server} open={invitesOpen} onOpenChange={setInvitesOpen} notify={notify} />
      {settingsChannel && (
        <ChannelSettingsDialog
          key={settingsChannel.id}
          channel={settingsChannel}
          onClose={() => setSettingsChannel(null)}
          onChanged={onChange}
          notify={notify}
        />
      )}
      {permissionsCategory && (
        <ChannelPermissionsDialog
          key={`category:${permissionsCategory}`}
          server={server}
          category={permissionsCategory}
          open
          onOpenChange={(value) => !value && setPermissionsCategory(null)}
          onChange={onChange}
          notify={notify}
        />
      )}
      {permissionsChannel && (
        <ChannelPermissionsDialog
          server={server}
          key={permissionsChannel.id}
          channel={permissionsChannel}
          open={!!permissionsChannel}
          onOpenChange={(value) => !value && setPermissionsChannel(null)}
          onChange={onChange}
          notify={notify}
        />
      )}
    </div>
  );
}
