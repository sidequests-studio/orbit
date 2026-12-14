// 0.62 (Day 1 #7, #8, #16, #21): Quote, Remind me about this, Copy message link and Report on a message.
import { useEffect, useRef } from 'react';
import type { Message } from '../shared/types';
import { api, post } from './api';
import { setReminder } from './Countdowns';
import type { HistoryWindow } from './liveHistory';
import { copyText, promptText, type MenuItem } from './overlays';
import { messageLink, spoilerSafePreview } from './SafeMarkdown';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));

/** The message as a Markdown quote for the message box, with who said it, and a new line to write on. */
export function quoteOf(body: string, author: string) {
  const lines = body.trim().split('\n');
  lines[0] = `**${author}:** ${lines[0]}`;
  return `${lines.map((line) => `> ${line}`).join('\n')}\n`;
}

/** Puts a quote of the message in the box of the chat (or thread) it is in. */
export function quoteMessage(message: Message, author: string) {
  const scope = message.threadRootId
    ? { type: 'thread', id: message.threadRootId }
    : { type: message.scopeType, id: message.scopeId };
  window.dispatchEvent(new CustomEvent('orbit:quote', { detail: { scope, text: quoteOf(message.body, author) } }));
}

/** The times "Remind me about this" offers. */
export function remindTimes(now = new Date()) {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  return [
    { label: 'In 20 minutes', at: now.getTime() + 20 * 60_000 },
    { label: 'In 1 hour', at: now.getTime() + 60 * 60_000 },
    { label: 'In 3 hours', at: now.getTime() + 3 * 60 * 60_000 },
    { label: 'Tomorrow at 9:00', at: tomorrow.getTime() },
  ];
}

export function remindMenu(message: Message, author: string): MenuItem[] {
  const text = `${author}'s message: ${spoilerSafePreview(message.body, 400) || 'a shared file'}`;
  return remindTimes().map(({ label, at }) => ({
    label,
    onSelect: () => void setReminder({ type: message.scopeType, id: message.scopeId }, text, at),
  }));
}

export function copyMessageLink(message: Message) {
  void copyText(messageLink(message)).then((ok) => notify(ok ? 'Message link copied' : 'Could not copy the link'));
}

export async function reportMessage(message: Message) {
  const reason = await promptText({
    title: 'Report message',
    label: 'What is wrong with it?',
    maxLength: 300,
    confirmLabel: 'Send report',
    note:
      message.scopeType === 'channel'
        ? message.e2ee
          ? "Only this server's owner and admins see reports. The message is encrypted, so your report includes its text as you see it."
          : "Only this server's owner and admins see reports."
        : message.e2ee
          ? 'Only the person who runs this Orbit server sees it. The message is encrypted, so your report includes its text as you see it.'
          : 'Only the person who runs this Orbit server sees it (with the message).',
  });
  if (reason === null) return;
  try {
    // 0.68: the host can't read an encrypted message, so the report carries what this app shows.
    await post(`/messages/${message.id}/report`, {
      reason: reason.trim(),
      ...(message.e2ee && message.sealed === 'ok' ? { shownText: message.body.slice(0, 4000) } : {}),
    });
    notify(message.scopeType === 'channel' ? 'Report sent to the admins' : 'Report sent to whoever runs this server');
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Could not send the report');
  }
}

/** #17: the first of the last `count` messages from others (where the unread ones start); null if not loaded. */
export function firstUnread(messages: Message[], meId: string, count: number) {
  let seen = 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.author.id === meId || message.deletedAt || message.event) continue;
    if (++seen === count) return message.id;
  }
  return null;
}

/** A message link clicked anywhere opens that message (with the chat it's in). */
export function useOpenMessageLinks(open: (message: Message) => void) {
  const latest = useRef(open);
  useEffect(() => {
    latest.current = open;
  });
  useEffect(() => {
    const handle = (event: Event) => {
      const { scopeType, scopeId, id } = (
        event as CustomEvent<{ scopeType: 'channel' | 'conversation'; scopeId: string; id: string }>
      ).detail;
      api<HistoryWindow>(`/messages/${scopeType}/${scopeId}?around=${encodeURIComponent(id)}`)
        .then((page) => {
          const found = page.messages.find((message) => message.id === id);
          if (found) latest.current(found);
          else notify('That message was deleted.');
        })
        .catch(() => notify("You can't open that message."));
    };
    window.addEventListener('orbit:open-message', handle);
    return () => window.removeEventListener('orbit:open-message', handle);
  }, []);
}
