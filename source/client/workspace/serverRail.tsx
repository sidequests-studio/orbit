// 0.80.6 (the Workspace split, part 3): the left rail — the chats/servers switch, search, pinned chats and servers,
// saved messages, the bell and your own panel. Moved out of Workspace.tsx as it was; Workspace passes what it uses.
import { Button } from '../ui/button';
import {
  LayoutGrid,
  MessageCircle,
  Search,
  Plus,
  Hash,
  X,
  Radar,
  Bookmark,
  Bell,
  MicOff,
  Mic,
  HeadphoneOff,
  Headphones,
  Settings,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { ReorderGroup, HoldReorderItem } from '../HoldReorder';
import { CHAT_DRAG, prefetchChat } from './shared';
import {
  activityLine,
  presenceOf,
  openContextMenu,
  ActivityLine,
  openProfile,
  type MenuItem,
} from '../overlays';
import { Avatar, GroupAvatar, initials } from '../ui/Avatar';
import { UnreadBadge } from '../UnreadBadge';
import { serverMutedNow } from './calls';
import { accountMenu } from '../accounts';
import { quietLabel } from '../focus';
import { IconButton } from '../ui/IconButton';
import { type Selection } from '../store';
import { type Conversation, type Bootstrap, type Server, type Message, type User } from '../../shared/types';
import { type ServerFolder } from '../serverFolders';
import { type WheelEvent as ReactWheelEvent } from 'react';

import type { HybridCall } from '../useHybridCall';
import type { useVoiceMenus } from '../voiceMenus';
import type { useServerDrag } from '../serverFolders';
/** What ServerRail uses from the Workspace component. */
export type ServerRailProps = {
  accounts: {
    accounts: { url: string; slot: number; name: string; username?: string }[];
    active: { url: string; slot: number } | null;
  } | null;
  activeServerId: string | null;
  autoSelect: (value: Selection) => void;
  bellButton: import('react').RefObject<HTMLButtonElement | null>;
  call: HybridCall;
  chatActivity: { unread: boolean; mentions: number };
  chatDrag: import('react').RefObject<string[] | null>;
  chatMode: boolean;
  chatOrder: string[];
  chatStrip: import('react').RefObject<HTMLDivElement | null>;
  commitChatOrder: () => void;
  connected: boolean;
  conversationLabel: (conversation: Conversation) => string;
  conversationMenu: (conversation: Conversation) => (false | MenuItem)[];
  data: Bootstrap;
  dropZoneOf: (id: string) => 'before' | 'after' | 'merge' | undefined;
  focusPrefs: import('../../shared/notifyRules').FocusRules;
  folderLabel: (folder: ServerFolder, servers: Server[]) => string;
  folderMenu: (folder: ServerFolder, servers: Server[]) => (false | MenuItem)[];
  folders: { serverIds: string[]; id: string; name: string; open: boolean }[];
  hostFeatures: string[];
  lastChatId: import('react').RefObject<string | null>;
  lastServerId: import('react').RefObject<string | null>;
  laterCount: number;
  mediaPreferences: import('../mediaPreferences').MediaPreferences;
  notificationCount: number;
  notificationCountDescriptionId: string;
  notificationsOpen: boolean;
  notify: (message: string) => void;
  openSearch: (mode: 'navigate' | 'messages', scope?: import('../store').SearchScope) => void;
  orderedPinnedChats: Conversation[];
  orderedServers: Server[];
  ownPresenceLabel: string;
  pinDroppedChat: (id: string, x: number, y: number) => void;
  pinnedChats: Conversation[];
  presence: Set<string>;
  pushToTalkHeld: boolean;
  queryClient: import('@tanstack/react-query').QueryClient;
  railItems: import('../serverFolders').RailEntry[];
  renderServerTab: (server: Server, index: number, folderId: string | null) => import('react').JSX.Element;
  savedOpen: boolean;
  saveFolders: (next: ServerFolder[]) => void;
  scrollSideways: (event: ReactWheelEvent<HTMLDivElement>) => void;
  searchReturnFocus: import('react').RefObject<HTMLElement | null>;
  select: (value: Selection) => void;
  selection: Selection;
  serverActivity: { unread: boolean; mentions: number };
  serverDragging: ReturnType<typeof useServerDrag>;
  serverStrip: import('react').RefObject<HTMLDivElement | null>;
  setActiveServer: (id: string | null) => void;
  setChatDragOrder: import('react').Dispatch<import('react').SetStateAction<string[] | null>>;
  setNewDmOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setNotificationsOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setNotificationTarget: import('react').Dispatch<import('react').SetStateAction<Message | null>>;
  setSavedOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setServerOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  setSettingsOpen: (value: boolean) => void;
  setStatusOpen: import('react').Dispatch<import('react').SetStateAction<boolean>>;
  togglePinnedShortcut: (target: NonNullable<Selection>) => void;
  userMenu: (user: User) => (false | MenuItem)[];
  visibleShortcuts: { target: NonNullable<Selection>; label: string; serverId: string | null }[];
  voiceMenus: ReturnType<typeof useVoiceMenus>;
};

export function ServerRail({
  accounts,
  activeServerId,
  autoSelect,
  bellButton,
  call,
  chatActivity,
  chatDrag,
  chatMode,
  chatOrder,
  chatStrip,
  commitChatOrder,
  connected,
  conversationLabel,
  conversationMenu,
  data,
  dropZoneOf,
  focusPrefs,
  folderLabel,
  folderMenu,
  folders,
  hostFeatures,
  lastChatId,
  lastServerId,
  laterCount,
  mediaPreferences,
  notificationCount,
  notificationCountDescriptionId,
  notificationsOpen,
  notify,
  openSearch,
  orderedPinnedChats,
  orderedServers,
  ownPresenceLabel,
  pinDroppedChat,
  pinnedChats,
  presence,
  pushToTalkHeld,
  queryClient,
  railItems,
  renderServerTab,
  savedOpen,
  saveFolders,
  scrollSideways,
  searchReturnFocus,
  select,
  selection,
  serverActivity,
  serverDragging,
  serverStrip,
  setActiveServer,
  setChatDragOrder,
  setNewDmOpen,
  setNotificationsOpen,
  setNotificationTarget,
  setSavedOpen,
  setServerOpen,
  setSettingsOpen,
  setStatusOpen,
  togglePinnedShortcut,
  userMenu,
  visibleShortcuts,
  voiceMenus,
}: ServerRailProps) {
  return (
    <nav className="server-rail" aria-label="Main navigation">
      <Button
        className={`rail-icon home-icon mode-toggle ${chatMode ? 'in-chats' : 'in-servers'}`}
        title={chatMode ? 'Show servers' : 'Show chats'}
        aria-label={chatMode ? 'Show servers' : 'Show chats'}
        onClick={() => {
          setNotificationsOpen(false);
          setNotificationTarget(null);
          if (chatMode) {
            const target =
              orderedServers.find((server) => server.id === lastServerId.current) ?? orderedServers[0];
            if (target) setActiveServer(target.id);
            else setServerOpen(true);
            return;
          }
          setActiveServer(null);
          // Session-1 fix (#30): back to the chat you had open, not the first one.
          const first =
            data.conversations.find(
              (conversation) => conversation.id === lastChatId.current && !conversation.hidden,
            ) ?? data.conversations.find((conversation) => !conversation.hidden);
          if (first) autoSelect({ type: 'conversation', id: first.id });
        }}
      >
        {/* 0.53 (#50): both icons stay put and swap with a CSS transition, which runs on the GPU and
            stays smooth while the app is busy switching (the script-driven one stalled half-way). */}
        <span className="mode-toggle-icons" data-showing={chatMode ? 'servers' : 'chats'} aria-hidden="true">
          <span className="mode-toggle-icon mode-icon-servers">
            <LayoutGrid size={22} />
          </span>
          <span className="mode-toggle-icon mode-icon-chats">
            <MessageCircle size={25} />
          </span>
        </span>
        {/* 0.50: activity on the other side — a dot, or a number when it's for you. */}
        {(() => {
          const other = chatMode ? serverActivity : chatActivity;
          return other.mentions > 0 ? (
            <span className="rail-chat-unread rail-mentions mode-badge">
              {other.mentions > 99 ? '99+' : other.mentions}
            </span>
          ) : other.unread ? (
            <i className="rail-unread mode-badge" aria-label="Unread messages" />
          ) : null;
        })()}
      </Button>
      {/* Search sits right beside the mode button in both modes; chats or servers follow as tabs. */}
      <AnimatePresence mode="popLayout" initial={false}>
        {chatMode ? (
          <motion.div
            key="chats"
            className="rail-mode-strip chats-strip"
            initial={{ opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.97 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            <button
              type="button"
              className="rail-mode-search"
              onClick={() => {
                if (document.activeElement instanceof HTMLElement)
                  searchReturnFocus.current = document.activeElement;
                openSearch('navigate', 'chats');
              }}
            >
              <Search size={16} aria-hidden="true" />
              <span>Search chats…</span>
            </button>
            <div className="rail-divider" />
            <ReorderGroup
              as="div"
              axis="x"
              layoutScroll
              ref={chatStrip}
              values={chatOrder}
              onReorder={(ids: string[]) => {
                chatDrag.current = ids;
                setChatDragOrder(ids);
              }}
              className="rail-chats rail-scroller"
              role="list"
              aria-label="Chats"
              onWheel={scrollSideways}
              onDragOver={(event: React.DragEvent<HTMLElement>) => {
                if (!event.dataTransfer.types.includes(CHAT_DRAG)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'link';
                event.currentTarget.setAttribute('data-drop', '');
              }}
              onDragLeave={(event: React.DragEvent<HTMLElement>) =>
                event.currentTarget.removeAttribute('data-drop')
              }
              onDrop={(event: React.DragEvent<HTMLElement>) => {
                event.currentTarget.removeAttribute('data-drop');
                const id = event.dataTransfer.getData(CHAT_DRAG);
                if (!id) return;
                event.preventDefault();
                pinDroppedChat(id, event.clientX, event.clientY);
              }}
            >
              {pinnedChats.length === 0 && (
                <span className="rail-chats-hint">Drag a chat here to pin it</span>
              )}
              {orderedPinnedChats.map((conversation) => {
                const others = conversation.members.filter((member) => member.id !== data.me.id);
                const label = conversationLabel(conversation);
                const activity =
                  others.length === 1 && conversation.kind !== 'group'
                    ? activityLine(others[0], presenceOf(others[0], presence, data.me.id))
                    : '';
                return (
                  <HoldReorderItem
                    key={conversation.id}
                    value={conversation.id}
                    className="rail-chat-item"
                    role="listitem"
                    onDragEnd={commitChatOrder}
                    bounds={chatStrip}
                  >
                    <Button
                      className={`rail-icon rail-chat ${!notificationsOpen && selection?.type === 'conversation' && selection.id === conversation.id ? 'active' : ''}`}
                      title={label}
                      onPointerEnter={() =>
                        prefetchChat(queryClient, data.me.id, {
                          type: 'conversation',
                          id: conversation.id,
                        })
                      }
                      onClick={() => {
                        setNotificationsOpen(false);
                        setNotificationTarget(null);
                        select({ type: 'conversation', id: conversation.id });
                      }}
                      onContextMenu={(event) => openContextMenu(event, conversationMenu(conversation))}
                    >
                      {others.length === 1 && conversation.kind !== 'group' ? (
                        <Avatar
                          user={others[0]}
                          size="small"
                          presence={presenceOf(others[0], presence, data.me.id)}
                        />
                      ) : (
                        <GroupAvatar iconUrl={conversation.iconUrl} size={15} />
                      )}
                      <span className="rail-name-stack" data-chat-tab={conversation.id}>
                        <span className="rail-name">{label}</span>
                        {activity && (
                          <small className="rail-activity">
                            <ActivityLine
                              user={others[0]}
                              presence={presenceOf(others[0], presence, data.me.id)}
                            />
                          </small>
                        )}
                      </span>
                      <UnreadBadge
                        unread={conversation.unread}
                        mentions={conversation.mentions}
                        direct={conversation.kind === 'dm'}
                        className="rail-chat-unread"
                        dotClassName="rail-unread"
                      />
                    </Button>
                  </HoldReorderItem>
                );
              })}
            </ReorderGroup>
            <Button
              className="rail-icon add-rail"
              title="Start a conversation"
              onClick={() => setNewDmOpen(true)}
            >
              <Plus size={25} />
            </Button>
          </motion.div>
        ) : (
          <motion.div
            key="servers"
            className="rail-mode-strip servers-strip"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            <button
              type="button"
              className="rail-mode-search"
              onClick={() => {
                if (document.activeElement instanceof HTMLElement)
                  searchReturnFocus.current = document.activeElement;
                openSearch('navigate', 'servers');
              }}
            >
              <Search size={16} aria-hidden="true" />
              <span>Search servers…</span>
            </button>
            <div className="rail-divider" />
            <div
              ref={serverStrip}
              className="rail-servers rail-scroller"
              data-dragging={serverDragging.dragging ? '' : undefined}
              onWheel={scrollSideways}
            >
              {railItems.map((entry) => {
                if (entry.kind === 'server') return renderServerTab(entry.server, entry.index, null);
                const { folder, servers } = entry;
                const label = folderLabel(folder, servers);
                const mentions = servers.reduce(
                  (sum, server) =>
                    sum + server.channels.reduce((count, channel) => count + (channel.mentions ?? 0), 0),
                  0,
                );
                const unread = servers.some(
                  (server) =>
                    !serverMutedNow(server) && server.channels.some((channel) => channel.unread > 0),
                );
                const holdsActive = servers.some((server) => server.id === activeServerId);
                return (
                  <div key={folder.id} className="rail-folder" data-open={folder.open || undefined}>
                    <div
                      className="rail-server-item"
                      data-rail-entry={folder.id}
                      data-rail-kind="folder"
                      data-drop={dropZoneOf(folder.id)}
                      onContextMenu={(event) => openContextMenu(event, folderMenu(folder, servers))}
                    >
                      <Button
                        className={`rail-icon rail-folder-button ${holdsActive && !folder.open && !notificationsOpen ? 'active' : ''}`}
                        title={`${label} (${servers.length} servers)`}
                        aria-expanded={folder.open}
                        onClick={() =>
                          saveFolders(
                            folders.map((other) =>
                              other.id === folder.id ? { ...other, open: !other.open } : other,
                            ),
                          )
                        }
                      >
                        <span className="rail-folder-faces" aria-hidden="true">
                          {servers.slice(0, 4).map((server) => (
                            <i key={server.id}>
                              {server.iconUrl ? (
                                <img src={server.iconUrl} alt="" draggable={false} />
                              ) : (
                                initials(server.name).slice(0, 1)
                              )}
                            </i>
                          ))}
                        </span>
                        <span className="rail-name">{label}</span>
                        {mentions > 0 ? (
                          <span className="rail-chat-unread rail-mentions">
                            {mentions > 99 ? '99+' : mentions}
                          </span>
                        ) : (
                          unread && <i className="rail-unread" />
                        )}
                      </Button>
                    </div>
                    {folder.open &&
                      servers.map((server) =>
                        renderServerTab(server, orderedServers.indexOf(server), folder.id),
                      )}
                  </div>
                );
              })}
            </div>
            {!!visibleShortcuts.length && <div className="rail-divider" />}
            {!!visibleShortcuts.length && (
              <section className="rail-shortcuts" aria-label="Pinned shortcuts">
                {visibleShortcuts.map(({ target, label, serverId }) => (
                  <div className="rail-shortcut-item" key={`${target.type}:${target.id}`}>
                    <Button
                      className={`rail-icon shortcut-icon ${!notificationsOpen && selection?.type === target.type && selection?.id === target.id ? 'active' : ''}`}
                      title={label}
                      aria-label={`Open pinned ${label}`}
                      onClick={() => {
                        setNotificationsOpen(false);
                        setNotificationTarget(null);
                        setActiveServer(serverId);
                        select(target);
                      }}
                    >
                      {target.type === 'channel' ? <Hash size={20} /> : <MessageCircle size={20} />}
                    </Button>
                    <Button
                      className="rail-shortcut-remove"
                      title={`Remove shortcut ${label}`}
                      aria-label={`Remove shortcut ${label}`}
                      onClick={() => togglePinnedShortcut(target)}
                    >
                      <X size={12} aria-hidden="true" />
                    </Button>
                  </div>
                ))}
              </section>
            )}
            <Button
              className="rail-icon add-rail"
              title="Create or join server"
              onClick={() => setServerOpen(true)}
            >
              <Plus size={25} />
            </Button>
            <Button
              className="rail-icon"
              title="Discover local servers"
              onClick={() => {
                const desktop = (
                  window as Window & {
                    nexusDesktop?: { discoverNearby: () => Promise<{ ok: boolean }> };
                  }
                ).nexusDesktop;
                if (!desktop) {
                  notify('Nearby discovery is available in the desktop app.');
                  return;
                }
                void desktop.discoverNearby().catch(() => notify('Could not open nearby discovery.'));
              }}
            >
              <Radar size={21} />
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
      <div className="rail-spacer" />
      {hostFeatures.includes('saved-messages') && (
        <Button
          className={`rail-icon saved-rail-button ${savedOpen ? 'active' : ''}`}
          title="Saved — bookmarks, read later, reminders"
          aria-label="Saved messages"
          onClick={() => setSavedOpen(true)}
        >
          <Bookmark size={20} />
          {laterCount > 0 && (
            <span className="rail-notification-count saved-count-badge">
              {laterCount > 99 ? '99+' : laterCount}
              <span className="visually-hidden"> to read later</span>
            </span>
          )}
        </Button>
      )}
      <Button
        ref={bellButton}
        className={`rail-icon notification-rail-button ${notificationsOpen ? 'active' : ''}`}
        title="Notifications"
        aria-label="Notifications"
        aria-describedby={notificationCount > 0 ? notificationCountDescriptionId : undefined}
        aria-pressed={notificationsOpen}
        onClick={() => setNotificationsOpen((open) => !open)}
      >
        <Bell size={21} />
        {notificationCount > 0 && (
          <span className="rail-notification-count" id={notificationCountDescriptionId}>
            {notificationCount > 99 ? '99+' : notificationCount}
            <span className="visually-hidden">
              {notificationCount === 1 ? ' unread message' : ' unread messages'}
            </span>
          </span>
        )}
      </Button>
      <div className="user-panel">
        <button
          type="button"
          className="user-panel-avatar"
          aria-label="Your profile"
          onClick={() => openProfile(data.me)}
          onContextMenu={(event) => openContextMenu(event, [...accountMenu(accounts), ...userMenu(data.me)])}
        >
          <Avatar user={data.me} size="small" presence={presenceOf(data.me, presence, data.me.id)} />
        </button>
        <button
          type="button"
          className="user-panel-name"
          title="Set a status"
          onClick={() => setStatusOpen(true)}
        >
          <strong>{data.me.displayName}</strong>
          <span
            role="status"
            title={`@${data.me.username} · Presence: ${ownPresenceLabel}`}
            aria-label={`Presence: ${ownPresenceLabel}`}
          >
            {data.me.status === 'dnd' ? 'DND' : ownPresenceLabel}
            {data.me.status === 'dnd' && data.me.statusUntil
              ? ` until ${new Date(data.me.statusUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : ''}
            {quietLabel(focusPrefs) ? ` · ${quietLabel(focusPrefs)}` : ''}
          </span>
          {data.me.activityText && (!data.me.activityExpiresAt || data.me.activityExpiresAt > Date.now()) && (
            <span title={data.me.activityText}>{data.me.activityText}</span>
          )}
        </button>
        {/* Only shown when something is wrong; your status lives on your avatar. */}
        <span
          className={`host-connection-indicator ${connected ? 'connected' : 'offline'}`}
          role="status"
          aria-label={connected ? 'Connected to host' : 'Host offline'}
          title={connected ? 'Connected to host' : 'Host offline — reconnecting'}
        />
        <IconButton
          title={call.muted ? 'Unmute' : 'Mute'}
          className={
            call.muted
              ? 'control-off'
              : call.room && mediaPreferences.pushToTalk && pushToTalkHeld
                ? 'ptt-transmitting'
                : ''
          }
          onClick={call.toggleMute}
          onContextMenu={(event) => voiceMenus.open(event, voiceMenus.inputMenu)}
        >
          {call.muted ? <MicOff size={18} /> : <Mic size={18} />}
        </IconButton>
        <IconButton
          title={call.deafened ? 'Undeafen' : 'Deafen'}
          className={call.deafened ? 'control-off' : ''}
          onClick={call.toggleDeafen}
          onContextMenu={(event) => voiceMenus.open(event, voiceMenus.outputMenu)}
        >
          {call.deafened ? <HeadphoneOff size={18} /> : <Headphones size={18} />}
        </IconButton>
        <IconButton title="Settings" onClick={() => setSettingsOpen(true)}>
          <Settings size={18} />
        </IconButton>
      </div>
    </nav>
  );
}
