import { Button } from './ui/button';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Bell, ChevronRight, Info, PhoneMissed, Video, X } from 'lucide-react';
import type { CallHistoryPage, MissedCallItem, NotificationItem, NotificationPage } from '../shared/types';
import { api, ApiError, post } from './api';
import { usePagedLiveQuery } from './usePagedLiveQuery';
import { spoilerSafePreview } from './SafeMarkdown';
import { clearLocalNotices, removeLocalNotice, useLocalNotices } from './localInbox';
import { LoadingSpot } from './OrbitBrand';

export function NotificationsView({
  connected,
  userId,
  forYou = false,
  onOpen,
  onOpenCall,
}: {
  connected: boolean;
  userId: string;
  /** 0.40 hosts: the inbox only lists mentions, @everyone and replies to you, and can be cleared. */
  forYou?: boolean;
  onOpen: (item: NotificationItem) => void;
  onOpenCall: (item: MissedCallItem) => void;
}) {
  const queryClient = useQueryClient();
  const [view, setView] = useState<'recent' | 'unread' | 'mentions' | 'calls'>('recent');
  const [notice, setNotice] = useState('');
  const queryKey = ['notifications', 'feed', view, forYou];
  const [clearing, setClearing] = useState(false);
  const localNotices = useLocalNotices(userId);
  const feed = usePagedLiveQuery(queryKey, userId, view !== 'calls', (pageParam, signal) => {
    const params = new URLSearchParams();
    if (view === 'unread') params.set('unread', '1');
    if (view === 'mentions') params.set('mentions', '1');
    if (forYou) params.set('forYou', '1');
    if (pageParam) params.set('before', pageParam);
    return api<NotificationPage>(`/notifications?${params}`, {
      signal,
      headers: { 'X-Nexus-Account': userId },
    });
  });
  const callFeed = usePagedLiveQuery(['call-history'], userId, view === 'calls', (pageParam, signal) => {
    const params = new URLSearchParams();
    if (pageParam) params.set('before', pageParam);
    return api<CallHistoryPage>(`/call-history?${params}`, {
      signal,
      headers: { 'X-Nexus-Account': userId },
    });
  });
  const items = feed.data?.pages.flatMap((page) => page.items) ?? [];
  const callItems = callFeed.data?.pages.flatMap((page) => page.items) ?? [];
  const unreadCount = feed.data?.pages[0]?.unreadCount ?? 0;
  async function clearAll() {
    setClearing(true);
    clearLocalNotices(userId);
    if (!forYou) {
      setClearing(false);
      return;
    }
    try {
      await post('/notifications/clear', {});
      await queryClient.resetQueries({ queryKey: ['notifications'] });
      void queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not clear the inbox.');
    } finally {
      setClearing(false);
    }
  }
  async function loadMore() {
    if (view === 'calls') {
      if (!callFeed.hasNextPage || callFeed.isFetchingNextPage) return;
      const result = await callFeed.fetchNextPage();
      if (
        result.isFetchNextPageError &&
        result.error instanceof ApiError &&
        result.error.status === 400 &&
        result.error.message === 'Invalid call history cursor'
      ) {
        setNotice('Call history changed. Showing the newest calls again.');
        await queryClient.resetQueries({ queryKey: ['call-history'], exact: true });
      }
      return;
    }
    if (!feed.hasNextPage || feed.isFetchingNextPage) return;
    const result = await feed.fetchNextPage();
    if (
      result.isFetchNextPageError &&
      result.error instanceof ApiError &&
      result.error.status === 400 &&
      result.error.message === 'Invalid notification cursor'
    ) {
      setNotice('Notifications changed. Showing the newest messages again.');
      await queryClient.resetQueries({ queryKey, exact: true });
    }
  }
  return (
    <section className="notifications-view" aria-label="Notifications">
      <div className="notifications-intro">
        <div className="notifications-intro-icon">
          <Bell size={26} aria-hidden="true" />
        </div>
        <div>
          <h2>Your inbox</h2>
          <p>
            {view === 'calls'
              ? 'Unanswered calls and calls made while you were offline.'
              : forYou
                ? 'Mentions, @everyone and replies to your messages.'
                : 'Recent messages in conversations you can access.'}
          </p>
        </div>
        {view !== 'calls' && ((forYou && items.length > 0) || localNotices.length > 0) && (
          <Button
            className="secondary-button notifications-clear"
            disabled={clearing}
            onClick={() => void clearAll()}
          >
            {clearing ? 'Clearing…' : 'Clear all'}
          </Button>
        )}
        {view !== 'calls' && unreadCount > 0 && (
          <span className="notifications-unread-total">
            {unreadCount} unread
            <span className="visually-hidden">{unreadCount === 1 ? ' message' : ' messages'}</span>
          </span>
        )}
      </div>
      <div className="notifications-filters" role="group" aria-label="Show notifications">
        <Button
          className={view === 'recent' ? 'active' : ''}
          aria-pressed={view === 'recent'}
          onClick={() => {
            setView('recent');
            setNotice('');
          }}
        >
          {view === 'recent' && <FilterPill />}
          <span>Recent</span>
        </Button>
        <Button
          className={view === 'unread' ? 'active' : ''}
          aria-pressed={view === 'unread'}
          onClick={() => {
            setView('unread');
            setNotice('');
          }}
        >
          {view === 'unread' && <FilterPill />}
          <span>Unread</span>
        </Button>
        <Button
          className={view === 'mentions' ? 'active' : ''}
          aria-pressed={view === 'mentions'}
          onClick={() => {
            setView('mentions');
            setNotice('');
          }}
        >
          {view === 'mentions' && <FilterPill />}
          <span>Mentions</span>
        </Button>
        <Button
          className={view === 'calls' ? 'active' : ''}
          aria-pressed={view === 'calls'}
          onClick={() => {
            setView('calls');
            setNotice('');
          }}
        >
          {view === 'calls' && <FilterPill />}
          <span>Calls</span>
        </Button>
      </div>
      {!connected && (
        <p className="notifications-connection" role="status">
          Host disconnected. This list may be out of date.
        </p>
      )}
      {notice && (
        <p className="notifications-connection" role="status">
          {notice}
        </p>
      )}
      <p className="notifications-refresh-progress" role="status">
        {(view === 'calls' ? callFeed.isRefetching : feed.isRefetching) ? 'Updating loaded results…' : ''}
      </p>
      {(view === 'calls' ? callFeed.refreshError : feed.refreshError) && (
        <div className="notifications-error" role="alert">
          <span>Could not refresh this list.</span>
          <Button onClick={() => void (view === 'calls' ? callFeed : feed).refetch()}>Retry</Button>
        </div>
      )}
      <div className="notifications-list" ref={view === 'calls' ? callFeed.rootRef : feed.rootRef}>
        {/* 0.53 (#35): the list fades in again when you switch filters. */}
        <div key={view} className="notifications-view-swap">
          {view === 'calls' ? (
            <>
              {callFeed.isPending && <LoadingSpot label="Loading missed calls" />}
              {callFeed.isError && !callItems.length && (
                <div className="notifications-error" role="alert">
                  <AlertCircle size={18} aria-hidden="true" />
                  <span>Could not load call history.</span>
                  <Button onClick={() => void callFeed.refetch()}>Retry</Button>
                </div>
              )}
              {callItems.map((item) => (
                <Button
                  key={item.invitationId}
                  data-feed-item={item.invitationId}
                  className="notification-card"
                  onClick={() => onOpenCall(item)}
                  aria-label={`Open conversation for ${item.reason === 'offline' ? `${item.video ? 'video' : 'voice'} call made while you were offline` : `missed ${item.video ? 'video' : 'voice'} call`} from ${item.callerName} in ${item.conversationName}`}
                >
                  <PhoneMissed size={19} className="notification-call-icon" aria-hidden="true" />
                  <span className="notification-card-content">
                    <span className="notification-card-top">
                      <strong>{item.callerName}</strong>
                      <time dateTime={new Date(item.sentAt).toISOString()}>
                        {new Date(item.sentAt).toLocaleString()}
                      </time>
                    </span>
                    <span className="notification-card-context">{item.conversationName}</span>
                    <span className="notification-card-preview">
                      {item.video && <Video size={14} aria-hidden="true" />}
                      {item.reason === 'offline'
                        ? `${item.video ? 'Video' : 'Voice'} call while you were offline`
                        : `Missed ${item.video ? 'video' : 'voice'} call`}
                    </span>
                  </span>
                  <ChevronRight size={18} aria-hidden="true" />
                </Button>
              ))}
              {callFeed.isSuccess && !callItems.length && (
                <div className="notifications-empty">
                  <PhoneMissed size={34} aria-hidden="true" />
                  <h2>No missed calls</h2>
                  <p>Unanswered calls and calls made while you were offline will appear here.</p>
                </div>
              )}
              {callFeed.isFetchNextPageError && callItems.length > 0 && (
                <div className="notifications-error" role="alert">
                  <span>Could not load older calls.</span>
                  <Button onClick={() => void loadMore()}>Retry</Button>
                </div>
              )}
              {callFeed.hasNextPage && (
                <Button
                  className="notifications-load-more"
                  disabled={callFeed.isFetchingNextPage}
                  onClick={() => void loadMore()}
                >
                  {callFeed.isFetchingNextPage ? 'Loading older calls…' : 'Load older calls'}
                </Button>
              )}
            </>
          ) : (
            <>
              {view === 'recent' &&
                localNotices.map((item) => (
                  <div key={item.id} className="notification-card local-notice">
                    <Info size={19} className="notification-call-icon" aria-hidden="true" />
                    <span className="notification-card-content">
                      <span className="notification-card-top">
                        <strong>{item.title}</strong>
                        <time dateTime={new Date(item.at).toISOString()}>
                          {new Date(item.at).toLocaleString()}
                        </time>
                      </span>
                      <span className="notification-card-context">Only you can see this</span>
                      <span className="notification-card-preview">{item.body}</span>
                    </span>
                    <Button
                      className="icon-button"
                      aria-label="Dismiss"
                      onClick={() => removeLocalNotice(userId, item.id)}
                    >
                      <X size={16} />
                    </Button>
                  </div>
                ))}
              {feed.isPending && <LoadingSpot label="Loading notifications" />}
              {feed.isError && !items.length && (
                <div className="notifications-error" role="alert">
                  <AlertCircle size={18} aria-hidden="true" />
                  <span>Could not load notifications.</span>
                  <Button onClick={() => void feed.refetch()}>Retry</Button>
                </div>
              )}
              {items.map((item) => {
                const { message } = item;
                // 0.81 (release): a bot's post (stored under the server owner) is the bot's.
                const from = message.bot?.name ?? message.author.displayName;
                const preview =
                  spoilerSafePreview(message.body, 180) ||
                  (message.attachments.length
                    ? `${message.attachments.length} ${message.attachments.length === 1 ? 'attachment' : 'attachments'}`
                    : 'Message');
                return (
                  <Button
                    key={message.id}
                    data-feed-item={message.id}
                    className={`notification-card ${item.unread ? 'unread' : ''}`}
                    onClick={() => onOpen(item)}
                    aria-label={`Open ${item.unread ? 'unread ' : ''}${item.mentioned ? 'mention' : 'message'} from ${from} in ${item.scopeLabel}${item.serverName ? `, ${item.serverName}` : ''}`}
                  >
                    <span className="notification-card-dot" aria-hidden="true" />
                    <span className="notification-card-content">
                      <span className="notification-card-top">
                        <strong>{from}</strong>
                        <time dateTime={new Date(message.createdAt).toISOString()}>
                          {new Date(message.createdAt).toLocaleString()}
                        </time>
                      </span>
                      <span className="notification-card-context">
                        {message.threadRootId ? 'Thread reply in ' : 'In '}
                        {item.scopeLabel}
                        {item.serverName ? ` · ${item.serverName}` : ''}
                      </span>
                      {item.mentioned && <span className="notification-mention-tag">Mentioned you</span>}
                      <span className="notification-card-preview">{preview}</span>
                    </span>
                    <ChevronRight size={18} aria-hidden="true" />
                  </Button>
                );
              })}
              {feed.isSuccess && !items.length && (
                <div className="notifications-empty">
                  <Bell size={34} aria-hidden="true" />
                  <h2>
                    {view === 'mentions'
                      ? 'No mentions yet'
                      : view === 'unread'
                        ? 'All caught up'
                        : 'No notifications yet'}
                  </h2>
                  <p>
                    {view === 'mentions'
                      ? 'Messages that mention you will appear here.'
                      : view === 'unread'
                        ? 'There are no unread messages in your visible conversations.'
                        : 'Messages from other people in your visible conversations will appear here.'}
                  </p>
                </div>
              )}
              {feed.isFetchNextPageError && items.length > 0 && (
                <div className="notifications-error" role="alert">
                  <span>Could not load older notifications.</span>
                  <Button onClick={() => void loadMore()}>Retry</Button>
                </div>
              )}
              {feed.hasNextPage && (
                <Button
                  className="notifications-load-more"
                  disabled={feed.isFetchingNextPage}
                  onClick={() => void loadMore()}
                >
                  {feed.isFetchingNextPage ? 'Loading older messages…' : 'Load older messages'}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** 0.53 (#35): the highlight glides from filter to filter. */
function FilterPill() {
  return (
    <motion.span
      layoutId="notifications-filter-pill"
      className="notifications-filter-pill"
      transition={{ type: 'spring', stiffness: 520, damping: 38 }}
    />
  );
}
