// 0.78 (Day 2 item 14): split out of Workspace.tsx — the chat header panel and the details sidebar.
import {
  scopePath,
  date,
  time,
  UserMenuContext,
  type ServerMember,
  setConversationMuted,
  setUserBlocked,
} from './shared';
import { BanMemberDialog } from './serverDialogs';
import { type Selection } from '../store';
import {
  type Bootstrap,
  type Message,
  type ScopePanelPage,
  type SharedFileItem,
  type User,
} from '../../shared/types';
import { Fragment, useRef, useEffect, useContext, useState, useId } from 'react';
import { memberSections, nameColor, roleColorStyle } from '../roleLook';
import { useQueryClient, useQuery } from '@tanstack/react-query';
import { api, remove, patch, post } from '../api';
import { usePagedLiveQuery } from '../usePagedLiveQuery';
import { motion } from 'motion/react';
import {
  Pin,
  MessagesSquare,
  Paperclip,
  X,
  PinOff,
  FileText,
  MoreHorizontal,
  Crown,
  UserMinus,
  Shield,
  LogOut,
  Ban,
  Gamepad2,
  Music,
  Users,
  Clock3,
  BellOff,
  Bell,
} from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { ThreadList } from '../Forum';
import { LoadingSpot } from '../OrbitBrand';
import { Button } from '../ui/button';
import { Avatar } from '../ui/Avatar';
import { shownName } from '../people';
import { authorName, AuthorAvatar } from '../bots';
import { spoilerSafePreview, SafeMarkdown } from '../SafeMarkdown';
import { togglePin } from '../optimistic';
import { ImageThumb, FileLink } from '../SealedFiles';
import {
  openLightbox,
  confirmAction,
  openMenuAt,
  type MenuItem,
  openProfile,
  openContextMenu,
  presenceOf,
  activityLine,
} from '../overlays';
import { parsePoll } from '../../shared/pollFormat';
import { LiveRefreshContext } from '../liveHistory';
import { badgeMenu, NameBadges } from '../badges';
import { timeoutItem } from '../ServerModeration';
import { playingText } from '../games';

/** Pinned messages or shared files of the open channel or chat, dropping down from the header. */
export function HeaderPanel({
  kind,
  selection,
  data,
  onClose,
  onJump,
}: {
  kind: 'pins' | 'files' | 'threads';
  selection: NonNullable<Selection>;
  data: Bootstrap;
  onClose: () => void;
  onJump: (message: Message) => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const queryClient = useQueryClient();
  const pinsQuery = useQuery({
    queryKey: ['pins', selection.type, selection.id],
    queryFn: () => api<Message[]>(`${scopePath(selection)}/pins`),
    enabled: kind === 'pins',
  });
  const filesQuery = usePagedLiveQuery(
    ['scope-files', selection.type, selection.id],
    data.me.id,
    kind === 'files',
    (pageParam, signal) =>
      api<ScopePanelPage<SharedFileItem>>(
        `${scopePath(selection)}/files${pageParam ? `?before=${encodeURIComponent(pageParam)}` : ''}`,
        { signal, headers: { 'X-Nexus-Account': data.me.id } },
      ),
  );
  const sharedFiles = filesQuery.data?.pages.flatMap((page) => page.items) ?? [];
  useEffect(() => {
    // Clicking anywhere else or pressing Esc closes the panel (Esc then does nothing else).
    const pointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (panel.current?.contains(target) || target?.closest?.('[data-header-panel-toggle], .context-menu'))
        return;
      closeRef.current();
    };
    const keyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], .context-menu')) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('pointerdown', pointerDown, true);
    window.addEventListener('keydown', keyDown, true);
    return () => {
      document.removeEventListener('pointerdown', pointerDown, true);
      window.removeEventListener('keydown', keyDown, true);
    };
  }, []);
  const title = kind === 'pins' ? 'Pinned messages' : kind === 'threads' ? 'Threads' : 'Shared files';
  return (
    <motion.div
      ref={panel}
      className="header-panel"
      role="region"
      aria-label={title}
      initial={{ opacity: 0, y: -8, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -8, scale: 0.98 }}
      transition={{ type: 'spring', stiffness: 460, damping: 32 }}
    >
      <div className="header-panel-head">
        {kind === 'pins' ? (
          <Pin size={16} aria-hidden="true" />
        ) : kind === 'threads' ? (
          <MessagesSquare size={16} aria-hidden="true" />
        ) : (
          <Paperclip size={16} aria-hidden="true" />
        )}
        <strong>{title}</strong>
        <IconButton title={`Close ${title.toLowerCase()}`} onClick={onClose}>
          <X size={16} />
        </IconButton>
      </div>
      {kind === 'threads' ? (
        <ThreadList
          selection={selection}
          users={data.users}
          onOpen={(root) => {
            onClose();
            window.dispatchEvent(new CustomEvent('orbit:open-thread', { detail: root }));
          }}
        />
      ) : kind === 'pins' ? (
        <div className="header-panel-scroll">
          {pinsQuery.isPending && <LoadingSpot label="Loading pinned messages" compact />}
          {pinsQuery.isError && (
            <div className="details-error">
              <p>Could not load pinned messages.</p>
              <Button onClick={() => void pinsQuery.refetch()}>Retry</Button>
            </div>
          )}
          {pinsQuery.data?.map((message) => (
            <article key={message.id} className="header-pin-card">
              <AuthorAvatar item={message} size="small" />
              <div className="header-pin-body">
                <span className="header-pin-meta">
                  <strong>{authorName(message)}</strong>
                  <time title={new Date(message.createdAt).toLocaleString()}>
                    {date(message.createdAt)} {time(message.createdAt)}
                  </time>
                </span>
                <p>
                  {spoilerSafePreview(message.body, 220) ||
                    (message.attachments.length
                      ? `${message.attachments.length} shared ${message.attachments.length === 1 ? 'file' : 'files'}`
                      : 'Message')}
                </p>
              </div>
              <span className="header-pin-actions">
                <Button
                  className="header-panel-jump"
                  onClick={() => {
                    onClose();
                    onJump(message);
                  }}
                >
                  Jump
                </Button>
                <IconButton
                  title="Unpin"
                  onClick={() =>
                    void togglePin(queryClient, message, (text) =>
                      window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text })),
                    ).then(() => pinsQuery.refetch())
                  }
                >
                  <PinOff size={15} />
                </IconButton>
              </span>
            </article>
          ))}
          {pinsQuery.isSuccess && !pinsQuery.data.length && (
            <div className="header-panel-empty">
              <Pin size={26} aria-hidden="true" />
              <p>No pinned messages yet. Right-click a message and choose Pin message.</p>
            </div>
          )}
        </div>
      ) : (
        <div className="header-panel-scroll" ref={filesQuery.rootRef}>
          {filesQuery.refreshError && (
            <div className="inline-error" role="alert">
              Could not refresh files.<Button onClick={() => void filesQuery.refetch()}>Retry</Button>
            </div>
          )}
          {filesQuery.isPending && <LoadingSpot label="Loading shared files" compact />}
          {filesQuery.isError && (
            <div className="details-error" role="alert">
              <p>Could not load shared files.</p>
              <Button onClick={() => void filesQuery.refetch()}>Retry</Button>
            </div>
          )}
          {sharedFiles.map(({ message, attachment }) => (
            <article key={attachment.id} className="header-file-card" data-feed-item={attachment.id}>
              {attachment.mime.startsWith('image/') ? (
                <ImageThumb
                  file={attachment}
                  label={`View ${attachment.name}`}
                  onOpen={(url) => openLightbox(url, attachment.name, attachment.name)}
                />
              ) : (
                <span className="header-file-icon" aria-hidden="true">
                  <FileText size={18} />
                </span>
              )}
              <div className="header-file-body">
                <FileLink file={attachment} title={`Download ${attachment.name}`}>
                  {attachment.name}
                </FileLink>
                <small>
                  {shownName(message.author)} · {date(message.createdAt)} ·{' '}
                  {Math.ceil(attachment.size / 1024)} KB
                </small>
              </div>
              <Button
                className="header-panel-jump"
                onClick={() => {
                  onClose();
                  onJump(message);
                }}
              >
                Jump
              </Button>
            </article>
          ))}
          {filesQuery.isSuccess && !sharedFiles.length && (
            <div className="header-panel-empty">
              <Paperclip size={26} aria-hidden="true" />
              <p>Files and pictures shared here will show up here.</p>
            </div>
          )}
          {filesQuery.hasNextPage && (
            <Button
              className="details-load-more"
              disabled={filesQuery.isFetchingNextPage}
              onClick={() => void filesQuery.fetchNextPage()}
            >
              {filesQuery.isFetchingNextPage ? 'Loading older files…' : 'Load older files'}
            </Button>
          )}
        </div>
      )}
    </motion.div>
  );
}

/** 0.53 (#36): what an Activity entry is. */
function activityKind(message: Message) {
  if (message.kind === 'call') return 'Call';
  if (parsePoll(message.body)) return 'Poll';
  if (message.mentionsEveryone) return '@everyone';
  return 'Ping';
}

export function DetailsSidebar({
  selection,
  data,
  peers,
  presence,
  notify,
}: {
  selection: NonNullable<Selection>;
  data: Bootstrap;
  peers: User[];
  presence: Set<string>;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const requestRefresh = useContext(LiveRefreshContext);
  const userMenu = useContext(UserMenuContext);
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(`nexus-details-width:${data.me.id}`));
    return Number.isFinite(saved) && saved >= 185 && saved <= 380 ? saved : 236;
  });
  useEffect(() => {
    localStorage.setItem(`nexus-details-width:${data.me.id}`, String(width));
  }, [data.me.id, width]);
  // Pinned messages and shared files open from the header, next to search.
  const [tab, setTab] = useState<'members' | 'activity'>('members');
  const tabs = ['members', 'activity'] as const;
  const tabGroupId = useId();
  const server =
    selection.type === 'channel'
      ? data.servers.find((s) => s.channels.some((c) => c.id === selection.id))
      : undefined;
  const selectedChannel = server?.channels.find((channel) => channel.id === selection.id);
  const supportsHistory = selection.type === 'conversation' || selectedChannel?.type === 'text';
  const membersQuery = useQuery({
    queryKey: ['members', server?.id],
    queryFn: () => api<ServerMember[]>(`/servers/${server?.id}/members`),
    enabled: !!server,
  });
  // 0.53 (#36): only what matters — pings, calls and polls (every message made the panel laggy).
  const importantOnHost = !!data.features?.includes('important-activity');
  const activityQuery = usePagedLiveQuery(
    ['scope-activity', selection.type, selection.id],
    data.me.id,
    tab === 'activity' && !!supportsHistory,
    (pageParam, signal) => {
      const query = new URLSearchParams();
      if (pageParam) query.set('before', pageParam);
      if (importantOnHost) query.set('important', '1');
      const suffix = query.size ? `?${query}` : '';
      return api<ScopePanelPage<Message>>(`${scopePath(selection)}/activity${suffix}`, {
        signal,
        headers: { 'X-Nexus-Account': data.me.id },
      });
    },
  );
  const activity = (activityQuery.data?.pages.flatMap((page) => page.items) ?? []).filter(
    (message) =>
      importantOnHost ||
      message.kind === 'call' ||
      message.mentionsEveryone ||
      message.mentions.some((mention) => mention.kind === 'user') ||
      !!parsePoll(message.body),
  );
  const blocksQuery = useQuery({
    queryKey: ['blocks'],
    queryFn: () => api<string[]>('/blocks'),
    enabled: selection.type === 'conversation',
  });
  const members = server ? (membersQuery.data?.map((m) => m.user) ?? []) : peers;
  const conversation =
    selection.type === 'conversation'
      ? data.conversations.find((item) => item.id === selection.id)
      : undefined;
  // A group down to two people is still a group: no block/unblock for the one left.
  const other =
    selection.type === 'conversation' && conversation?.kind !== 'group' && peers.length === 2
      ? peers.find((p) => p.id !== data.me.id)
      : undefined;
  const ownerId = server?.ownerId ?? conversation?.ownerId ?? null;
  const [banTarget, setBanTarget] = useState<User | null>(null);
  async function memberAction(memberId: string, action: 'admin' | 'member' | 'remove') {
    if (!server) return;
    try {
      if (action === 'remove') {
        const confirmed = await confirmAction({
          title: 'Remove this member?',
          body: 'They can rejoin with a new invite. To keep them out, ban them instead.',
          confirmLabel: 'Remove',
          danger: true,
        });
        if (!confirmed) return;
        await remove(`/servers/${server.id}/members/${memberId}`);
      } else await patch(`/servers/${server.id}/members/${memberId}`, { memberRole: action });
      void queryClient.invalidateQueries({ queryKey: ['members', server.id] });
      notify(action === 'remove' ? 'Member removed' : 'Role updated');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Member action failed');
    }
  }
  const memberMenu = (u: User) => (
    <Button
      type="button"
      className="row-menu member-menu"
      aria-label={`Options for ${u.displayName}`}
      aria-haspopup="menu"
      onClick={(event) => openMenuAt(event.currentTarget, memberContextMenu(u))}
    >
      <MoreHorizontal size={16} />
    </Button>
  );
  const online = members.filter((m) => presence.has(m.id) && m.status !== 'invisible');
  const offline = members.filter((m) => !presence.has(m.id) || m.status === 'invisible');
  const memberContextMenu = (u: User): (MenuItem | false)[] => {
    const targetRole = membersQuery.data?.find((m) => m.user.id === u.id)?.role;
    const manageable =
      !!server &&
      u.id !== data.me.id &&
      server.role !== 'member' &&
      targetRole !== 'owner' &&
      !(server.role === 'admin' && targetRole === 'admin');
    const groupOwner =
      conversation?.kind === 'group' && conversation.ownerId === data.me.id && u.id !== data.me.id;
    return [
      ...userMenu(u),
      groupOwner && { type: 'separator' },
      groupOwner && {
        label: 'Make group owner',
        icon: <Crown size={16} />,
        onSelect: async () => {
          if (
            !(await confirmAction({
              title: `Make ${u.displayName} the owner?`,
              body: "They'll be able to rename the group, change its picture and remove people. You'll be a normal member.",
              confirmLabel: 'Make owner',
            }))
          )
            return;
          try {
            await post(`/conversations/${conversation!.id}/owner`, { userId: u.id });
            void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
            notify(`${u.displayName} owns the group now`);
          } catch (error) {
            notify(error instanceof Error ? error.message : 'Could not change the owner');
          }
        },
      },
      groupOwner && {
        label: 'Remove from group',
        icon: <UserMinus size={16} />,
        danger: true,
        onSelect: async () => {
          if (
            !(await confirmAction({
              title: `Remove ${u.displayName} from the group?`,
              body: "They'll stop getting its messages. The group will see that you removed them.",
              confirmLabel: 'Remove',
              danger: true,
            }))
          )
            return;
          try {
            await post(`/conversations/${conversation!.id}/members/${u.id}/remove`, {});
            void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
            notify(`${u.displayName} was removed`);
          } catch (error) {
            notify(error instanceof Error ? error.message : 'Could not remove them');
          }
        },
      },
      manageable && { type: 'separator' },
      // 0.65 (Day 1): owners and admins give and take this server's badges (also their own).
      !!server && !manageable && server.role !== 'member' && !!server.badges?.length && { type: 'separator' },
      !!server && badgeMenu(server, u, () => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] })),
      manageable &&
        server?.role === 'owner' && {
          label: targetRole === 'admin' ? 'Make member' : 'Make admin',
          icon: <Shield size={16} />,
          onSelect: () => void memberAction(u.id, targetRole === 'admin' ? 'member' : 'admin'),
        },
      manageable && {
        label: 'Remove from server',
        icon: <LogOut size={16} />,
        danger: true,
        onSelect: () => void memberAction(u.id, 'remove'),
      },
      // 0.62 (#4): mute them for a while (no posting or talking here).
      manageable &&
        targetRole === 'member' &&
        !!server &&
        timeoutItem(server, u, () => void queryClient.invalidateQueries({ queryKey: ['bootstrap'] })),
      manageable && { label: 'Ban', icon: <Ban size={16} />, danger: true, onSelect: () => setBanTarget(u) },
    ];
  };
  // 0.59 (#7): nicknames in this server or chat.
  const memberNicknames = server?.nicknames ?? conversation?.nicknames ?? {};
  // 0.78 (accessibility): the menu button sits beside the row, not inside it — a button can't hold another button.
  const memberRow = (u: User, isOnline: boolean) => (
    <div
      key={u.id}
      className="member-row-wrap"
      onContextMenu={(event) => openContextMenu(event, memberContextMenu(u))}
    >
      {memberRowButton(u, isOnline)}
      {memberMenu(u)}
    </div>
  );
  const memberRowButton = (u: User, isOnline: boolean) => (
    <div
      className={`member-row${isOnline ? '' : ' offline-member'}`}
      role="button"
      tabIndex={0}
      aria-label={`View profile for ${(!u.realName && memberNicknames[u.id]) || u.displayName}`}
      onClick={(event) => {
        if ((event.target as HTMLElement).closest('.member-menu')) return;
        openProfile(u);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          openProfile(u);
        }
      }}
    >
      <Avatar user={u} size="small" presence={presenceOf(u, presence, data.me.id)} />
      <div>
        <strong
          title={
            u.realName
              ? `${u.realName} (your nickname for them: ${u.displayName})`
              : memberNicknames[u.id]
                ? `${u.displayName} (nickname here: ${memberNicknames[u.id]})`
                : undefined
          }
        >
          <span style={roleColorStyle(nameColor(server?.roles ?? [], u.id))}>
            {(!u.realName && memberNicknames[u.id]) || u.displayName}
          </span>
          {/* 0.40: the server or group owner, visible at a glance. */}
          {u.id === ownerId && (
            <Crown size={13} className="owner-crown" role="img" aria-label="Owner">
              <title>Owner</title>
            </Crown>
          )}
        </strong>
        {/* 0.65 (Day 1): badges on the second line, so the name keeps its room. */}
        <small className="member-handle">
          @{u.username}
          <NameBadges user={u} />
        </small>
        {/* 0.57 (#1): the game they're playing comes first. 0.58: nothing while they're offline. */}
        {isOnline && u.playing && (
          <small className="member-activity member-playing" title={playingText(u)}>
            <Gamepad2 size={11} aria-hidden="true" /> Playing{' '}
            <strong className="activity-game">{u.playing.name}</strong>
          </small>
        )}
        {/* 0.62 (#5) */}
        {isOnline && !u.playing && u.listening && (
          <small className="member-activity member-playing" title={playingText(u)}>
            <Music size={11} aria-hidden="true" /> Listening to{' '}
            <strong className="activity-game">{u.listening.title}</strong>
          </small>
        )}
        {!u.playing && activityLine(u, presenceOf(u, presence, data.me.id)) && (
          <small className="member-activity" title={u.activityText}>
            {u.activityText}
          </small>
        )}
        {memberRoleLabels(u.id)}
      </div>
    </div>
  );
  const memberRoleLabels = (memberId: string) => {
    const membership = membersQuery.data?.find((member) => member.user.id === memberId);
    if (!server || !membership) return null;
    const customRoles = server.roles
      .filter((role) => membership.roleIds.includes(role.id))
      .sort((first, second) => first.position - second.position || first.name.localeCompare(second.name));
    return (
      <div className="member-role-list" role="group" aria-label={`Roles for ${membership.user.displayName}`}>
        <small className="role-label">{membership.role}</small>
        {customRoles.map((role) => (
          <small key={role.id} className="role-label custom-role-label" title={role.name}>
            {role.name}
          </small>
        ))}
      </div>
    );
  };
  return (
    <aside aria-label="Conversation details" className="details-sidebar" style={{ width, flexBasis: width }}>
      <div
        className="resize-grip"
        title="Drag to resize details"
        role="separator"
        aria-label="Resize details"
        aria-orientation="vertical"
        aria-valuemin={185}
        aria-valuemax={380}
        aria-valuenow={width}
        tabIndex={0}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 30 : 10;
          if (event.key === 'ArrowLeft') setWidth((current) => Math.min(380, current + step));
          else if (event.key === 'ArrowRight') setWidth((current) => Math.max(185, current - step));
          else if (event.key === 'Home') setWidth(185);
          else if (event.key === 'End') setWidth(380);
          else return;
          event.preventDefault();
        }}
        onPointerDown={(event) => {
          const startX = event.clientX,
            startWidth = width;
          const move = (movement: PointerEvent) =>
            setWidth(Math.min(380, Math.max(185, startWidth + startX - movement.clientX)));
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
        }}
      />
      <div
        className="details-tabs"
        role="tablist"
        aria-label="Conversation details"
        onKeyDown={(event) => {
          const current = tabs.indexOf(tab);
          const next =
            event.key === 'ArrowRight'
              ? (current + 1) % tabs.length
              : event.key === 'ArrowLeft'
                ? (current - 1 + tabs.length) % tabs.length
                : event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabs.length - 1
                    : -1;
          if (next < 0) return;
          event.preventDefault();
          setTab(tabs[next]);
          event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
        }}
      >
        <Button
          id={`${tabGroupId}-members`}
          role="tab"
          aria-controls={`${tabGroupId}-panel`}
          aria-selected={tab === 'members'}
          tabIndex={tab === 'members' ? 0 : -1}
          className={tab === 'members' ? 'active' : ''}
          onClick={() => setTab('members')}
        >
          <Users size={16} /> Members
        </Button>
        <Button
          id={`${tabGroupId}-activity`}
          role="tab"
          aria-controls={`${tabGroupId}-panel`}
          aria-selected={tab === 'activity'}
          tabIndex={tab === 'activity' ? 0 : -1}
          className={tab === 'activity' ? 'active' : ''}
          onClick={() => setTab('activity')}
        >
          <Clock3 size={16} /> Activity
        </Button>
      </div>
      {tab === 'members' && (
        <div
          className="details-scroll"
          id={`${tabGroupId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabGroupId}-members`}
        >
          {/* 0.81 (Day 1, gap day): "Show members separately" roles get their own section, like Discord. */}
          {memberSections(online, offline, server?.roles ?? []).map((section) => (
            <Fragment key={section.key}>
              <p className="section-heading standalone">
                {section.label} — {section.users.length}
              </p>
              {section.users.map((u) => memberRow(u, section.online))}
            </Fragment>
          ))}
          {!members.length && <p className="sidebar-hint">No members to show.</p>}
        </div>
      )}
      {tab === 'activity' && (
        <div
          className="details-scroll details-history"
          ref={activityQuery.rootRef}
          id={`${tabGroupId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabGroupId}-activity`}
        >
          {!supportsHistory ? (
            <p className="sidebar-hint">Message activity is available in text channels and conversations.</p>
          ) : (
            <>
              <p className="sidebar-hint activity-intro">
                Pings, calls and polls in this {selection.type === 'channel' ? 'channel' : 'conversation'},
                newest first.
              </p>
              {activityQuery.isRefetching && (
                <p className="sidebar-hint" role="status">
                  Updating loaded activity…
                </p>
              )}
              {activityQuery.refreshError && (
                <div className="inline-error" role="alert">
                  Could not refresh activity.
                  <Button onClick={() => void activityQuery.refetch()}>Retry</Button>
                </div>
              )}
              {activityQuery.isPending && <LoadingSpot label="Loading activity" compact />}
              {activityQuery.isError && (
                <div className="details-error" role="alert">
                  <p>Could not load activity.</p>
                  <Button onClick={() => void activityQuery.refetch()}>Retry</Button>
                </div>
              )}
              {activity.map((message) => (
                <details key={message.id} data-feed-item={message.id} className="activity-card">
                  <summary>
                    <span className="activity-meta">
                      <span className="activity-kind" data-kind={activityKind(message)}>
                        {activityKind(message)}
                      </span>
                      <strong>{authorName(message)}</strong>
                      <time title={new Date(message.createdAt).toLocaleString()}>
                        {date(message.createdAt)}
                      </time>
                    </span>
                    <span className="activity-preview">
                      {message.kind === 'call' && message.call
                        ? message.call.endedAt === null
                          ? `${message.call.video ? 'Video call' : 'Call'} in progress`
                          : `${message.call.video ? 'Video call' : 'Call'}${message.call.durationMs ? ` · ${Math.max(1, Math.round(message.call.durationMs / 60_000))} min` : ' · missed'}`
                        : spoilerSafePreview(parsePoll(message.body)?.title ?? message.body, 100) ||
                          (message.attachments.length
                            ? `${message.attachments.length} shared ${message.attachments.length === 1 ? 'file' : 'files'}`
                            : 'Message')}
                    </span>
                    {(message.threadRootId || message.editedAt || message.pinned) && (
                      <span className="activity-flags">
                        {[
                          message.threadRootId && 'Thread reply',
                          message.editedAt && 'Edited',
                          message.pinned && 'Pinned',
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    )}
                  </summary>
                  <div className="activity-detail">
                    {!!message.body && (
                      <div className="markdown-body">
                        <SafeMarkdown>{message.body}</SafeMarkdown>
                      </div>
                    )}
                    {message.attachments.map((attachment) => (
                      <FileLink key={attachment.id} file={attachment}>
                        <Paperclip size={13} /> {attachment.name}
                      </FileLink>
                    ))}
                  </div>
                </details>
              ))}
              {activityQuery.isSuccess && !activity.length && (
                <p className="sidebar-hint">Pings, calls and polls in this chat show up here.</p>
              )}
              {activityQuery.hasNextPage && (
                <Button
                  className="details-load-more"
                  disabled={activityQuery.isFetchingNextPage}
                  onClick={() => void activityQuery.fetchNextPage()}
                >
                  {activityQuery.isFetchingNextPage ? 'Loading older activity…' : 'Load older activity'}
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {selection.type === 'conversation' && (
        <div className="details-footer">
          <Button
            onClick={() => void setConversationMuted(queryClient, selection.id, !conversation?.muted, notify)}
          >
            {conversation?.muted ? <BellOff size={16} /> : <Bell size={16} />}{' '}
            {conversation?.muted ? 'Unmute conversation' : 'Mute conversation'}
          </Button>
          {other && (
            <Button
              onClick={() => {
                const blocked = !!blocksQuery.data?.includes(other.id);
                void setUserBlocked(
                  queryClient,
                  other.id,
                  !blocked,
                  notify,
                  blocked ? 'User unblocked' : 'User blocked',
                  () => requestRefresh(['call-history']),
                );
              }}
            >
              <Shield size={16} />
              {blocksQuery.data?.includes(other.id) ? 'Unblock user' : 'Block user'}
            </Button>
          )}
        </div>
      )}
      {server && banTarget && (
        <BanMemberDialog
          server={server}
          user={banTarget}
          lengthSupported={!!data.features?.includes('ban-length')}
          onClose={() => setBanTarget(null)}
          onChanged={() => {
            void queryClient.invalidateQueries({ queryKey: ['members', server.id] });
          }}
          notify={notify}
        />
      )}
    </aside>
  );
}
