// Feedback 3: in group chats and servers, ordinary unread messages show a small dot; a number appears
// only for messages meant for you (a mention, @everyone, a reply to you, a call). Direct messages keep
// their count. Older hosts don't send mention counts, so they keep the old numbers everywhere.

export function badgeOf(unread: number, mentions: number | undefined, direct = false) {
  if (mentions === undefined || direct) return unread > 0 ? { count: unread } : null;
  if (mentions > 0) return { count: mentions };
  return unread > 0 ? { dot: true as const } : null;
}

export function UnreadBadge({
  unread,
  mentions,
  direct,
  className = 'unread-pill',
  dotClassName = 'unread-dot',
}: {
  unread: number;
  mentions?: number;
  direct?: boolean;
  className?: string;
  dotClassName?: string;
}) {
  const badge = badgeOf(unread, mentions, direct);
  if (!badge) return null;
  if ('dot' in badge) return <span className={dotClassName} role="img" aria-label="Unread messages" />;
  return <span className={className}>{badge.count > 99 ? '99+' : badge.count}</span>;
}
