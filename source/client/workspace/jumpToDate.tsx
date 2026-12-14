// 0.81 (Day 1, gap day): "Jump to date…" (in the search window) opens the chat at its first message on or after a day.
// The host finds the message by its time; the existing "open this message" jump (orbit:open-message) does the rest.
import { useState, type FormEvent } from 'react';
import { ChevronRight } from 'lucide-react';
import { api } from '../api';
import { isoDay, DateInput } from '../pickers';
import { type Selection } from '../store';
import { Button } from '../ui/button';
import { scopePath } from './shared';
import '../reading081.css';

/** Midnight at the start of a picked day ('YYYY-MM-DD'), here; undefined for anything else. */
export function dayStart(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return isoDay(start) === value && start.getTime() >= 0 ? start.getTime() : undefined;
}

export function JumpToDate({
  scope,
  onBack,
  onDone,
}: {
  scope: NonNullable<Selection>;
  onBack: () => void;
  onDone: () => void;
}) {
  const today = isoDay(new Date());
  const [day, setDay] = useState(today);
  const [state, setState] = useState<'idle' | 'busy' | 'none' | 'failed'>('idle');
  const start = dayStart(day);
  async function jump(event: FormEvent) {
    event.preventDefault();
    if (start === undefined) return;
    setState('busy');
    try {
      const { id } = await api<{ id: string | null }>(`${scopePath(scope)}/at?time=${start}`);
      if (!id) return setState('none');
      window.dispatchEvent(
        new CustomEvent('orbit:open-message', { detail: { scopeType: scope.type, scopeId: scope.id, id } }),
      );
      onDone();
    } catch {
      setState('failed');
    }
  }
  return (
    <form className="search-message-detail jump-to-date" onSubmit={(event) => void jump(event)}>
      <Button type="button" className="search-back" onClick={onBack}>
        <ChevronRight size={16} /> Back to search
      </Button>
      <label className="field">
        <span>Open this chat at the first message on or after</span>
        <DateInput
          autoFocus
          min="1970-01-01"
          max={today}
          value={day}
          onChange={(event) => {
            setDay(event.target.value);
            setState('idle');
          }}
        />
      </label>
      {state === 'none' && (
        <p className="sidebar-hint" role="status">
          No messages on or after that day.
        </p>
      )}
      {state === 'failed' && (
        <p className="sidebar-hint" role="alert">
          Could not reach the host. Try again.
        </p>
      )}
      <Button type="submit" className="secondary-button" disabled={start === undefined || state === 'busy'}>
        {state === 'busy' ? 'Looking…' : 'Jump'}
      </Button>
    </form>
  );
}
