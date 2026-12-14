// 0.59 (#1, #2, #6, #21): forum channels (every post has its own thread), a list of a chat's threads,
// "Got it" on announcements, and the channel settings for forums, announcements, read-only and slow mode.
import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { CheckCheck, Megaphone, MessageSquare, MessagesSquare, Search, Timer } from 'lucide-react';
import type { Channel, ForumPost, Message, ThreadSummary, User } from '../shared/types';
import { api, post, put } from './api';
import { AuthorAvatar } from './bots';
import type { PendingMessage } from './offline';
import { openMenuAt } from './overlays';
import { spoilerSafePreview } from './SafeMarkdown';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Select } from './pickers';

export const SLOW_MODE_CHOICES = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 21600];
export function slowModeLabel(seconds: number) {
  if (!seconds) return 'Off';
  if (seconds < 60) return `${seconds} seconds`;
  if (seconds < 3600) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`;
  return `${seconds / 3600} hour${seconds === 3600 ? '' : 's'}`;
}
/** "12 s", "4 min", "2 h" — how long until slow mode lets you post again. */
export function waitLabel(ms: number) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)} min`;
  return `${Math.ceil(seconds / 3600)} h`;
}
/** Slow mode: when you may post again in each channel (kept while you look at other chats). */
export const slowModeUntil = new Map<string, number>();

const dayTime = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
/** "just now", "5 min ago", "3 h ago", or a date. */
export function activeAgo(at: number, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return dayTime.format(at);
}
/** A post's title: the one it was given, or its first line. */
export function postTitle(message: Message) {
  return (
    message.title?.trim() ||
    spoilerSafePreview(message.body.split('\n')[0] ?? '', 90) ||
    (message.attachments.length ? 'Shared files' : 'Untitled post')
  );
}

/** Channel settings → the channel's kind, read-only and slow mode (0.59 hosts). */
export function ChannelModeSettings({
  channel,
  onChanged,
  notify,
}: {
  channel: Channel;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  // What the host has now (the dialog's channel is a snapshot, so this follows our own saves).
  const [saved, setSaved] = useState(() => ({
    kind: channel.forum ? 'forum' : channel.announcement ? 'announcement' : 'chat',
    readOnly: !!channel.readOnly,
    slowMode: channel.slowMode ?? 0,
  }));
  const [kind, setKind] = useState(saved.kind);
  const [readOnly, setReadOnly] = useState(saved.readOnly);
  const [slowMode, setSlowMode] = useState(saved.slowMode);
  const [busy, setBusy] = useState(false);
  const changed = kind !== saved.kind || readOnly !== saved.readOnly || slowMode !== saved.slowMode;
  async function save() {
    setBusy(true);
    try {
      await put(`/channels/${channel.id}/mode`, {
        forum: kind === 'forum',
        announcement: kind === 'announcement',
        readOnly,
        slowMode,
      });
      setSaved({ kind, readOnly, slowMode });
      onChanged();
      notify('Channel rules saved');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not save the channel rules');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="channel-modes" aria-label="Channel kind and rules">
      <h4>Kind of channel</h4>
      <div className="channel-mode-choices" role="radiogroup" aria-label="Kind of channel">
        {(
          [
            ['chat', MessageSquare, 'Chat', 'Messages one after another.'],
            [
              'forum',
              MessagesSquare,
              'Forum',
              'Every post gets a title and its own thread — keeps busy topics tidy.',
            ],
            [
              'announcement',
              Megaphone,
              'Announcements',
              'Only owners and admins post; everyone can press “Got it”.',
            ],
          ] as const
        ).map(([value, Icon, label, help]) => (
          <label key={value} className="channel-mode-choice" data-active={kind === value || undefined}>
            <input
              type="radio"
              name={`mode-${channel.id}`}
              checked={kind === value}
              onChange={() => setKind(value)}
            />
            <Icon size={18} aria-hidden="true" />
            <span>
              <strong>{label}</strong>
              <small>{help}</small>
            </span>
          </label>
        ))}
      </div>
      <label className="private-channel-choice">
        <input type="checkbox" checked={readOnly} onChange={(event) => setReadOnly(event.target.checked)} />
        <span>
          Read-only
          <small>Only owners and admins can post. Everyone can still read and react.</small>
        </span>
      </label>
      <label className="field">
        <span>SLOW MODE</span>
        <Select value={slowMode} onChange={(event) => setSlowMode(Number(event.target.value))}>
          {SLOW_MODE_CHOICES.map((seconds) => (
            <option key={seconds} value={seconds}>
              {seconds ? `One message every ${slowModeLabel(seconds)}` : 'Off'}
            </option>
          ))}
        </Select>
      </label>
      <p className="settings-help">Owners and admins never wait in slow mode.</p>
      <Button
        className="primary-button"
        type="button"
        disabled={busy || !changed}
        onClick={() => void save()}
      >
        {busy ? 'Saving…' : 'Save channel rules'}
      </Button>
    </section>
  );
}

type PostPage = { items: ForumPost[]; hasMore: boolean };

/** A forum channel: its posts, newest activity first. Opening one shows its thread. */
export function ForumView({
  channel,
  me,
  users,
  pending,
  openPostId,
  onOpen,
  onRetry,
  onDiscard,
}: {
  channel: Channel;
  me: User;
  users: User[];
  pending: PendingMessage[];
  openPostId: string | null;
  onOpen: (message: Message) => void;
  onRetry: (pending: PendingMessage) => void;
  onDiscard: (pending: PendingMessage) => void;
}) {
  const [filter, setFilter] = useState('');
  const posts = useInfiniteQuery({
    queryKey: ['messages', 'channel', channel.id, 'forum'],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      api<PostPage>(`/channels/${channel.id}/posts?offset=${pageParam}&limit=30`, { signal }),
    getNextPageParam: (last, all) =>
      last.hasMore ? all.reduce((count, page) => count + page.items.length, 0) : undefined,
  });
  const items = useMemo(() => {
    const seen = new Set<string>();
    return (posts.data?.pages.flatMap((page) => page.items) ?? []).filter((item) =>
      seen.has(item.message.id) ? false : (seen.add(item.message.id), true),
    );
  }, [posts.data]);
  const term = filter.trim().toLowerCase();
  const shown = term
    ? items.filter(
        (item) =>
          postTitle(item.message).toLowerCase().includes(term) ||
          item.message.body.toLowerCase().includes(term),
      )
    : items;
  const authorOf = (message: Message) =>
    users.find((user) => user.id === message.author.id) ?? message.author;
  return (
    <div className="forum-view" aria-label={`Posts in ${channel.name}`}>
      <div className="forum-head">
        <MessagesSquare size={18} aria-hidden="true" />
        <strong>Posts</strong>
        <label className="forum-filter">
          <Search size={14} aria-hidden="true" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find a post"
            aria-label="Find a post"
          />
        </label>
      </div>
      <div className="forum-list">
        {pending
          .filter((item) => !item.threadRootId)
          .map((item) => (
            <div
              key={item.clientNonce}
              className="forum-post forum-post-pending"
              data-failed={item.state === 'failed' || undefined}
            >
              <Avatar user={me} size="small" />
              <div className="forum-post-body">
                <strong className="forum-post-title">{item.title || 'New post'}</strong>
                <small>{item.state === 'failed' ? (item.error ?? 'Could not post') : 'Posting…'}</small>
              </div>
              {item.state === 'failed' && (
                <span className="forum-post-actions">
                  <Button onClick={() => onRetry(item)}>Retry</Button>
                  <Button onClick={() => onDiscard(item)}>Discard</Button>
                </span>
              )}
            </div>
          ))}
        {posts.isPending && <p className="forum-empty">Loading posts…</p>}
        {posts.isError && (
          <p className="forum-empty" role="alert">
            Could not load the posts. <Button onClick={() => void posts.refetch()}>Retry</Button>
          </p>
        )}
        {shown.map(({ message, replyCount, lastActivityAt }) => {
          const author = authorOf(message);
          const preview = spoilerSafePreview(
            message.title ? message.body : message.body.split('\n').slice(1).join(' '),
            160,
          );
          return (
            <button
              key={message.id}
              type="button"
              className="forum-post"
              data-open={openPostId === message.id || undefined}
              onClick={() => onOpen(message)}
            >
              <AuthorAvatar item={{ author, bot: message.bot }} size="small" />
              <span className="forum-post-body">
                <strong className="forum-post-title">{postTitle(message)}</strong>
                {preview && <span className="forum-post-preview">{preview}</span>}
                <small>
                  {message.bot?.name ?? author.displayName} · <MessageSquare size={12} aria-hidden="true" />{' '}
                  {replyCount} {replyCount === 1 ? 'reply' : 'replies'} · active {activeAgo(lastActivityAt)}
                </small>
              </span>
            </button>
          );
        })}
        {posts.isSuccess && !shown.length && (
          <div className="forum-empty">
            <MessagesSquare size={28} aria-hidden="true" />
            <p>
              {term
                ? 'No post matches that.'
                : 'No posts yet. Give yours a title below and start the first one.'}
            </p>
          </div>
        )}
        {posts.hasNextPage && (
          <Button
            className="details-load-more"
            disabled={posts.isFetchingNextPage}
            onClick={() => void posts.fetchNextPage()}
          >
            {posts.isFetchingNextPage ? 'Loading…' : 'Load older posts'}
          </Button>
        )}
      </div>
    </div>
  );
}

/** The header's Threads panel: every thread in this chat, newest reply first. */
export function ThreadList({
  selection,
  users,
  onOpen,
}: {
  selection: { type: 'channel' | 'conversation'; id: string };
  users: User[];
  onOpen: (root: Message) => void;
}) {
  const threads = useQuery({
    queryKey: ['messages', selection.type, selection.id, 'threads-list'],
    queryFn: () => api<ThreadSummary[]>(`/messages/${selection.type}/${selection.id}/threads`),
  });
  return (
    <div className="header-panel-scroll">
      {threads.isPending && <p className="forum-empty">Loading threads…</p>}
      {threads.isError && (
        <div className="details-error">
          <p>Could not load the threads (this needs the 0.59 server update).</p>
          <Button onClick={() => void threads.refetch()}>Retry</Button>
        </div>
      )}
      {threads.data?.map(({ root, replyCount, lastReplyAt }) => {
        const author = users.find((user) => user.id === root.author.id) ?? root.author;
        return (
          <button key={root.id} type="button" className="thread-list-item" onClick={() => onOpen(root)}>
            <AuthorAvatar item={{ author, bot: root.bot }} size="small" />
            <span className="forum-post-body">
              <strong className="forum-post-title">{postTitle(root)}</strong>
              <small>
                {root.bot?.name ?? author.displayName} · {replyCount} {replyCount === 1 ? 'reply' : 'replies'}{' '}
                · last {activeAgo(lastReplyAt)}
              </small>
            </span>
          </button>
        );
      })}
      {threads.isSuccess && !threads.data.length && (
        <div className="header-panel-empty">
          <MessagesSquare size={26} aria-hidden="true" />
          <p>No threads yet. Hover a message and choose “Reply in thread” to start one.</p>
        </div>
      )}
    </div>
  );
}

/** "Got it" under an announcement, with who already pressed it. */
export function AckBar({ message, me, users }: { message: Message; me: User; users: User[] }) {
  const acks = message.acks;
  const [optimistic, setOptimistic] = useState<boolean | null>(null);
  useEffect(() => setOptimistic(null), [acks?.mine, acks?.count]);
  if (!acks || message.deletedAt) return null;
  const mine = optimistic ?? acks.mine;
  const count = acks.count + (optimistic === null ? 0 : optimistic === acks.mine ? 0 : optimistic ? 1 : -1);
  const ids =
    optimistic === null
      ? acks.userIds
      : mine
        ? [...new Set([...acks.userIds, me.id])]
        : acks.userIds.filter((id) => id !== me.id);
  const people = ids.map((id) => users.find((user) => user.id === id)).filter((user): user is User => !!user);
  const author = message.author.id === me.id;
  async function toggle() {
    const next = !mine;
    setOptimistic(next);
    try {
      await post(`/messages/${message.id}/ack`, { done: next });
    } catch (error) {
      setOptimistic(null);
      window.dispatchEvent(
        new CustomEvent('nexus:notify', {
          detail: error instanceof Error ? error.message : 'Could not save that',
        }),
      );
    }
  }
  return (
    <div className="ack-bar">
      {!author && (
        <Button
          className={mine ? 'ack-button done' : 'ack-button'}
          aria-pressed={mine}
          onClick={() => void toggle()}
        >
          <CheckCheck size={15} aria-hidden="true" /> {mine ? 'Got it' : 'Got it?'}
        </Button>
      )}
      <button
        type="button"
        className="ack-who"
        disabled={!count}
        onClick={(event) =>
          openMenuAt(event.currentTarget, [
            { type: 'label', label: `${count} ${count === 1 ? 'person has' : 'people have'} got it` },
            ...people.map((user) => ({ label: user.displayName, onSelect: () => undefined })),
          ])
        }
      >
        <span className="ack-faces" aria-hidden="true">
          {people.slice(0, 4).map((user) => (
            <Avatar key={user.id} user={user} size="small" />
          ))}
        </span>
        {count ? `${count} got it` : 'Nobody yet'}
      </button>
    </div>
  );
}

/** The line above the box while slow mode is on. */
export function SlowModeNote({ seconds, until }: { seconds: number; until: number }) {
  const [, tick] = useState(0);
  const waiting = until > Date.now();
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [waiting]);
  return (
    <div className="slow-mode-note" role="status" data-waiting={waiting || undefined}>
      <Timer size={14} aria-hidden="true" />
      {waiting
        ? `Slow mode — you can send again in ${waitLabel(until - Date.now())}`
        : `Slow mode is on: one message every ${slowModeLabel(seconds)}`}
    </div>
  );
}
