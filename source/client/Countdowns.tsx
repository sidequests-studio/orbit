// 0.59 (#22, #24): countdowns at the top of a chat (exams, events), and reminders going off.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlarmClock, Hourglass, X } from 'lucide-react';
import type { Countdown, Reminder } from '../shared/types';
import { api, post, remove } from './api';
import { addBellNote } from './bellNotes';
import { desktopNotification, requestAttention } from './desktop';
import { useLiveSocket } from './liveSocket';
import { playNotificationSound, readNotificationSounds, startRingtone } from './notificationSounds';
import { readMediaPreferences } from './mediaPreferences';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Modal } from './ui/Modal';
import { DateInput, TimeInput } from './pickers';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const pad = (value: number) => String(value).padStart(2, '0');

/** "3d 4h 12m", "4h 05m 10s", "Now!" */
export function countdownText(ms: number) {
  if (ms <= 0) return 'Now!';
  const seconds = Math.floor(ms / 1000);
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h ${pad(minutes)}m`;
  return `${hours ? `${hours}h ` : ''}${pad(minutes)}m ${pad(seconds % 60)}s`;
}

export function CountdownBar({
  scope,
  enabled,
  meId,
  canManage,
}: {
  scope: { type: 'channel' | 'conversation'; id: string };
  enabled: boolean;
  meId: string;
  canManage: boolean;
}) {
  const queryClient = useQueryClient();
  const socket = useLiveSocket();
  const key = ['countdowns', scope.type, scope.id];
  const countdowns = useQuery({
    queryKey: key,
    queryFn: () => api<Countdown[]>(`/countdowns/${scope.type}/${scope.id}`),
    enabled,
  });
  useEffect(() => {
    if (!socket || !enabled) return;
    const changed = (event: { type: string; id: string }) => {
      if (event.type === scope.type && event.id === scope.id)
        void queryClient.invalidateQueries({ queryKey: ['countdowns', scope.type, scope.id] });
    };
    socket.on('countdowns:changed', changed);
    return () => {
      socket.off('countdowns:changed', changed);
    };
  }, [socket, enabled, scope.type, scope.id, queryClient]);
  const [now, setNow] = useState(() => Date.now());
  const list = countdowns.data ?? [];
  useEffect(() => {
    if (!list.length) return;
    // One plain text update a second (no animation), only while a countdown shows.
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [list.length]);
  if (!list.length) return null;
  async function removeCountdown(id: string) {
    try {
      await remove(`/countdowns/${id}`);
      void queryClient.invalidateQueries({ queryKey: key });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not remove it');
    }
  }
  return (
    <div className="countdown-bar" role="region" aria-label="Countdowns">
      {list.map((countdown) => (
        <span key={countdown.id} className="countdown-chip" data-done={countdown.endsAt <= now || undefined}>
          <Hourglass size={14} aria-hidden="true" />
          <strong>{countdown.title}</strong>
          <span className="countdown-time" title={new Date(countdown.endsAt).toLocaleString()}>
            {countdownText(countdown.endsAt - now)}
          </span>
          {(canManage || countdown.createdBy === meId) && (
            <IconButton title="Remove countdown" onClick={() => void removeCountdown(countdown.id)}>
              <X size={13} />
            </IconButton>
          )}
        </span>
      ))}
    </div>
  );
}

export function CountdownDialog({
  scope,
  initialTitle,
  onClose,
}: {
  /** null = closed. */
  scope: { type: 'channel' | 'conversation'; id: string } | null;
  initialTitle: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const tomorrow = new Date(Date.now() + 86_400_000);
  const [title, setTitle] = useState(initialTitle);
  const [day, setDay] = useState(
    `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())}`,
  );
  const [time, setTime] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const endsAt = (() => {
    const [year, month, date] = day.split('-').map(Number);
    const [hours, minutes] = time.split(':').map(Number);
    const at = new Date(year, month - 1, date, hours, minutes).getTime();
    return Number.isFinite(at) ? at : null;
  })();
  const problem = !title.trim()
    ? 'Give it a name (e.g. Maths exam).'
    : endsAt === null || endsAt <= Date.now() + 60_000
      ? 'Pick a time in the future.'
      : '';
  async function save() {
    if (!scope || problem || endsAt === null) return;
    setBusy(true);
    try {
      await post(`/countdowns/${scope.type}/${scope.id}`, { title: title.trim(), endsAt });
      void queryClient.invalidateQueries({ queryKey: ['countdowns', scope.type, scope.id] });
      notify('Countdown added — everyone here sees it at the top');
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not add the countdown');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={!!scope} onOpenChange={(open) => !open && onClose()} title="Add a countdown">
      <form
        className="modal-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>WHAT</span>
          <input value={title} maxLength={80} onChange={(event) => setTitle(event.target.value)} autoFocus />
        </label>
        <div className="countdown-when">
          <label className="field">
            <span>DAY</span>
            <DateInput value={day} onChange={(event) => setDay(event.target.value)} />
          </label>
          <label className="field">
            <span>TIME</span>
            <TimeInput value={time} onChange={(event) => setTime(event.target.value)} />
          </label>
        </div>
        {problem && <p className="settings-help">{problem}</p>}
        <Button className="primary-button" type="submit" disabled={busy || !!problem}>
          {busy ? 'Adding…' : 'Add countdown'}
        </Button>
      </form>
    </Modal>
  );
}

/** A reminder going off: a note under the bell, a sound and (when Orbit isn't in front) a pop-up. */
// 0.59 bugs (#9): it rings (three rings of your call ringtone; your message sound if you turned ringing off) and
// shows in the chat where you set it, only to you (ReminderCards).
export function useReminderAlerts(meId: string, open: (reminder: Reminder) => void) {
  const socket = useLiveSocket();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!socket) return;
    const due = (reminder: Reminder) => {
      addBellNote({
        id: `reminder:${reminder.id}`,
        kind: 'reminder',
        title: 'Reminder',
        text: reminder.text,
        open: () => open(reminder),
      });
      const speakerId = readMediaPreferences(meId).speakerId;
      if (readNotificationSounds(meId).ringtone === 'none') playNotificationSound(meId, speakerId);
      else startRingtone(meId, speakerId, 6_000);
      if (!document.hasFocus()) {
        requestAttention();
        desktopNotification('⏰ Reminder', reminder.text.slice(0, 200));
      }
    };
    const changed = () => void queryClient.invalidateQueries({ queryKey: ['reminders'] });
    socket.on('reminder:due', due);
    socket.on('reminders:changed', changed);
    return () => {
      socket.off('reminder:due', due);
      socket.off('reminders:changed', changed);
    };
  }, [socket, meId, open, queryClient]);
}

/** 0.59 bugs (#9): the reminders that went off in this chat (the last 7 days). */
export function useDeliveredReminders(
  scope: { type: 'channel' | 'conversation'; id: string },
  enabled: boolean,
) {
  return useQuery({
    queryKey: ['reminders', 'delivered', scope.type, scope.id],
    queryFn: () => api<Reminder[]>(`/reminders/delivered/${scope.type}/${scope.id}`),
    enabled,
    staleTime: 60_000,
  }).data;
}
const reminderTime = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
});
/** 0.59 bugs (#9): reminders in the chat, only for you, until you dismiss them. */
export function ReminderCards({ reminders }: { reminders: Reminder[] }) {
  const queryClient = useQueryClient();
  const dismiss = async (reminder: Reminder) => {
    try {
      await remove(`/reminders/${reminder.id}`);
    } catch {
      notify('Could not dismiss the reminder');
    }
    void queryClient.invalidateQueries({ queryKey: ['reminders'] });
  };
  return (
    <>
      {reminders.map((reminder) => (
        <div
          key={reminder.id}
          className="reminder-card"
          role="note"
          aria-label={`Reminder: ${reminder.text}`}
        >
          <span className="reminder-card-icon" aria-hidden="true">
            <AlarmClock size={18} />
          </span>
          <span className="reminder-card-text">
            <strong>Reminder</strong>
            <span>{reminder.text}</span>
            <small>
              {reminderTime.format(reminder.deliveredAt ?? reminder.dueAt)} · Only you can see this
            </small>
          </span>
          <IconButton title="Dismiss reminder" onClick={() => void dismiss(reminder)}>
            <X size={16} />
          </IconButton>
        </div>
      ))}
    </>
  );
}

/** 0.60 bugs (#2): a new reminder flies from the message box up to Saved (where reminders are listed) — or the bell
 *  on a host without Saved — which bounces as it lands. Nothing moves with reduced motion. */
export function flyReminder(from: DOMRect, text: string) {
  const shell = document.querySelector<HTMLElement>('.app-shell:not(.appearance-preview)');
  const target =
    document.querySelector<HTMLElement>('.saved-rail-button') ??
    document.querySelector<HTMLElement>('.notification-rail-button');
  if (
    !shell ||
    !target ||
    shell.classList.contains('reduce-motion') ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const ghost = document.createElement('div');
  ghost.className = 'reminder-ghost';
  ghost.textContent = `⏰ ${text || 'Reminder'}`;
  shell.appendChild(ghost);
  const size = ghost.getBoundingClientRect();
  const left = from.left + 14;
  const top = from.top + (from.height - size.height) / 2;
  Object.assign(ghost.style, { left: `${left}px`, top: `${top}px` });
  const to = target.getBoundingClientRect();
  // Hidden (a collapsed bar): nowhere to fly to.
  if (!to.width) return ghost.remove();
  const dx = to.left + to.width / 2 - (left + size.width / 2);
  const dy = to.top + to.height / 2 - (top + size.height / 2);
  ghost
    .animate(
      [
        { transform: 'translate(0, 6px) scale(0.9)', opacity: 0 },
        { transform: 'translate(0, -6px) scale(1.04)', opacity: 1, offset: 0.16 },
        { transform: `translate(${dx * 0.55}px, ${dy * 0.55 - 36}px) scale(0.8)`, opacity: 1, offset: 0.6 },
        { transform: `translate(${dx}px, ${dy}px) scale(0.2)`, opacity: 0 },
      ],
      { duration: 900, easing: 'cubic-bezier(.3,.7,.2,1)' },
    )
    .finished.catch(() => undefined)
    .finally(() => ghost.remove());
  target.animate(
    [{ transform: 'scale(1)' }, { transform: 'scale(1.28)', offset: 0.45 }, { transform: 'scale(1)' }],
    { duration: 460, delay: 780, easing: 'ease-out' },
  );
}

/** /remind: asks the host to remind you; says when. */
export async function setReminder(
  scope: { type: 'channel' | 'conversation'; id: string },
  text: string,
  dueAt: number,
) {
  try {
    await post('/reminders', { scopeType: scope.type, scopeId: scope.id, text, dueAt });
    notify(
      `Got it — I'll remind you ${new Date(dueAt).toLocaleString(undefined, {
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
      })}`,
    );
    return true;
  } catch (error) {
    notify(error instanceof Error ? error.message : 'Could not set the reminder');
    return false;
  }
}
