// 0.59 (#7, #9, #11): nicknames per chat, birthdays (the 13+ check, privacy, announcements), and statuses
// with an end time.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Cake, Sparkles, Lock, Unlock } from 'lucide-react';
import type { Bootstrap, Channel, Message, Server, User } from '../shared/types';
import { api, patch, post, put } from './api';
import { addBellNote } from './bellNotes';
import { deviceId } from './deviceId';
import { promptText, type MenuItem } from './overlays';
import { useSettingsSection } from './settingsDraft';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';
import { Select } from './pickers';
import { onThisDevice } from './device';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const MONTHS = Array.from({ length: 12 }, (_, index) =>
  new Date(2000, index, 1).toLocaleDateString(undefined, { month: 'long' }),
);

// ── #7 Nicknames ──
/** People as this chat shows them: their nickname here in place of their name. */
// 0.59 bugs (#11): a nickname you gave a friend wins everywhere (realName marks it).
export function withNicknames(users: User[], nicknames: Record<string, string> | undefined) {
  if (!nicknames || !Object.keys(nicknames).length) return users;
  return users.map((user) =>
    nicknames[user.id] && !user.realName ? { ...user, displayName: nicknames[user.id] } : user,
  );
}
// 0.59 bugs (#11): the same nicknames for names that don't come from the people list (replies, search, pins).
let friendNames: Record<string, string> = {};
export const setFriendNames = (names: Record<string, string> | undefined) => {
  friendNames = names ?? {};
};
/** Someone's name as you see it: your nickname for a friend wins. */
export const shownName = (user: Pick<User, 'id' | 'displayName'>) => friendNames[user.id] ?? user.displayName;
/** 0.59 bugs (#11): your friends as you named them (only you see it); their own name is kept in realName. */
export function withFriendNicknames(data: Bootstrap): Bootstrap {
  const names = data.settings.friendNicknames;
  if (!names || !Object.keys(names).length) return data;
  const named = (user: User): User =>
    names[user.id] && user.id !== data.me.id
      ? { ...user, displayName: names[user.id], realName: user.displayName }
      : user;
  return {
    ...data,
    users: data.users.map(named),
    conversations: data.conversations.map((conversation) => ({
      ...conversation,
      members: conversation.members.map(named),
    })),
  };
}
/** 0.59 bugs (#11): "Nickname (only you see it)" for a friend. */
export function friendNicknameMenuItem(target: User, current: string, onChanged: () => void): MenuItem {
  return {
    label: current ? 'Change your nickname for them' : 'Give them a nickname',
    icon: <Sparkles size={16} />,
    hint: 'Only you see it',
    onSelect: async () => {
      const value = await promptText({
        title: `Nickname for ${target.realName ?? target.displayName}`,
        label: 'Nickname (leave empty to use their name)',
        initial: current,
        maxLength: 32,
        confirmLabel: 'Save',
        note: 'Only you see it, everywhere Orbit shows them to you.',
      });
      if (value === null) return;
      try {
        await put(`/friend-nicknames/${target.id}`, { nickname: value.trim() });
        onChanged();
        notify(value.trim() ? 'Nickname saved' : 'Nickname removed');
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Could not change the nickname');
      }
    },
  };
}
/** "Change nickname" for someone, where you may (null when you may not). */
export function nicknameMenuItem(options: {
  me: User;
  target: User;
  scope:
    | { type: 'server'; server: Server }
    | {
        type: 'conversation';
        id: string;
        kind: 'dm' | 'group';
        ownerId?: string | null;
        nicknames?: Record<string, string>;
      };
  onChanged: () => void;
}): MenuItem | null {
  const { me, target, scope } = options;
  const own = target.id === me.id;
  // 0.59 bugs (#11): only your own (a server may stop members changing even that).
  const allowed =
    own && !(scope.type === 'server' && scope.server.nicknamesLocked && scope.server.role === 'member');
  if (!allowed) return null;
  const current = (scope.type === 'server' ? scope.server.nicknames : scope.nicknames)?.[target.id] ?? '';
  const path =
    scope.type === 'server'
      ? `/nicknames/server/${scope.server.id}/${target.id}`
      : `/nicknames/conversation/${scope.id}/${target.id}`;
  return {
    label: own ? 'Change your nickname here' : 'Change nickname',
    icon: <Sparkles size={16} />,
    hint: scope.type === 'server' ? 'In this server' : 'In this chat',
    onSelect: async () => {
      const value = await promptText({
        title: own ? 'Your nickname here' : `Nickname for ${target.displayName}`,
        label: 'Nickname (leave empty to use their name)',
        initial: current,
        maxLength: 32,
        confirmLabel: 'Save',
        note: 'Everyone in this ' + (scope.type === 'server' ? 'server' : 'chat') + ' sees it.',
      });
      if (value === null) return;
      try {
        await put(path, { nickname: value.trim() });
        options.onChanged();
        notify(value.trim() ? 'Nickname saved' : 'Nickname removed');
      } catch (error) {
        notify(error instanceof Error ? error.message : 'Could not change the nickname');
      }
    },
  };
}

// ── #9 Birthdays ──
export type BirthDate = { year: number; month: number; day: number };
/** Day / month / year pickers. The year is only used for the age check and never kept. */
export function BirthDateFields({
  value,
  onChange,
  withYear = true,
  disabled = false,
}: {
  value: Partial<BirthDate>;
  onChange: (value: Partial<BirthDate>) => void;
  withYear?: boolean;
  disabled?: boolean;
}) {
  const thisYear = new Date().getFullYear();
  return (
    <div className="birth-date-fields" role="group" aria-label="Birth date">
      <Select
        aria-label="Day"
        value={value.day ?? ''}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, day: Number(event.target.value) || undefined })}
      >
        <option value="">Day</option>
        {Array.from({ length: 31 }, (_, index) => (
          <option key={index + 1} value={index + 1}>
            {index + 1}
          </option>
        ))}
      </Select>
      <Select
        aria-label="Month"
        value={value.month ?? ''}
        disabled={disabled}
        onChange={(event) => onChange({ ...value, month: Number(event.target.value) || undefined })}
      >
        <option value="">Month</option>
        {MONTHS.map((name, index) => (
          <option key={name} value={index + 1}>
            {name}
          </option>
        ))}
      </Select>
      {withYear && (
        <Select
          aria-label="Year"
          value={value.year ?? ''}
          disabled={disabled}
          onChange={(event) => onChange({ ...value, year: Number(event.target.value) || undefined })}
        >
          <option value="">Year</option>
          {Array.from({ length: 110 }, (_, index) => thisYear - index).map((year) => (
            <option key={year} value={year}>
              {year}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}
export const completeDate = (value: Partial<BirthDate>): value is BirthDate =>
  !!value.year && !!value.month && !!value.day;
/** When someone born then turns 13 (the device stays refused until then). */
export const turns13 = (date: BirthDate) => new Date(date.year + 13, date.month - 1, date.day).getTime();
export const dayMonth = (day: number, month: number) => `${day} ${MONTHS[month - 1]}`;

/** Accounts made before 0.59: asked once for a birth date, before anything else. */
export function BirthdayPrompt({ onLocked, onSignOut }: { onLocked: () => void; onSignOut: () => void }) {
  const queryClient = useQueryClient();
  const [date, setDate] = useState<Partial<BirthDate>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function save() {
    if (!completeDate(date)) return setError('Pick the day, month and year.');
    setBusy(true);
    setError('');
    try {
      await api('/me/birthday', {
        method: 'POST',
        body: JSON.stringify(date),
        headers: { 'X-Orbit-Device': await deviceId() },
      });
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Could not save it';
      if (/at least 13/.test(message)) {
        rememberLock(message);
        onLocked();
        return;
      }
      setError(message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open onOpenChange={() => undefined} title="When is your birthday?" className="birthday-prompt">
      <div className="modal-form">
        <p className="settings-help">
          Orbit asks everyone once. You need to be at least 13. Only the day and month are kept (for birthday
          wishes, which you can turn off in Settings → Privacy), and whether you’re 18 yet, for age-restricted
          channels (until then, the day you turn 18). The year itself isn’t kept.
        </p>
        <BirthDateFields value={date} onChange={setDate} disabled={busy} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="birthday-prompt-actions">
          <Button className="secondary-button" onClick={onSignOut} disabled={busy}>
            Log out
          </Button>
          <Button
            className="primary-button"
            onClick={() => void save()}
            disabled={busy || !completeDate(date)}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
/** The sign-in screen shows why the account went away. */
const NOTICE_KEY = 'orbit-auth-notice';
export function rememberLock(message: string) {
  try {
    sessionStorage.setItem(NOTICE_KEY, message);
  } catch {
    // Only the message is lost.
  }
}
export function takeAuthNotice() {
  try {
    const message = sessionStorage.getItem(NOTICE_KEY) ?? '';
    sessionStorage.removeItem(NOTICE_KEY);
    return message;
  } catch {
    return '';
  }
}

/** Settings → Privacy → Birthday: change the day, who hears about it, and whether your profile shows it. */
export function BirthdaySettings({ data }: { data: Bootstrap }) {
  const queryClient = useQueryClient();
  const saved = data.settings.birthday;
  // Like every setting, it waits for "Save changes".
  const [draft, setDraft] = useState<{ day?: number; month?: number; announce: boolean; show: boolean }>({
    day: saved?.day,
    month: saved?.month,
    announce: saved?.announce ?? true,
    show: saved?.show ?? false,
  });
  const dirty =
    !!saved &&
    (draft.day !== saved.day ||
      draft.month !== saved.month ||
      draft.announce !== saved.announce ||
      draft.show !== saved.show);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  useEffect(() => {
    if (!dirtyRef.current && saved) setDraft({ ...saved });
  }, [saved?.day, saved?.month, saved?.announce, saved?.show]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async () => {
    if (!draft.day || !draft.month) throw new Error('Pick the day and month of your birthday.');
    await patch('/me/birthday', {
      day: draft.day,
      month: draft.month,
      announce: draft.announce,
      show: draft.show,
    });
    await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
  };
  const { drafting } = useSettingsSection('birthday', {
    dirty,
    save,
    discard: () => saved && setDraft({ ...saved }),
  });
  if (!saved) return null;
  const change = (values: Partial<typeof draft>) => {
    setDraft((current) => ({ ...current, ...values }));
    if (!drafting)
      void save().catch((error) => notify(error instanceof Error ? error.message : 'Could not save it'));
  };
  return (
    <section className="birthday-settings" aria-label="Birthday">
      <h4 className="appearance-subhead">Birthday</h4>
      <BirthDateFields
        value={{ day: draft.day, month: draft.month }}
        onChange={(value) => change({ day: value.day, month: value.month })}
        withYear={false}
      />
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={draft.announce}
          onChange={(event) => change({ announce: event.target.checked })}
        />
        <span>
          Celebrate my birthday
          <small>
            Servers with a birthday channel say so, and your friends get a little note. Your age is never
            shown.
          </small>
        </span>
      </label>
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={draft.show}
          onChange={(event) => change({ show: event.target.checked })}
        />
        <span>
          Show the day on my profile
          <small>Friends see “🎂 {dayMonth(saved.day, saved.month)}” on your profile (never the year).</small>
        </span>
      </label>
    </section>
  );
}

/** A friend's birthday today: a note under the bell, once a day. */
export function useFriendBirthdays(meId: string, users: User[], friendIds: ReadonlySet<string>) {
  const today = new Date().toDateString();
  const key = useMemo(
    () =>
      users
        .filter((user) => user.birthdayToday && friendIds.has(user.id))
        .map((user) => `${user.id}:${user.displayName}`)
        .join('|'),
    [users, friendIds],
  );
  useEffect(() => {
    if (!key) return;
    for (const entry of key.split('|')) {
      const [userId, ...name] = entry.split(':');
      const seen = `orbit-birthday-note:${meId}:${userId}:${today}`;
      try {
        if (localStorage.getItem(seen)) continue;
        localStorage.setItem(seen, '1');
      } catch {
        // Shown again next time, which is fine.
      }
      addBellNote({
        id: `birthday:${userId}`,
        kind: 'birthday',
        title: `It’s ${name.join(':')}’s birthday today 🎂`,
        text: 'Send them a message?',
      });
    }
  }, [key, meId, today]);
}

/** The server's birthday line in a channel, with a button to say happy birthday. */
export function BirthdayRow({
  message,
  users,
  me,
  onWish,
}: {
  message: Message;
  users: User[];
  me: User;
  onWish: (text: string) => void;
}) {
  const person = users.find((user) => user.id === message.birthday?.userId) ?? message.author;
  const mine = person.id === me.id;
  return (
    <div className="birthday-row" data-message-id={message.id}>
      <Avatar user={person} />
      <div className="birthday-row-copy">
        <strong>
          <Cake size={16} aria-hidden="true" />{' '}
          {mine ? 'Happy birthday to you!' : `It’s ${person.displayName}’s birthday today!`}
        </strong>
        <span>{mine ? 'Everyone here can see it’s your day.' : 'Wish them a happy birthday 🎉'}</span>
      </div>
      {!mine && (
        <Button
          className="secondary-button"
          onClick={() => onWish(`Happy birthday, ${person.displayName}! 🎂🎉`)}
        >
          🎉 Say happy birthday
        </Button>
      )}
    </div>
  );
}

/** 0.59 bugs (#11): Server settings → Nicknames: whether members may change their own nickname. */
export function NicknameRuleSetting({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (server.nicknamesLocked === undefined) return null;
  return (
    <section className="settings-card" aria-label="Nicknames">
      <h3>Nicknames</h3>
      <label className="check-row">
        <input
          type="checkbox"
          checked={!server.nicknamesLocked}
          disabled={busy}
          onChange={async (event) => {
            // Read before the request: by the time it answers the box shows the saved value again.
            const allow = event.target.checked;
            setBusy(true);
            try {
              await put(`/servers/${server.id}/nickname-rule`, { membersMayChange: allow });
              onChanged();
              notify(allow ? 'Members can change their nickname' : 'Members can’t change their nickname now');
            } catch (error) {
              notify(error instanceof Error ? error.message : 'Could not save it');
            } finally {
              setBusy(false);
            }
          }}
        />
        Members can change their own nickname
      </label>
      <p className="settings-help">
        Everyone changes only their own nickname here. Turned off, members keep their real name in this server
        (owners and admins can still change theirs).
      </p>
    </section>
  );
}

/** Server settings → Birthdays: the channel birthdays are announced in. */
export function BirthdayChannelSetting({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  if (server.birthdayChannelId === undefined) return null;
  const textChannels = server.channels.filter((channel: Channel) => channel.type === 'text');
  return (
    <section className="settings-card" aria-label="Birthdays">
      <h3>Birthdays</h3>
      <label className="field">
        <span>ANNOUNCE BIRTHDAYS IN</span>
        <Select
          value={server.birthdayChannelId ?? ''}
          disabled={busy}
          onChange={async (event) => {
            setBusy(true);
            try {
              await put(`/servers/${server.id}/birthday-channel`, { channelId: event.target.value || null });
              onChanged();
              notify(
                event.target.value ? 'Birthdays will be announced there' : 'Birthday announcements are off',
              );
            } catch (error) {
              notify(error instanceof Error ? error.message : 'Could not save it');
            } finally {
              setBusy(false);
            }
          }}
        >
          <option value="">Nowhere (off)</option>
          {textChannels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              #{channel.name}
            </option>
          ))}
        </Select>
      </label>
      <p className="settings-help">
        On a member’s birthday (in the morning, by the server’s clock) Orbit says so there — only for people
        who let it, and never with their age.
      </p>
    </section>
  );
}

/** Settings → Help (the person who runs the server): accounts locked by the age check, with Unlock. */
export function LockedAccounts() {
  const queryClient = useQueryClient();
  const locked = useQuery({
    queryKey: ['locked-accounts'],
    queryFn: () => api<{ user: User; reason: string; lockedAt: number }[]>('/locked-accounts'),
  });
  if (!locked.data?.length) return null;
  return (
    <section className="settings-card locked-accounts" aria-label="Locked accounts">
      <h4 className="appearance-subhead">
        <Lock size={14} aria-hidden="true" /> Locked accounts
      </h4>
      <p className="settings-help">
        These people said they were under 13. If someone typed the wrong date, unlock them — they’ll be asked
        again.
      </p>
      {locked.data.map((entry) => (
        <div key={entry.user.id} className="locked-account">
          <Avatar user={entry.user} size="small" />
          <span>
            <strong>{entry.user.displayName}</strong> @{entry.user.username}
            <small> · locked {new Date(entry.lockedAt).toLocaleDateString()}</small>
          </span>
          <Button
            className="secondary-button"
            onClick={async () => {
              try {
                await post(`/locked-accounts/${entry.user.id}/unlock`, {});
                void queryClient.invalidateQueries({ queryKey: ['locked-accounts'] });
                notify(`${entry.user.displayName} can sign in again`);
              } catch (error) {
                notify(error instanceof Error ? error.message : 'Could not unlock');
              }
            }}
          >
            <Unlock size={14} /> Unlock
          </Button>
        </div>
      ))}
    </section>
  );
}

// ── #11 Status presets ──
type Preset = { id: string; label: string; emoji: string; dnd?: boolean };
const BUILT_IN: Preset[] = [
  { id: 'studying', label: 'Studying', emoji: '📚' },
  { id: 'gaming', label: 'Gaming', emoji: '🎮' },
  { id: 'dnd', label: 'Do not disturb', emoji: '⛔', dnd: true },
  { id: 'working', label: 'Working', emoji: '💼' },
  { id: 'sleeping', label: 'Sleeping', emoji: '😴', dnd: true },
];
const DURATIONS = [
  { label: '30 minutes', minutes: 30 },
  { label: '1 hour', minutes: 60 },
  { label: '2 hours', minutes: 120 },
  { label: '4 hours', minutes: 240 },
  { label: 'Until tomorrow', minutes: -1 },
  { label: 'Don’t clear', minutes: 0 },
];
const presetsKey = (userId: string) => `orbit-status-presets:${userId}`;
function savedPresets(userId: string): Preset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(presetsKey(userId)) ?? '[]') as Preset[];
    return Array.isArray(raw) ? raw.filter((item) => item && typeof item.label === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}
/** When "Until tomorrow" ends: tomorrow at 06:00. */
function untilTomorrow(now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 6, 0).getTime();
}

/** Set a status: Studying, Gaming, Do not disturb … (or your own), cleared by itself after a while. */
export function StatusDialog({
  me,
  open,
  onOpenChange,
}: {
  me: User;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const [custom, setCustom] = useState<Preset[]>(() => savedPresets(me.id));
  const [chosen, setChosen] = useState<Preset | null>(null);
  const [text, setText] = useState('');
  const [emoji, setEmoji] = useState('✨');
  const [dnd, setDnd] = useState(false);
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setCustom(savedPresets(me.id));
    setChosen(null);
    setText('');
  }, [open, me.id]);
  const pick = (preset: Preset) => {
    setChosen(preset);
    setText(preset.label);
    setEmoji(preset.emoji);
    setDnd(!!preset.dnd);
  };
  async function apply(clear = false) {
    const label = text.trim();
    if (!clear && !label) return notify('Pick a status or type one.');
    const now = Date.now();
    // Statuses end within a week (the host's limit); "Don't clear" keeps the words, not Do not disturb.
    const until = minutes === -1 ? untilTomorrow() : minutes > 0 ? now + minutes * 60_000 : null;
    setBusy(true);
    try {
      await patch(
        '/me',
        clear
          ? {
              activityText: '',
              activityExpiresAt: null,
              ...(me.status === 'dnd' ? { status: 'online' } : {}),
            }
          : {
              activityText: `${emoji} ${label}`.slice(0, 80),
              activityExpiresAt: until && until - now <= 30 * 86_400_000 ? until : null,
              ...(dnd
                ? { status: 'dnd', statusUntil: until && until - now <= 7 * 86_400_000 ? until : null }
                : me.status === 'dnd'
                  ? { status: 'online' }
                  : {}),
            },
      );
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
      onOpenChange(false);
      notify(clear ? 'Status cleared' : `Status set: ${emoji} ${label}`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not set your status');
    } finally {
      setBusy(false);
    }
  }
  function saveAsPreset() {
    const label = text.trim();
    if (!label) return;
    const next = [
      { id: crypto.randomUUID(), label: label.slice(0, 40), emoji, dnd },
      ...custom.filter((item) => item.label !== label),
    ].slice(0, 8);
    try {
      localStorage.setItem(presetsKey(me.id), JSON.stringify(next));
    } catch {
      return notify(onThisDevice('Could not save it on this PC'));
    }
    setCustom(next);
    notify('Saved to your statuses');
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Set a status" className="status-dialog">
      <div className="modal-form">
        <div className="status-presets">
          {[...BUILT_IN, ...custom].map((preset) => {
            return (
              <button
                key={preset.id}
                type="button"
                className="status-preset"
                data-active={chosen?.id === preset.id || undefined}
                onClick={() => pick(preset)}
              >
                <span aria-hidden="true">{preset.emoji}</span>
                {preset.label}
                {preset.dnd && <small>silences notifications</small>}
              </button>
            );
          })}
        </div>
        <div className="status-custom">
          <input
            className="status-emoji-input"
            value={emoji}
            maxLength={4}
            aria-label="Emoji"
            onChange={(event) => setEmoji(event.target.value)}
          />
          <input
            value={text}
            maxLength={60}
            placeholder="Or type your own…"
            aria-label="Status"
            onChange={(event) => {
              setText(event.target.value);
              setChosen(null);
            }}
          />
        </div>
        <label className="private-channel-choice">
          <input type="checkbox" checked={dnd} onChange={(event) => setDnd(event.target.checked)} />
          <span>
            Do not disturb while it lasts
            <small>
              No sounds or pop-ups; your dot turns red. It goes back by itself when the status ends.
            </small>
          </span>
        </label>
        <label className="field">
          <span>CLEAR AFTER</span>
          <Select value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
            {DURATIONS.map((entry) => (
              <option key={entry.label} value={entry.minutes}>
                {entry.label}
              </option>
            ))}
          </Select>
        </label>
        <div className="status-actions">
          <Button className="text-button" disabled={busy || !text.trim()} onClick={saveAsPreset}>
            Save as one of my statuses
          </Button>
          <Button className="secondary-button" disabled={busy} onClick={() => void apply(true)}>
            Clear status
          </Button>
          <Button className="primary-button" disabled={busy || !text.trim()} onClick={() => void apply()}>
            {busy ? 'Saving…' : 'Set status'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

