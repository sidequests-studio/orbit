// 0.53 (#37): /schedule — pick a day (today and the next 6 days) and a time; the host sends the message
// then, even if your app is closed. The chat shows what's waiting, and each one can be cancelled.
import { scheduleTo } from './e2ee';
import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, X } from 'lucide-react';
import type { ScheduledMessage } from '../shared/types';
import { api, remove } from './api';
import { openMenuAt, type MenuItem } from './overlays';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { Select, TimeInput } from './pickers';

const DAY_MS = 24 * 60 * 60_000;

function dayChoices(now = new Date()) {
  return Array.from({ length: 7 }, (_, offset) => {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
    const label =
      offset === 0
        ? 'Today'
        : offset === 1
          ? 'Tomorrow'
          : day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
    return { offset, label, day };
  });
}

const pad = (value: number) => String(value).padStart(2, '0');

export function ScheduleDialog({
  body,
  scope,
  onClose,
  onScheduled,
  onResult,
  notify,
}: {
  /** The message to schedule; null = closed. */
  body: string | null;
  scope: { type: 'channel' | 'conversation'; id: string };
  onClose: () => void;
  /** Called at once when Schedule is pressed (the window closes, the box clears). */
  onScheduled: () => void;
  /** Called when the host answered: false = it refused, so the text should go back. */
  onResult: (ok: boolean) => void;
  notify: (text: string) => void;
}) {
  // The dialog is mounted fresh for each /schedule (keyed), so "today" is always today.
  const days = useMemo(() => dayChoices(), []);
  const inAnHour = new Date(Date.now() + 60 * 60_000);
  const [dayOffset, setDayOffset] = useState(0);
  const [time, setTime] = useState(`${pad(inAnHour.getHours())}:${pad(inAnHour.getMinutes())}`);
  const sendAt = (() => {
    const [hours, minutes] = time.split(':').map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return null;
    const day = days[dayOffset]?.day ?? days[0].day;
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes).getTime();
  })();
  const problem =
    sendAt === null
      ? 'Pick a time.'
      : sendAt < Date.now() + 60_000
        ? 'Pick a time at least a minute from now.'
        : sendAt > Date.now() + 7 * DAY_MS
          ? 'You can schedule up to 7 days ahead.'
          : '';
  // Session-1 fix (#6): the window closes at once; the host is told in the background and a refusal puts the text back.
  async function schedule() {
    if (!body || problem || sendAt === null) return;
    onScheduled();
    try {
      await scheduleTo<ScheduledMessage>(scope, body, sendAt);
      notify(
        `Scheduled for ${new Date(sendAt).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`,
      );
      onResult(true);
    } catch (cause) {
      onResult(false);
      notify(
        `Not scheduled: ${cause instanceof Error ? cause.message : 'could not reach the host'}. Your message is back in the box.`,
      );
    }
  }
  return (
    <Modal
      open={body !== null}
      onOpenChange={(open) => !open && onClose()}
      title="Schedule a message"
      className="schedule-dialog"
    >
      <div className="modal-form">
        <p className="schedule-preview">{body}</p>
        <div className="schedule-fields">
          <label className="field">
            <span>DAY</span>
            <Select value={dayOffset} onChange={(event) => setDayOffset(Number(event.target.value))}>
              {days.map((day) => (
                <option key={day.offset} value={day.offset}>
                  {day.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="field">
            <span>TIME</span>
            <TimeInput value={time} onChange={(event) => setTime(event.target.value)} required />
          </label>
        </div>
        <p className="settings-help">
          Orbit sends it for you at that time, even if your app is closed. You can cancel it until then.
        </p>
        {problem && sendAt !== null && (
          <p className="form-error" role="alert">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" className="secondary-button" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            className="primary-button"
            disabled={!!problem}
            onClick={() => void schedule()}
          >
            <CalendarClock size={15} /> Schedule
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Your messages waiting to be sent here, as a small bar above the message box. */
export function ScheduledBar({
  scope,
  enabled,
  notify,
}: {
  scope: { type: 'channel' | 'conversation'; id: string };
  enabled: boolean;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);
  const scheduled = useQuery({
    queryKey: ['scheduled'],
    queryFn: () => api<ScheduledMessage[]>('/scheduled'),
    enabled,
    staleTime: 30_000,
  });
  const here = (scheduled.data ?? []).filter(
    (item) => item.scopeType === scope.type && item.scopeId === scope.id,
  );
  if (!enabled || !here.length) return null;
  const cancel = async (item: ScheduledMessage) => {
    try {
      await remove(`/scheduled/${item.id}`);
      notify('Scheduled message cancelled');
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not cancel it');
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['scheduled'] });
    }
  };
  const when = (at: number) =>
    new Date(at).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const menu = (): MenuItem[] => [
    { type: 'label', label: 'Scheduled here — click one to cancel it' },
    ...here.map((item): MenuItem => ({
      label: `${when(item.sendAt)} · ${item.body.length > 48 ? `${item.body.slice(0, 47)}…` : item.body}`,
      icon: <X size={15} />,
      onSelect: () => void cancel(item),
    })),
  ];
  return (
    <button
      ref={button}
      type="button"
      className="scheduled-bar"
      aria-haspopup="menu"
      onClick={() => button.current && openMenuAt(button.current, menu())}
    >
      <CalendarClock size={14} aria-hidden="true" />
      {here.length === 1
        ? `1 message scheduled for ${when(here[0].sendAt)}`
        : `${here.length} scheduled messages · next ${when(here[0].sendAt)}`}
    </button>
  );
}
