// 0.72 (Day 2 item 8, step 4: phone notifications): what a device lets through as a notification — the app's own
// rules for its sounds and pop-ups, shared with the server, which applies them to the device's pushes (a phone's
// browser has to show every push it gets, so the server is where one is held back).

/** Focus mode and quiet hours (Settings → Notifications), kept on the device. */
export type FocusRules = {
  focus: boolean;
  /** When focus mode turns itself off (null = when you turn it off). */
  focusUntil: number | null;
  /** The people who still reach you in focus mode. */
  people: string[];
  quiet: boolean;
  /** 0 = Sunday … 6 = Saturday: the days quiet hours start on. */
  days: number[];
  from: string;
  to: string;
  /** During quiet hours, your focus people still reach you. */
  quietLetsPeople: boolean;
};
/** A chat's own choice (its "Notifications…" menu): only mentions, or nothing, until a time or for good. */
export type ChatRule = { level: 'mentions' | 'none'; until: number | null };
/** A device's own notification choices, sent with its push subscription. Chats are keyed `type:id`. */
export type PushRules = { timeZone?: string; chats?: Record<string, ChatRule>; focus?: FocusRules };

const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Inside quiet hours on this day (0 = Sunday) at this minute? A night like 22:00–07:00 belongs to the day it starts on. */
export function quietAt(
  prefs: Pick<FocusRules, 'quiet' | 'days' | 'from' | 'to'>,
  day: number,
  minute: number,
) {
  if (!prefs.quiet || !prefs.days.length) return false;
  const from = minutesOf(prefs.from);
  const to = minutesOf(prefs.to);
  if (from === to) return prefs.days.includes(day);
  if (from < to) return prefs.days.includes(day) && minute >= from && minute < to;
  if (minute >= from) return prefs.days.includes(day);
  if (minute < to) return prefs.days.includes((day + 6) % 7);
  return false;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The day (0 = Sunday) and minute of the day it is in a time zone — the device's, not the server's. */
export function clockIn(timeZone: string | undefined, now: number) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(new Date(now));
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? '';
    return {
      day: WEEKDAYS.indexOf(part('weekday')),
      minute: (Number(part('hour')) % 24) * 60 + Number(part('minute')),
    };
  } catch {
    const date = new Date(now);
    return { day: date.getUTCDay(), minute: date.getUTCHours() * 60 + date.getUTCMinutes() };
  }
}

/** May a notification about this message through, by the device's own choices (the app's rules)? */
export function notifyAllowed(
  rules: PushRules,
  message: { scope: string; authorId: string; mentioned: boolean },
  now: number,
) {
  const chat = rules.chats?.[message.scope];
  const level = !chat || (chat.until !== null && chat.until <= now) ? 'all' : chat.level;
  if (level === 'none' || (level === 'mentions' && !message.mentioned)) return false;
  const focus = rules.focus;
  if (!focus) return true;
  const chosen = focus.people.includes(message.authorId);
  if (focus.focus && (focus.focusUntil === null || focus.focusUntil > now) && !chosen) return false;
  const { day, minute } = clockIn(rules.timeZone, now);
  return !(quietAt(focus, day, minute) && !(focus.quietLetsPeople && chosen));
}
