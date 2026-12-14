// 0.81 (Day 1, bot builder): a bot's post in a channel, and Server settings → Bots (owners and admins).
import { useContext, useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { BOT_LIMITS, type ServerBot } from '../shared/bots';
import type { Server, User } from '../shared/types';
import { api, post, put, remove } from './api';
import { confirmAction } from './overlays';
import { LoadingSpot } from './OrbitBrand';
import { shownName } from './people';
import { Select } from './pickers';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { FeaturesContext } from './workspace/shared';
import './bots.css';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const failed = (error: unknown, fallback: string) =>
  notify(error instanceof Error ? error.message : fallback);
const PLAIN_NOTE = 'A bot’s posts are written by this server, so they aren’t end-to-end encrypted.';

// 0.81 (release): a bot's post is stored under the server owner; everywhere it shows (the chat, search, pins, replies,
// threads, saved messages, the inbox) it is the bot's — never the owner's.
type Authored = { author: User; bot?: { name: string } };
/** Who a message or reply preview shows as. */
export const authorName = (item: Authored) => item.bot?.name ?? shownName(item.author);
export function AuthorAvatar({ item, size }: { item: Authored; size?: 'small' }) {
  return item.bot ? (
    <span className={`bot-avatar${size ? ' bot-avatar-small' : ''}`} aria-hidden="true">
      <Bot size={size ? 15 : 20} />
    </span>
  ) : (
    <Avatar user={item.author} size={size} />
  );
}
/** A bot post's name line: the bot's name, a BOT tag and that it isn't end-to-end encrypted. */
export function BotAuthor({ name }: { name: string }) {
  return (
    <>
      <strong className="bot-name">{name}</strong>
      <span className="bot-tag">BOT</span>
      <small className="bot-plain" title={PLAIN_NOTE}>
        Not end-to-end encrypted
      </small>
    </>
  );
}

type Draft = Omit<ServerBot, 'id'>;
const BLANK: Draft = {
  name: '',
  enabled: true,
  trigger: 'join',
  keywords: [],
  channelIds: [],
  scheduleTime: '09:00',
  scheduleDays: [0, 1, 2, 3, 4, 5, 6],
  timeZone: null,
  postChannelId: null,
  postText: '',
  roleId: null,
};
// Monday first; the numbers are JavaScript's (0 = Sunday).
const WEEKDAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const;
const draftOf = ({ id: _id, ...draft }: ServerBot): Draft => draft;
const toggled = <T,>(list: T[], item: T) =>
  list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item];

function summary(bot: ServerBot, server: Server) {
  const when =
    bot.trigger === 'join'
      ? 'When someone joins'
      : bot.trigger === 'keyword'
        ? `When someone says ${bot.keywords.join(', ')}`
        : `${
            bot.scheduleDays.length === 7
              ? 'Every day'
              : WEEKDAYS.filter(([day]) => bot.scheduleDays.includes(day))
                  .map(([, label]) => label)
                  .join(', ')
          } at ${bot.scheduleTime} (${bot.timeZone})`;
  const channel = server.channels.find((entry) => entry.id === bot.postChannelId);
  const role = server.roles.find((entry) => entry.id === bot.roleId);
  const then = [channel && `posts in #${channel.name}`, role && `gives ${role.name}`].filter(Boolean);
  return `${when}: ${then.length ? then.join(' and ') : 'does nothing (its channel or role is gone)'}`;
}

/** Server settings → Bots: a list with on/off, Edit and Delete, and the editor for a new or changed bot. */
export function BotSettings({ server, onChanged }: { server: Server; onChanged: () => void }) {
  const on = useContext(FeaturesContext).includes('bots') && server.role !== 'member';
  const [bots, setBots] = useState<ServerBot[] | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<ServerBot[]>(`/servers/${server.id}/bots`)
      .then(setBots)
      .catch((error) => failed(error, 'Could not load the bots'));
  useEffect(() => {
    if (on) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload only for another server
  }, [on, server.id]);
  if (!on) return null;

  async function save(id: string | null, draft: Draft, done: string) {
    setBusy(true);
    try {
      await (id ? put(`/servers/${server.id}/bots/${id}`, draft) : post(`/servers/${server.id}/bots`, draft));
      setEditing(null);
      await load();
      onChanged();
      notify(done);
    } catch (error) {
      failed(error, 'Could not save the bot');
    } finally {
      setBusy(false);
    }
  }
  async function drop(bot: ServerBot) {
    if (!(await confirmAction({ title: `Delete ${bot.name}?`, confirmLabel: 'Delete', danger: true })))
      return;
    try {
      await remove(`/servers/${server.id}/bots/${bot.id}`);
      await load();
      onChanged();
      notify('Bot deleted');
    } catch (error) {
      failed(error, 'Could not delete the bot');
    }
  }
  return (
    <section className="settings-card bot-settings" aria-label="Bots">
      <h3>Bots</h3>
      <p className="settings-help">
        Bots greet new members, answer a word or post on a schedule — and can give a role. Their posts are
        written by this server, so they aren’t end-to-end encrypted. A bot runs at most{' '}
        {BOT_LIMITS.runsPerMinute} times a minute, and bots never answer each other.
      </p>
      {bots === null ? (
        <LoadingSpot label="Loading bots" compact />
      ) : (
        <ul className="bot-list" aria-label="This server’s bots">
          {!bots.length && <li className="settings-help">No bots yet.</li>}
          {bots.map((bot) => (
            <li key={bot.id} className="bot-item">
              <label className="private-channel-choice">
                <input
                  type="checkbox"
                  role="switch"
                  checked={bot.enabled}
                  disabled={busy}
                  aria-label={bot.name}
                  onChange={(event) =>
                    void save(
                      bot.id,
                      { ...draftOf(bot), enabled: event.target.checked },
                      event.target.checked ? `${bot.name} is on` : `${bot.name} is off`,
                    )
                  }
                />
                <span>
                  {bot.name}
                  <small>{summary(bot, server)}</small>
                </span>
              </label>
              <div className="settings-actions">
                <Button
                  aria-label={`Edit ${bot.name}`}
                  disabled={busy}
                  onClick={() => setEditing({ id: bot.id, draft: draftOf(bot) })}
                >
                  Edit
                </Button>
                <Button
                  className="danger-button"
                  aria-label={`Delete ${bot.name}`}
                  disabled={busy}
                  onClick={() => void drop(bot)}
                >
                  Delete
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <BotEditor
          key={editing.id ?? 'new'}
          server={server}
          initial={editing.draft}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSave={(draft) => void save(editing.id, draft, 'Bot saved')}
        />
      ) : (
        bots &&
        bots.length < BOT_LIMITS.bots && (
          <div className="settings-actions">
            <Button className="primary-button" onClick={() => setEditing({ id: null, draft: BLANK })}>
              New bot
            </Button>
          </div>
        )
      )}
    </section>
  );
}

function BotEditor({
  server,
  initial,
  busy,
  onCancel,
  onSave,
}: {
  server: Server;
  initial: Draft;
  busy: boolean;
  onCancel: () => void;
  onSave: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [words, setWords] = useState(initial.keywords.join('\n'));
  const set = (change: Partial<Draft>) => setDraft((current) => ({ ...current, ...change }));
  const textChannels = server.channels.filter((channel) => channel.type === 'text');
  const schedule = draft.trigger === 'schedule';
  function submit() {
    // A schedule has nobody to give a role to (the role box is hidden then).
    const roleId = schedule ? null : draft.roleId;
    if (!draft.name.trim()) return notify('Give the bot a name.');
    if (!draft.postChannelId && !roleId)
      return notify('Choose what the bot does: post a message, give a role, or both.');
    if (draft.postChannelId && !draft.postText?.trim()) return notify('Write the message the bot posts.');
    const keywords = words
      .split(/[\n,]/)
      .map((word) => word.trim())
      .filter(Boolean);
    if (
      keywords.length > BOT_LIMITS.keywords ||
      keywords.some((word) => word.length > BOT_LIMITS.keywordLength)
    )
      return notify(`Up to ${BOT_LIMITS.keywords} words, each up to ${BOT_LIMITS.keywordLength} letters.`);
    onSave({
      ...draft,
      keywords,
      postText: draft.postChannelId ? draft.postText : null,
      roleId,
      // The schedule follows the clock of the admin who saves it in the editor.
      timeZone: schedule ? Intl.DateTimeFormat().resolvedOptions().timeZone : null,
    });
  }
  return (
    <form
      className="bot-editor"
      aria-label={initial.name ? `Edit ${initial.name}` : 'New bot'}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="field">
        <span>NAME</span>
        <input
          value={draft.name}
          maxLength={BOT_LIMITS.name}
          required
          onChange={(event) => set({ name: event.target.value })}
        />
      </label>
      <fieldset className="bot-choices">
        <legend>WHEN</legend>
        {(
          [
            ['join', 'Someone joins'],
            ['keyword', 'Someone says a word'],
            ['schedule', 'On a schedule'],
          ] as const
        ).map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="bot-trigger"
              checked={draft.trigger === value}
              onChange={() => set({ trigger: value })}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {draft.trigger === 'keyword' && (
        <>
          <label className="field">
            <span>WORDS</span>
            <textarea
              value={words}
              rows={3}
              placeholder={'One per line\nhelp'}
              onChange={(event) => setWords(event.target.value)}
            />
          </label>
          <p className="settings-help">
            Up to {BOT_LIMITS.keywords} words or short phrases, matched as whole words in any case. Members’
            apps check them before encrypting, so everyone in the server can see this list.
          </p>
          <fieldset className="bot-choices">
            <legend>ONLY IN THESE CHANNELS (NONE: EVERY TEXT CHANNEL)</legend>
            {textChannels.map((channel) => (
              <label key={channel.id}>
                <input
                  type="checkbox"
                  checked={draft.channelIds.includes(channel.id)}
                  onChange={() => set({ channelIds: toggled(draft.channelIds, channel.id) })}
                />
                #{channel.name}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {schedule && (
        <>
          <label className="field">
            <span>TIME (YOUR CLOCK)</span>
            <input
              type="time"
              required
              value={draft.scheduleTime ?? ''}
              onChange={(event) => set({ scheduleTime: event.target.value })}
            />
          </label>
          <fieldset className="bot-choices">
            <legend>DAYS</legend>
            {WEEKDAYS.map(([day, label]) => (
              <label key={day}>
                <input
                  type="checkbox"
                  checked={draft.scheduleDays.includes(day)}
                  onChange={() => set({ scheduleDays: toggled<number>(draft.scheduleDays, day) })}
                />
                {label}
              </label>
            ))}
          </fieldset>
        </>
      )}
      <label className="field">
        <span>THEN POST A MESSAGE IN</span>
        <Select
          value={draft.postChannelId ?? ''}
          onChange={(event) => set({ postChannelId: event.target.value || null })}
        >
          <option value="">Don’t post</option>
          {textChannels.map((channel) => (
            <option key={channel.id} value={channel.id}>
              #{channel.name}
            </option>
          ))}
        </Select>
      </label>
      {draft.postChannelId && (
        <>
          <label className="field">
            <span>MESSAGE</span>
            <textarea
              value={draft.postText ?? ''}
              rows={3}
              maxLength={BOT_LIMITS.text}
              placeholder="Welcome {user} to {server}!"
              aria-describedby="bot-text-hint"
              onChange={(event) => set({ postText: event.target.value })}
            />
          </label>
          <p id="bot-text-hint" className="settings-help">
            {'{user}'} = the person, {'{server}'} = the server name
          </p>
        </>
      )}
      {!schedule && (
        <label className="field">
          <span>AND/OR GIVE A ROLE</span>
          <Select
            value={draft.roleId ?? ''}
            onChange={(event) => set({ roleId: event.target.value || null })}
          >
            <option value="">No role</option>
            {server.roles.map((role) => (
              <option key={role.id} value={role.id}>
                {role.name}
              </option>
            ))}
          </Select>
        </label>
      )}
      <label className="private-channel-choice">
        <input
          type="checkbox"
          checked={draft.enabled}
          onChange={(event) => set({ enabled: event.target.checked })}
        />
        <span>Enabled</span>
      </label>
      <div className="settings-actions">
        <Button type="button" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" className="primary-button" disabled={busy}>
          {busy ? 'Saving…' : 'Save bot'}
        </Button>
      </div>
    </form>
  );
}
