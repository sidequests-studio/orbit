// 0.62 (Day 1 #15): notifications per chat or channel — mute for 1 hour, 8 hours or until you turn it back on,
// or only @mentions.
// shortcut: kept on this PC only (not your other devices); move to the host if people ask for it to follow them.
import { openMenuAtPointer, type MenuItem } from './overlays';

type Choice = { level: 'mentions' | 'none'; until: number | null };
type Scope = { type: 'channel' | 'conversation'; id: string };
const storageKey = (userId: string) => `orbit:chat-notify:${userId}`;

function read(userId: string): Record<string, Choice> {
  try {
    return JSON.parse(localStorage.getItem(storageKey(userId)) ?? '{}') as Record<string, Choice>;
  } catch {
    return {};
  }
}

/** What this chat lets through right now: everything, only mentions of you (or @everyone), or nothing. */
export function chatNotifyLevel(userId: string, scope: Scope, now = Date.now()): 'all' | 'mentions' | 'none' {
  const choice = read(userId)[`${scope.type}:${scope.id}`];
  return !choice || (choice.until !== null && choice.until <= now) ? 'all' : choice.level;
}

export function setChatNotify(userId: string, scope: Scope, choice: Choice | null) {
  const all = read(userId);
  const key = `${scope.type}:${scope.id}`;
  if (choice) all[key] = choice;
  else delete all[key];
  // Expired mutes go when anything is saved, so the list doesn't grow forever.
  for (const [entry, value] of Object.entries(all))
    if (value.until !== null && value.until <= Date.now()) delete all[entry];
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(all));
  } catch {
    // Storage full or off: the choice lasts until Orbit closes at most; nothing else to do.
  }
  window.dispatchEvent(new CustomEvent(CHAT_NOTIFY_CHANGED, { detail: userId }));
}

/** Fired on window when a chat's notification choice changes (0.72: the phone's pushes follow). */
export const CHAT_NOTIFY_CHANGED = 'orbit:chat-notify-changed';
/** 0.72: this account's chat choices still in force, keyed `type:id` — sent with this device's push subscription. */
export function chatNotifyChoices(userId: string, now = Date.now()) {
  return Object.fromEntries(
    Object.entries(read(userId))
      .filter(
        ([key, choice]) =>
          /^(channel|conversation):[A-Za-z0-9_-]{1,64}$/.test(key) &&
          (choice.level === 'mentions' || choice.level === 'none') &&
          (choice.until === null || (Number.isInteger(choice.until) && choice.until > now)),
      )
      .slice(0, 500),
  );
}

/** The "Notifications…" item for a chat's or channel's menu. */
export function chatNotifyItem(userId: string, scope: Scope, label = 'Notifications…'): MenuItem {
  const level = chatNotifyLevel(userId, scope);
  const until = read(userId)[`${scope.type}:${scope.id}`]?.until;
  const pick = (choice: Choice | null) => () => setChatNotify(userId, scope, choice);
  const hours = (count: number) => Date.now() + count * 60 * 60_000;
  return {
    label,
    hint:
      level === 'none'
        ? until
          ? `Muted until ${new Date(until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`
          : 'Muted'
        : level === 'mentions'
          ? 'Only @mentions'
          : undefined,
    onSelect: () =>
      openMenuAtPointer([
        { type: 'check', label: 'All messages', checked: level === 'all', onSelect: pick(null) },
        {
          type: 'check',
          label: 'Only @mentions',
          checked: level === 'mentions',
          onSelect: pick({ level: 'mentions', until: null }),
        },
        { type: 'separator' },
        { label: 'Mute for 1 hour', onSelect: pick({ level: 'none', until: hours(1) }) },
        { label: 'Mute for 8 hours', onSelect: pick({ level: 'none', until: hours(8) }) },
        {
          type: 'check',
          label: 'Mute until I turn it back on',
          checked: level === 'none' && !until,
          onSelect: pick({ level: 'none', until: null }),
        },
      ]),
  };
}
