// 0.59 (#16, #17): focus mode (only chosen people can reach you) and quiet hours (a weekly schedule that
// silences notifications by itself). Both live on this PC, per account, and only change what makes a sound,
// a pop-up or a note under the bell — messages still arrive and count as unread.
import { useEffect, useRef, useState } from 'react';
import type { User } from '../shared/types';
import { quietAt, type FocusRules } from '../shared/notifyRules';
import { useSettingsSection } from './settingsDraft';
import { Avatar } from './ui/Avatar';
import { Select, TimeInput } from './pickers';

// 0.72: the same rules decide the phone's pushes on the server (shared/notifyRules.ts).
export type FocusPrefs = FocusRules;
export const DEFAULT_FOCUS: FocusPrefs = {
  focus: false,
  focusUntil: null,
  people: [],
  quiet: false,
  days: [0, 1, 2, 3, 4, 5, 6],
  from: '22:00',
  to: '07:00',
  quietLetsPeople: true,
};
/** Fired on window when this account's focus or quiet hours change (0.72: the phone's pushes follow). */
export const FOCUS_CHANGED = 'orbit:focus-changed';
const CHANGE = FOCUS_CHANGED;
const key = (userId: string) => `orbit-focus:${userId}`;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function readFocus(userId: string): FocusPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(key(userId)) ?? '{}') as Partial<FocusPrefs>;
    return {
      focus: raw.focus === true,
      focusUntil: typeof raw.focusUntil === 'number' ? raw.focusUntil : null,
      people: Array.isArray(raw.people)
        ? raw.people.filter((id) => typeof id === 'string').slice(0, 200)
        : [],
      quiet: raw.quiet === true,
      days: Array.isArray(raw.days)
        ? raw.days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
        : DEFAULT_FOCUS.days,
      from: typeof raw.from === 'string' && TIME.test(raw.from) ? raw.from : DEFAULT_FOCUS.from,
      to: typeof raw.to === 'string' && TIME.test(raw.to) ? raw.to : DEFAULT_FOCUS.to,
      quietLetsPeople: raw.quietLetsPeople !== false,
    };
  } catch {
    return { ...DEFAULT_FOCUS };
  }
}
export function saveFocus(userId: string, prefs: FocusPrefs) {
  try {
    localStorage.setItem(key(userId), JSON.stringify(prefs));
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new CustomEvent(CHANGE, { detail: userId }));
}
export function useFocus(userId: string) {
  const [prefs, setPrefs] = useState(() => readFocus(userId));
  useEffect(() => {
    // Any other window's save fires 'storage': only a real change re-renders.
    const refresh = () => {
      const next = readFocus(userId);
      setPrefs((current) => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
    };
    refresh();
    window.addEventListener(CHANGE, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(CHANGE, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [userId]);
  return prefs;
}

/** Inside quiet hours now? A night like 22:00–07:00 belongs to the day it starts on. */
export function inQuietHours(prefs: FocusPrefs, now = new Date()) {
  return quietAt(prefs, now.getDay(), now.getHours() * 60 + now.getMinutes());
}
export const focusActive = (prefs: FocusPrefs, now = Date.now()) =>
  prefs.focus && (prefs.focusUntil === null || prefs.focusUntil > now);

/** May this (from this person) make a sound, a pop-up or a bell note? */
export function alertAllowed(userId: string, fromUserId?: string, now = new Date()) {
  const prefs = readFocus(userId);
  const chosen = !!fromUserId && prefs.people.includes(fromUserId);
  if (focusActive(prefs, now.getTime()) && !chosen) return false;
  if (inQuietHours(prefs, now) && !(prefs.quietLetsPeople && chosen)) return false;
  return true;
}
/** "Focus", "Quiet hours" or '' — for the profile capsule. */
export function quietLabel(prefs: FocusPrefs, now = new Date()) {
  return focusActive(prefs, now.getTime()) ? 'Focus' : inQuietHours(prefs, now) ? 'Quiet hours' : '';
}

const FOCUS_LENGTHS = [
  { label: 'Until I turn it off', minutes: 0 },
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
  { label: '4 hours', minutes: 240 },
  { label: '8 hours', minutes: 480 },
];
const DAY_NAMES = Array.from({ length: 7 }, (_, day) =>
  new Date(2026, 0, 4 + day).toLocaleDateString(undefined, { weekday: 'short' }),
);

/** Settings → Focus and quiet hours. */
export function FocusSettings({
  userId,
  people,
  listed,
}: {
  userId: string;
  /** Every account (to show the people already picked). */
  people: User[];
  /** 1.0.1: who the list may offer for what's typed (friends, chats, a full username). */
  listed: (typed: string) => User[];
}) {
  const saved = useFocus(userId);
  // Like every setting, changes wait for "Save changes" (the quick toggle in your menu works at once).
  const [prefs, setPrefs] = useState(saved);
  const dirty = JSON.stringify(prefs) !== JSON.stringify(saved);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!dirtyRef.current) setPrefs(saved);
  }, [saved]);
  const { drafting } = useSettingsSection('focus', {
    dirty,
    save: () => saveFocus(userId, prefs),
    discard: () => setPrefs(saved),
  });
  const [length, setLength] = useState(0);
  const [filter, setFilter] = useState('');
  const save = (change: Partial<FocusPrefs>) => {
    const next = { ...prefs, ...change };
    setPrefs(next);
    if (!drafting) saveFocus(userId, next);
  };
  const active = focusActive(prefs);
  const offered = new Set(listed(filter).map((person) => person.id));
  const shown = people
    .filter((person) => person.id !== userId && (offered.has(person.id) || prefs.people.includes(person.id)))
    .filter((person) =>
      `${person.displayName} ${person.username}`.toLowerCase().includes(filter.trim().toLowerCase()),
    )
    .sort(
      (a, b) =>
        +prefs.people.includes(b.id) - +prefs.people.includes(a.id) ||
        a.displayName.localeCompare(b.displayName),
    );
  return (
    <section className="focus-settings" aria-label="Focus and quiet hours">
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={active}
          onChange={(event) =>
            save({
              focus: event.target.checked,
              focusUntil: event.target.checked && length ? Date.now() + length * 60_000 : null,
            })
          }
        />
        <span>
          Focus mode
          {active && prefs.focusUntil
            ? ` (until ${new Date(prefs.focusUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
            : ''}
          <small>
            No sounds, pop-ups or bell notes — except from the people you pick below. Messages still arrive.
          </small>
        </span>
      </label>
      {!active && (
        <label className="field">
          <span>TURN IT ON FOR</span>
          <Select value={length} onChange={(event) => setLength(Number(event.target.value))}>
            {FOCUS_LENGTHS.map((entry) => (
              <option key={entry.label} value={entry.minutes}>
                {entry.label}
              </option>
            ))}
          </Select>
        </label>
      )}
      <div className="focus-people">
        <span className="focus-people-title">Who can still reach you ({prefs.people.length} chosen)</span>
        <input
          value={filter}
          placeholder="Find someone"
          aria-label="Find someone"
          onChange={(event) => setFilter(event.target.value)}
        />
        <div className="focus-people-list">
          {shown.slice(0, 60).map((person) => (
            <label key={person.id} className="focus-person">
              <input
                type="checkbox"
                checked={prefs.people.includes(person.id)}
                onChange={(event) =>
                  save({
                    people: event.target.checked
                      ? [...prefs.people, person.id]
                      : prefs.people.filter((id) => id !== person.id),
                  })
                }
              />
              <Avatar user={person} size="small" />
              <span>{person.displayName}</span>
            </label>
          ))}
        </div>
      </div>
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={prefs.quiet}
          onChange={(event) => save({ quiet: event.target.checked })}
        />
        <span>
          Quiet hours
          <small>Every week, at these times, Orbit stays silent by itself.</small>
        </span>
      </label>
      {prefs.quiet && (
        <>
          <div className="quiet-days" role="group" aria-label="Days">
            {DAY_NAMES.map((name, day) => (
              <button
                key={day}
                type="button"
                aria-pressed={prefs.days.includes(day)}
                onClick={() =>
                  save({
                    days: prefs.days.includes(day)
                      ? prefs.days.filter((entry) => entry !== day)
                      : [...prefs.days, day].sort(),
                  })
                }
              >
                {name}
              </button>
            ))}
          </div>
          <div className="countdown-when">
            <label className="field">
              <span>FROM</span>
              <TimeInput
                value={prefs.from}
                onChange={(event) => TIME.test(event.target.value) && save({ from: event.target.value })}
              />
            </label>
            <label className="field">
              <span>UNTIL</span>
              <TimeInput
                value={prefs.to}
                onChange={(event) => TIME.test(event.target.value) && save({ to: event.target.value })}
              />
            </label>
          </div>
          <label className="private-channel-choice">
            <input
              type="checkbox"
              checked={prefs.quietLetsPeople}
              onChange={(event) => save({ quietLetsPeople: event.target.checked })}
            />
            <span>
              Let my chosen people through
              <small>The people picked for focus mode still reach you during quiet hours.</small>
            </span>
          </label>
        </>
      )}
    </section>
  );
}
