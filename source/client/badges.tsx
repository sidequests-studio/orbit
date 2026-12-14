// 0.65 (Day 1): badges next to names. Servers make badges and give them to members (shown in that server, or
// everywhere if the holder wants), and everyone can pick a few titles for themselves from a fixed list.
import { createContext, useContext, useState, useSyncExternalStore } from 'react';
import { Award, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  BADGE_COLORS,
  BADGE_NAME_MAX,
  MAX_SERVER_BADGES,
  MAX_TITLES,
  TITLES,
  isBadgeEmoji,
} from '../shared/badges';
import type { Bootstrap, Server, ServerBadge, User } from '../shared/types';
import { patch, post, put, remove } from './api';
import './badges.css';
import { EmojiPicker } from './EmojiPicker';
import { confirmAction, type MenuItem } from './overlays';
import { Avatar } from './ui/Avatar';
import { arrowFocus } from './ui/arrowFocus';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export type ShownBadge = { key: string; emoji: string; name: string; color?: string; from?: string };

/**
 * What shows next to someone's name: in a server, the badges it gave them; then the server badges they show
 * everywhere; then their own titles.
 */
export function badgesOf(user: Pick<User, 'id' | 'titles' | 'badges'>, server?: Server | null): ShownBadge[] {
  const shown: ShownBadge[] = [];
  const seen = new Set<string>();
  for (const badge of server?.badges ?? []) {
    if (!badge.memberIds.includes(user.id)) continue;
    seen.add(badge.id);
    shown.push({ key: badge.id, emoji: badge.emoji, name: badge.name, color: badge.color, from: server!.name });
  }
  for (const badge of user.badges ?? []) {
    if (seen.has(badge.id)) continue;
    shown.push({ key: badge.id, emoji: badge.emoji, name: badge.name, color: badge.color, from: badge.server });
  }
  for (const id of user.titles ?? []) {
    const title = TITLES.find((choice) => choice.id === id);
    if (title) shown.push({ key: `title:${id}`, emoji: title.emoji, name: title.name });
  }
  return shown;
}
const describe = (badge: ShownBadge) => (badge.from ? `${badge.name} · from ${badge.from}` : badge.name);

// Settings → Appearance → "Show badges next to names" (on this PC, per account).
const shownKey = (userId: string) => `orbit-badges-off:${userId}`;
const listeners = new Set<() => void>();
const readShown = (userId: string) => {
  try {
    return localStorage.getItem(shownKey(userId)) !== '1';
  } catch {
    return true;
  }
};
export function useBadgesShown(userId: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => readShown(userId),
  );
}
export function setBadgesShown(userId: string, shown: boolean) {
  try {
    if (shown) localStorage.removeItem(shownKey(userId));
    else localStorage.setItem(shownKey(userId), '1');
  } catch {
    // Without storage the choice lasts until Orbit restarts.
  }
  listeners.forEach((listener) => listener());
}
/**
 * Whether badges show next to names (the switch), and the server you're in (its badges show there).
 * The Workspace provides it around everything it draws.
 */
export const BadgeContext = createContext<{ shown: boolean; server: Server | null }>({ shown: true, server: null });

/** The small badges after a name: a few emoji, the rest as "+2". */
export function NameBadges({ user, max = 3 }: { user: User; max?: number }) {
  const { shown, server } = useContext(BadgeContext);
  if (!shown) return null;
  const badges = badgesOf(user, server);
  if (!badges.length) return null;
  const extra = badges.slice(max);
  return (
    <span className="name-badges">
      {badges.slice(0, max).map((badge) => (
        <span
          key={badge.key}
          className="name-badge"
          data-title={badge.color ? undefined : ''}
          style={badge.color ? { ['--badge' as string]: badge.color } : undefined}
          title={describe(badge)}
          role="img"
          aria-label={describe(badge)}
        >
          {badge.emoji}
        </span>
      ))}
      {!!extra.length && (
        <span className="name-badge name-badge-more" title={extra.map(describe).join('\n')}>
          +{extra.length}
        </span>
      )}
    </span>
  );
}

/** Every badge with its name, for the profile card. */
export function BadgeChips({ user }: { user: User }) {
  const { shown, server } = useContext(BadgeContext);
  const badges = badgesOf(user, server);
  if (!shown || !badges.length) return null;
  return (
    <div className="badge-chips" aria-label="Badges">
      {badges.map((badge) => (
        <span
          key={badge.key}
          className="badge-chip"
          style={badge.color ? { ['--badge' as string]: badge.color } : undefined}
          title={badge.from ? `From ${badge.from}` : 'A title they picked'}
        >
          <span aria-hidden="true">{badge.emoji}</span> {badge.name}
        </span>
      ))}
    </div>
  );
}

/** Settings → Appearance: the switch for badges next to names. */
export function BadgesShownSetting({ userId }: { userId: string }) {
  const shown = useBadgesShown(userId);
  return (
    <label className="check-row">
      <input type="checkbox" checked={shown} onChange={(event) => setBadgesShown(userId, event.target.checked)} />
      Show badges next to names
    </label>
  );
}

/** Settings → Profile → Badges: your titles, and where each badge a server gave you shows. */
export function MyBadgesSettings({ data, onChanged }: { data: Bootstrap; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const picked = data.me.titles ?? [];
  const everywhere = new Set((data.me.badges ?? []).map((badge) => badge.id));
  const given = data.servers.flatMap((server) =>
    (server.badges ?? [])
      .filter((badge) => badge.memberIds.includes(data.me.id))
      .map((badge) => ({ badge, server })),
  );
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      onChanged();
    } catch (error) {
      notify(errorText(error, fallback));
    } finally {
      setBusy(false);
    }
  };
  const toggleTitle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((title) => title !== id) : [...picked, id];
    if (next.length > MAX_TITLES) {
      notify(`Pick up to ${MAX_TITLES} titles — take one off first.`);
      return;
    }
    void run(() => put('/me/titles', { titles: next }), 'Could not save your titles');
  };
  return (
    <section className="settings-card" aria-label="Badges">
      <h3>Badges</h3>
      <p className="settings-help">
        Pick up to {MAX_TITLES} titles. They show next to your name everywhere, after any badges servers gave you.
      </p>
      <div className="title-grid" role="group" aria-label="Titles">
        {TITLES.map((title) => (
          <button
            key={title.id}
            type="button"
            className="title-choice"
            aria-pressed={picked.includes(title.id)}
            disabled={busy}
            onClick={() => toggleTitle(title.id)}
          >
            <span aria-hidden="true">{title.emoji}</span> {title.name}
          </button>
        ))}
      </div>
      <h4 className="settings-subheading">From servers</h4>
      {given.length ? (
        <ul className="my-badge-list">
          {given.map(({ badge, server }) => (
            <li key={badge.id}>
              <span className="badge-chip" style={{ ['--badge' as string]: badge.color }}>
                <span aria-hidden="true">{badge.emoji}</span> {badge.name}
              </span>
              <small>{server.name}</small>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={everywhere.has(badge.id)}
                  disabled={busy}
                  onChange={(event) => {
                    const value = event.target.checked;
                    void run(
                      () => patch(`/me/badges/${badge.id}`, { everywhere: value }),
                      'Could not change where it shows',
                    );
                  }}
                />
                Show everywhere
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <p className="settings-help">
          No server has given you a badge yet. A badge from a server shows only in that server unless you switch
          on "Show everywhere".
        </p>
      )}
    </section>
  );
}

const QUICK_EMOJI = ['🏆', '⭐', '👑', '🔥', '💎', '🎖️', '🛡️', '⚡', '🎮', '🎨', '🎵', '💬', '🤝', '🌟', '🚀', '❤️'];

/** Make or change a badge: name, one emoji and a colour. */
function BadgeEditor({
  initial,
  saveLabel,
  onSave,
  onCancel,
}: {
  initial?: Pick<ServerBadge, 'name' | 'emoji' | 'color'>;
  saveLabel: string;
  onSave: (value: { name: string; emoji: string; color: string }) => Promise<void>;
  onCancel?: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [emoji, setEmoji] = useState(initial?.emoji ?? QUICK_EMOJI[0]);
  const [color, setColor] = useState(initial?.color ?? BADGE_COLORS[0]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const valid = !!name.trim() && name.trim().length <= BADGE_NAME_MAX && isBadgeEmoji(emoji);
  return (
    <form
      className="badge-editor"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        try {
          await onSave({ name: name.trim(), emoji, color });
          if (!initial) setName('');
        } catch (error) {
          notify(errorText(error, 'Could not save the badge'));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="badge-editor-top">
        <span className="badge-chip badge-preview" style={{ ['--badge' as string]: color }} aria-label="Preview">
          <span aria-hidden="true">{emoji}</span> {name.trim() || 'Badge name'}
        </span>
        <label className="field badge-name-field">
          <span>NAME</span>
          <input
            value={name}
            maxLength={BADGE_NAME_MAX}
            placeholder="e.g. Founder, Event winner"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
      </div>
      <div className="badge-emoji-row" role="radiogroup" aria-label="Emoji" onKeyDown={arrowFocus}>
        {QUICK_EMOJI.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={emoji === choice}
            className="badge-emoji"
            onClick={() => setEmoji(choice)}
          >
            {choice}
          </button>
        ))}
        <Button type="button" className="secondary-button badge-more-emoji" onClick={() => setMore((open) => !open)}>
          {more ? 'Close' : 'More emoji'}
        </Button>
      </div>
      {more && (
        <div className="badge-emoji-picker">
          <EmojiPicker
            selected={[emoji]}
            onPick={(symbol) => {
              if (isBadgeEmoji(symbol)) setEmoji(symbol);
              setMore(false);
            }}
            onClose={() => setMore(false)}
          />
        </div>
      )}
      <div className="swatches" role="radiogroup" aria-label="Colour" onKeyDown={arrowFocus}>
        {BADGE_COLORS.map((choice) => (
          <button
            key={choice}
            type="button"
            role="radio"
            aria-checked={color === choice}
            aria-label={`Colour ${choice}`}
            className="swatch"
            style={{ background: choice }}
            onClick={() => setColor(choice)}
          />
        ))}
      </div>
      <div className="badge-editor-actions">
        {onCancel && (
          <Button type="button" className="secondary-button" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" className="primary-button" disabled={!valid || busy}>
          {busy ? 'Saving…' : saveLabel}
        </Button>
      </div>
    </form>
  );
}

/** Server settings → Badges: make badges, and give them to members (or take them back). */
export function ServerBadgesSettings({
  server,
  members,
  onChanged,
}: {
  server: Server;
  members: User[];
  onChanged: () => Promise<unknown> | void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [giving, setGiving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!server.badges) return null;
  const badges = server.badges;
  const run = async (action: () => Promise<unknown>, fallback: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      await onChanged();
    } catch (error) {
      notify(errorText(error, fallback));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-card" aria-label="Badges">
      <h3>Badges</h3>
      <p className="settings-help">
        Make badges and give them to members. They show next to their name in this server; each member can choose
        to show a badge everywhere. Up to {MAX_SERVER_BADGES} badges.
      </p>
      {badges.length < MAX_SERVER_BADGES && (
        <BadgeEditor
          saveLabel="Make badge"
          onSave={async (value) => {
            await post(`/servers/${server.id}/badges`, value);
            await onChanged();
            notify(`Made the ${value.name} badge`);
          }}
        />
      )}
      <ul className="server-badge-list">
        {badges.map((badge) => {
          const holders = members.filter((member) => badge.memberIds.includes(member.id));
          return (
            <li key={badge.id}>
              {editing === badge.id ? (
                <BadgeEditor
                  initial={badge}
                  saveLabel="Save badge"
                  onCancel={() => setEditing(null)}
                  onSave={async (value) => {
                    await patch(`/servers/${server.id}/badges/${badge.id}`, value);
                    await onChanged();
                    setEditing(null);
                  }}
                />
              ) : (
                <div className="server-badge-row">
                  <span className="badge-chip" style={{ ['--badge' as string]: badge.color }}>
                    <span aria-hidden="true">{badge.emoji}</span> {badge.name}
                  </span>
                  <small>
                    {badge.memberIds.length
                      ? `${badge.memberIds.length} ${badge.memberIds.length === 1 ? 'member has' : 'members have'} it`
                      : 'Nobody has it yet'}
                  </small>
                  <span className="server-badge-actions">
                    <Button
                      className="secondary-button"
                      aria-expanded={giving === badge.id}
                      onClick={() => setGiving((open) => (open === badge.id ? null : badge.id))}
                    >
                      <Plus size={14} /> Give
                    </Button>
                    <IconButton title="Change the badge" onClick={() => setEditing(badge.id)}>
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton
                      className="danger"
                      title="Delete the badge"
                      disabled={busy}
                      onClick={async () => {
                        if (
                          !(await confirmAction({
                            title: `Delete the ${badge.name} badge?`,
                            body: 'Everyone who has it loses it, here and everywhere they showed it.',
                            confirmLabel: 'Delete badge',
                            danger: true,
                          }))
                        )
                          return;
                        void run(() => remove(`/servers/${server.id}/badges/${badge.id}`), 'Could not delete the badge');
                      }}
                    >
                      <Trash2 size={14} />
                    </IconButton>
                  </span>
                </div>
              )}
              {!!holders.length && editing !== badge.id && (
                <div className="badge-holders">
                  {holders.map((member) => (
                    <span key={member.id} className="badge-holder">
                      <Avatar user={member} size="small" /> {member.displayName}
                      <button
                        type="button"
                        aria-label={`Take the badge from ${member.displayName}`}
                        title="Take it back"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => remove(`/servers/${server.id}/badges/${badge.id}/holders/${member.id}`),
                            'Could not take the badge back',
                          )
                        }
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {giving === badge.id && (
                <div className="badge-give-list" role="group" aria-label={`Give ${badge.name}`}>
                  {members
                    .filter((member) => !badge.memberIds.includes(member.id))
                    .map((member) => (
                      <button
                        key={member.id}
                        type="button"
                        className="badge-give-member"
                        disabled={busy}
                        onClick={() =>
                          void run(
                            () => put(`/servers/${server.id}/badges/${badge.id}/holders/${member.id}`, {}),
                            'Could not give the badge',
                          )
                        }
                      >
                        <Avatar user={member} size="small" /> {member.displayName}
                      </button>
                    ))}
                  {members.every((member) => badge.memberIds.includes(member.id)) && (
                    <p className="settings-help">Everyone here has it.</p>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The member menu's "Badges ›": give or take this server's badges (owners and admins). */
export function badgeMenu(server: Server, member: User, onChanged: () => void): MenuItem | false {
  if (!server.badges?.length || server.role === 'member') return false;
  return {
    type: 'group',
    label: 'Badges',
    icon: <Award size={16} />,
    items: server.badges.map((badge) => {
      const has = badge.memberIds.includes(member.id);
      return {
        type: 'check' as const,
        label: `${badge.emoji} ${badge.name}`,
        checked: has,
        keepOpen: true,
        onSelect: async () => {
          try {
            const path = `/servers/${server.id}/badges/${badge.id}/holders/${member.id}`;
            await (has ? remove(path) : put(path, {}));
            onChanged();
            notify(has ? `Took ${badge.name} from ${member.displayName}` : `Gave ${badge.name} to ${member.displayName}`);
          } catch (error) {
            notify(errorText(error, 'Could not change the badge'));
          }
        },
      };
    }),
  };
}
