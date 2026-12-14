// 0.78 (Day 2 item 14): split out of Workspace.tsx — the thread panel and the Forward dialog.
import {
  historySuffix,
  unchangedEdit,
  type MessageActionOptions,
  confirmDeleteMessage,
  ReactionDialog,
} from './shared';
import { MessageRow } from './messageCard';
import { PendingCard, Composer } from './composer';
import {
  type Message,
  type User,
  type Channel,
  type ServerFilter,
  type MentionRef,
  type Bootstrap,
} from '../../shared/types';
import { type Selection } from '../store';
import { useQueryClient, useInfiniteQuery } from '@tanstack/react-query';
import { useState, useRef, useContext, useMemo, useEffect } from 'react';
import {
  type PendingMessage,
  cachedMessages,
  cacheMessages,
  pendingThreadMessages,
  type PendingAttachment,
  type PendingSavedMedia,
  queueMessage,
  flushQueue,
  retryMessage,
  discardMessage,
} from '../offline';
import {
  LiveRefreshContext,
  useLiveMessageHistory,
  type HistoryCursor,
  type HistoryWindow,
} from '../liveHistory';
import { api, ApiError, remove } from '../api';
import { editMessage, sendTo } from '../e2ee';
import { togglePin } from '../optimistic';
import { MessageSquare, X, AlertCircle, Search, Hash, MessageCircle } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { LoadingSpot } from '../OrbitBrand';
import { Button } from '../ui/button';
import { forwardFiles } from '../e2eeFiles';
import { Modal } from '../ui/Modal';
import { Input } from '../ui/input';

export function ThreadPanel({
  rootId,
  fallbackRoot,
  selection,
  me,
  users,
  mentionUsers,
  channels,
  onSelectChannel,
  queueVersion,
  canSend,
  onQueueChange,
  onForward,
  canModerate,
  filter,
  onClose,
  acknowledgeDelivered,
  markRead,
  notify,
  notificationTargetId,
  onClearNotificationTarget,
}: {
  rootId: string;
  fallbackRoot: Message;
  selection: NonNullable<Selection>;
  me: User;
  users: User[];
  mentionUsers: User[];
  channels: Channel[];
  onSelectChannel: (channelId: string) => void;
  queueVersion: number;
  canSend: boolean;
  onQueueChange: () => void;
  onForward: (message: Message) => void;
  canModerate: boolean;
  /** 0.76: the server's word and link filter (left out for owners and admins). */
  filter?: ServerFilter;
  onClose: () => void;
  acknowledgeDelivered: (messages: Message[]) => void;
  markRead: (message: Message) => void;
  notify: (text: string) => void;
  notificationTargetId: string | null;
  onClearNotificationTarget: () => void;
}) {
  const queryClient = useQueryClient();
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [reacting, setReacting] = useState<Message | null>(null);
  const [pending, setPending] = useState<PendingMessage[]>([]);
  const threadScrollRef = useRef<HTMLDivElement>(null);
  const jumpedToReplyRef = useRef<string | null>(null);
  const requestRefresh = useContext(LiveRefreshContext);
  const liveHistory = useLiveMessageHistory(
    ['threads', rootId, notificationTargetId ?? 'latest'],
    `/threads/${rootId}/live`,
    me.id,
    !notificationTargetId,
    selection.type === 'conversation' ? 4 : 0,
  );
  const threadQuery = useInfiniteQuery({
    meta: liveHistory.meta,
    staleTime: Infinity,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryKey: ['threads', rootId, notificationTargetId ?? 'latest'],
    initialPageParam: notificationTargetId
      ? ({ kind: 'around', id: notificationTargetId } as HistoryCursor)
      : ({ kind: 'latest' } as HistoryCursor),
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await api<HistoryWindow & { root: Message }>(`/threads/${rootId}${historySuffix(pageParam)}`, {
          signal,
          headers: { 'X-Nexus-Account': me.id },
        });
      } catch (error) {
        if (
          error instanceof ApiError &&
          error.status === 0 &&
          ['latest', 'around'].includes(pageParam.kind)
        ) {
          const saved = await cachedMessages(me.id, 'thread', rootId);
          return {
            root: saved[0] ?? fallbackRoot,
            messages: saved.slice(1),
            hasMoreBefore: false,
            hasMoreAfter: false,
            offline: true,
          };
        }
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
  const root = threadQuery.data?.pages[0]?.root ?? fallbackRoot;
  const replies = useMemo(
    () => threadQuery.data?.pages.flatMap((page) => page.messages) ?? [],
    [threadQuery.data],
  );
  const notificationReplyLoaded =
    !!notificationTargetId && replies.some((reply) => reply.id === notificationTargetId);
  useEffect(() => {
    if (
      notificationTargetId &&
      threadQuery.error instanceof ApiError &&
      [400, 401, 403, 404].includes(threadQuery.error.status)
    )
      onClearNotificationTarget();
  }, [notificationTargetId, threadQuery.error, onClearNotificationTarget]);
  useEffect(() => {
    if (!notificationTargetId || !notificationReplyLoaded) {
      if (!notificationTargetId) jumpedToReplyRef.current = null;
      return;
    }
    if (jumpedToReplyRef.current === notificationTargetId) return;
    const frame = requestAnimationFrame(() => {
      const row = [
        ...(threadScrollRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? []),
      ].find((element) => element.dataset.messageId === notificationTargetId);
      row?.scrollIntoView({ block: 'center' });
      if (row) jumpedToReplyRef.current = notificationTargetId;
    });
    return () => cancelAnimationFrame(frame);
  }, [notificationTargetId, notificationReplyLoaded]);
  const cachedPages = useRef(new WeakSet<HistoryWindow>());
  useEffect(() => {
    for (const page of threadQuery.data?.pages ?? []) {
      if (page.offline || cachedPages.current.has(page)) continue;
      cachedPages.current.add(page);
      const rows = [page.root, ...(page.cacheRows ?? page.messages)];
      void cacheMessages(
        me.id,
        'thread',
        rootId,
        rows,
        page.observedRevision ?? page.revision,
        page.cacheForce,
      ).catch(() => {});
    }
  }, [threadQuery.data, me.id, rootId]);
  const serverFetchedIds = useMemo(
    () =>
      new Set(
        threadQuery.data?.pages
          .filter((page) => !page.offline)
          .flatMap((page) => [page.root.id, ...page.messages.map((message) => message.id)]) ?? [],
      ),
    [threadQuery.data],
  );
  useEffect(() => {
    if (!threadQuery.data || selection.type !== 'conversation') return;
    acknowledgeDelivered(
      threadQuery.data.pages
        .filter((page) => !page.offline)
        .flatMap((page) => [page.root, ...(page.cacheRows ?? page.messages)]),
    );
  }, [threadQuery.data, selection.type, acknowledgeDelivered]);
  useEffect(() => {
    void pendingThreadMessages(me.id, rootId).then(setPending);
  }, [me.id, rootId, queueVersion]);

  const refresh = () => {
    requestRefresh(['threads', rootId]);
    requestRefresh(['messages', selection.type, selection.id]);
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
      if (unchangedEdit(editing, body, mentionRefs))
        return setEditing((current) => (current?.id === editing.id ? null : current));
      await editMessage(editing, body, mentionRefs);
      setEditing((current) => (current?.id === editing.id ? null : current));
      refresh();
      return;
    }
    await queueMessage({
      clientNonce: crypto.randomUUID(),
      userId: me.id,
      scopeType: selection.type,
      scopeId: selection.id,
      threadRootId: rootId,
      body,
      mentionRefs,
      replyTo: replyTo?.id ?? (root.deletedAt ? null : rootId),
      // 0.81: "@ Off" only on a reply chosen here (a thread reply always tells the post's author).
      ...(replyTo && !replyPing ? { replyPing: false as const } : {}),
      attachmentIds,
      attachmentFiles,
      savedMedia,
      createdLocal: Date.now(),
      state: 'queued',
    });
    setReplyTo((current) => (current?.id === replyTo?.id ? null : current));
    if (notificationTargetId) onClearNotificationTarget();
    onQueueChange();
    void flushQueue(me.id, () => {
      onQueueChange();
      refresh();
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
      refresh();
      if (type === 'delete')
        void queryClient.invalidateQueries({ queryKey: ['pins', selection.type, selection.id] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Action failed');
    }
  }
  return (
    <aside className="thread-panel" aria-label="Thread">
      <header className="thread-header">
        <MessageSquare size={19} />
        <strong>Thread</strong>
        <IconButton title="Close thread" onClick={onClose}>
          <X size={18} />
        </IconButton>
      </header>
      <div className="thread-scroll" ref={threadScrollRef}>
        <div className="thread-section-heading">Original message</div>
        <MessageRow
          message={root}
          showDate={false}
          me={me}
          users={users}
          onSelectChannel={onSelectChannel}
          onReply={() => setReplyTo(root)}
          onEdit={() => setEditing(root)}
          onForward={() => onForward(root)}
          onAction={(type, options) => void action(root, type, options)}
          canModerate={canModerate}
          onVisible={serverFetchedIds.has(root.id) ? () => markRead(root) : undefined}
        />
        <div className="thread-section-heading thread-replies-heading">
          <span>
            {root.threadReplyCount} {root.threadReplyCount === 1 ? 'reply' : 'replies'}
          </span>
        </div>
        {threadQuery.data?.pages.some((page) => page.offline) && (
          <p className="thread-notice">Host unavailable. Showing saved replies only.</p>
        )}
        {threadQuery.isPending && <LoadingSpot label="Loading replies" compact />}
        {(threadQuery.error || liveHistory.error) && (
          <div className="message-error">
            <AlertCircle size={18} />
            {(threadQuery.error ?? liveHistory.error)?.message}
            <Button
              onClick={() =>
                threadQuery.isFetchPreviousPageError
                  ? void threadQuery.fetchPreviousPage()
                  : threadQuery.isFetchNextPageError
                    ? void threadQuery.fetchNextPage()
                    : !threadQuery.data
                      ? void threadQuery.refetch()
                      : liveHistory.retry()
              }
            >
              Retry
            </Button>
          </div>
        )}
        {notificationTargetId && !notificationReplyLoaded && !threadQuery.isPending && (
          <p className="thread-notice" role="status">
            {threadQuery.data?.pages.some((page) => page.offline)
              ? 'Host unavailable. This reply is not in the local cache.'
              : 'This reply is no longer available.'}
          </p>
        )}
        {threadQuery.hasPreviousPage && (
          <Button
            className="thread-load-more"
            disabled={threadQuery.isFetchingPreviousPage}
            onClick={() => void threadQuery.fetchPreviousPage()}
          >
            {threadQuery.isFetchingPreviousPage ? 'Loading…' : 'Load older replies'}
          </Button>
        )}
        {replies.map((message, index) => (
          <MessageRow
            key={message.id}
            message={message}
            previous={replies[index - 1]}
            me={me}
            users={users}
            onSelectChannel={onSelectChannel}
            onReply={() => setReplyTo(message)}
            onEdit={() => setEditing(message)}
            onForward={() => onForward(message)}
            onAction={(type, options) => void action(message, type, options)}
            canModerate={canModerate}
            onVisible={serverFetchedIds.has(message.id) ? () => markRead(message) : undefined}
            isNotificationTarget={notificationTargetId === message.id}
          />
        ))}
        {threadQuery.hasNextPage && (
          <Button
            className="thread-load-more"
            disabled={threadQuery.isFetchingNextPage}
            onClick={() => void threadQuery.fetchNextPage()}
          >
            {threadQuery.isFetchingNextPage ? 'Loading…' : 'Load newer replies'}
          </Button>
        )}
        {!notificationTargetId &&
          pending.map((message) => (
            <PendingCard
              key={message.clientNonce}
              pending={message}
              me={me}
              onRetry={async () => {
                await retryMessage(message.clientNonce);
                onQueueChange();
                void flushQueue(me.id, () => {
                  onQueueChange();
                  refresh();
                });
              }}
              onDiscard={async () => {
                await discardMessage(message.clientNonce);
                onQueueChange();
              }}
            />
          ))}
      </div>
      {canSend ? (
        <Composer
          selection={selection}
          draftScope={{ type: 'thread', id: rootId }}
          userId={me.id}
          users={mentionUsers}
          channels={channels}
          replyTo={replyTo}
          editing={editing}
          filter={filter}
          placeholder="Reply in thread"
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
            const last = [...replies]
              .reverse()
              .find((message) => message.author.id === me.id && !message.deletedAt && !!message.body.trim());
            if (last) setEditing(last);
          }}
          notify={notify}
        />
      ) : (
        <p className="permission-notice">You do not have permission to reply in this channel.</p>
      )}
      <ReactionDialog
        message={reacting}
        userId={me.id}
        onClose={() => setReacting(null)}
        onUpdated={refresh}
      />
    </aside>
  );
}

export function ForwardDialog({
  message,
  onClose,
  data,
  notify,
}: {
  message: Message | null;
  onClose: () => void;
  data: Bootstrap;
  notify: (text: string) => void;
}) {
  const targets = [
    ...data.conversations
      .filter((c) => !c.request)
      .map((c) => ({
        id: c.id,
        type: 'conversation' as const,
        name:
          c.name ||
          c.members
            .filter((u) => u.id !== data.me.id)
            .map((u) => u.displayName)
            .join(', '),
      })),
    ...data.servers.flatMap((s) =>
      s.channels
        .filter((c) => c.type === 'text')
        .map((c) => ({ id: c.id, type: 'channel' as const, name: `# ${c.name} · ${s.name}` })),
    ),
  ];
  const [query, setQuery] = useState('');
  async function forward(target: (typeof targets)[number]) {
    if (!message) return;
    // 0.68: an encrypted message this device can't open has nothing to forward yet.
    if (message.sealed && message.sealed !== 'ok') return notify('Unlock this message before forwarding it.');
    try {
      // 0.68.1: files go along sealed into an encrypted chat; between encrypted and readable chats this device
      // sends its own copy (opened, or sealed).
      const files = await forwardFiles(message, target);
      await sendTo(
        { type: target.type, id: target.id },
        {
          body: message.body,
          forwardedFrom: message.id,
          clientNonce: crypto.randomUUID(),
          ...files,
        },
      );
      notify(`Forwarded to ${target.name}`);
      onClose();
      setQuery('');
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Forward failed');
    }
  }
  return (
    <Modal
      open={!!message}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Forward message"
    >
      <div className="search-modal">
        <p className="modal-copy">Choose where to forward this message. Its attachments will be included.</p>
        <div className="search-field">
          <Search size={18} aria-hidden="true" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find a channel or conversation"
            aria-label="Find a channel or conversation"
          />
        </div>
        <div className="search-results">
          {targets
            .filter((t) => t.name.toLowerCase().includes(query.toLowerCase()))
            .map((target) => (
              <Button key={target.id} onClick={() => void forward(target)}>
                {target.type === 'channel' ? <Hash size={17} /> : <MessageCircle size={17} />}
                <span>{target.name}</span>
              </Button>
            ))}
        </div>
      </div>
    </Modal>
  );
}
