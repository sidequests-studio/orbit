// 0.81 (Day 1, gap day): a chat opened with unread messages shows "N new messages since 14:02" at the top, with Jump
// (to the "New" line, loading older messages on the way) and Mark as read, until the New line has been on screen.
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUp } from 'lucide-react';
import type { Message } from '../../shared/types';
import { firstUnread } from '../messageTools';
import { Button } from '../ui/button';
import { date, time } from './shared';
import '../reading081.css';

/** The New line showing at once means there's nothing to jump to, so the bar waits this long before it shows. */
const SETTLE_MS = 400;

/**
 * Where the messages you hadn't read start: the first of the last `count` from others, counted back from `lastAtOpen`
 * (the newest message when you opened the chat, so new ones don't move it). 'older' while it's further back than
 * what's loaded; null when nothing was unread (or the count can't be met).
 */
export function unreadStart(
  messages: Message[],
  meId: string,
  count: number,
  lastAtOpen: string,
  moreBefore: boolean,
): string | 'older' | null {
  if (!count) return null;
  const end = messages.findIndex((message) => message.id === lastAtOpen);
  const found = firstUnread(end < 0 ? messages : messages.slice(0, end + 1), meId, count);
  return found ?? (moreBefore ? 'older' : null);
}

/** "3 new messages since 14:02" (with the day when it wasn't today); no time while the first isn't loaded yet. */
export function unreadLabel(count: number, since?: number, now = Date.now()) {
  const text = `${count} new message${count === 1 ? '' : 's'}`;
  if (since === undefined) return text;
  return `${text} since ${date(since) === date(now) ? time(since) : `${date(since)} ${time(since)}`}`;
}

export function UnreadBar({
  shown,
  label,
  busy,
  onJump,
  onMarkRead,
}: {
  shown: boolean;
  label: string;
  busy: boolean;
  onJump: () => void;
  onMarkRead: () => void;
}) {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!shown) return setSettled(false);
    const timer = window.setTimeout(() => setSettled(true), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);
  return (
    <div className="unread-bar-anchor">
      <AnimatePresence>
        {shown && settled && (
          <motion.div
            className="unread-bar"
            role="region"
            aria-label="Unread messages"
            initial={{ opacity: 0, y: -12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12, scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 420, damping: 30 }}
          >
            <span>{label}</span>
            <Button onClick={onJump} disabled={busy}>
              <ArrowUp size={16} /> {busy ? 'Loading…' : 'Jump'}
            </Button>
            <Button className="unread-bar-read" onClick={onMarkRead}>
              Mark as read
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** The "New" line above the first message you hadn't read; `onSeen` once any of it has been on screen. */
export function UnreadDivider({ onSeen }: { onSeen?: () => void }) {
  const line = useRef<HTMLDivElement>(null);
  const seen = useRef(onSeen);
  seen.current = onSeen;
  const watching = !!onSeen;
  useEffect(() => {
    const element = line.current;
    if (!element || !watching || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      seen.current?.();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [watching]);
  return (
    <div ref={line} className="unread-divider" role="separator" aria-label="Unread messages start here">
      <span>New</span>
    </div>
  );
}
