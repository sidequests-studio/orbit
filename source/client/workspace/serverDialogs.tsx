// 0.78 (Day 2 item 14): split out of Workspace.tsx — server settings, roles, invites, bans, channel and permission dialogs, new chat and new server.
import { FeaturesContext, type ServerMember, date, time } from './shared';
import { SettingsNav, SETTINGS_SECTIONS } from './settings';
import {
  type Server,
  type User,
  type Channel,
  type Bootstrap,
  type ChannelPermissionOverride,
  type PermissionDecision,
} from '../../shared/types';
import { useState, useRef, useContext, useEffect, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, patch, remove, post, put } from '../api';
import { Modal } from '../ui/Modal';
import { TextField } from '../ui/TextField';
import { Button } from '../ui/button';
import { arrowFocus } from '../ui/arrowFocus';
import { initials, Avatar } from '../ui/Avatar';
import { ServerThemeSettings } from '../serverTheme';
import { TemplateSettings, TemplateChoice } from '../serverTemplates';
import { ServerBadgesSettings } from '../badges';
import { BirthdayChannelSetting, NicknameRuleSetting } from '../people';
import { JoinRulesSettings, type InviteChoice, InviteOptions, joinWithInvite } from '../ServerAccess';
import {
  RulesSettings,
  FilterSettings,
  ReportsPanel,
  InviteJoinsPanel,
  ServerStatsPanel,
} from '../ServerModeration';
import { AuditLog } from '../AuditLog';
import { confirmAction, copyText } from '../overlays';
import { LoadingSpot } from '../OrbitBrand';
import { Select } from '../pickers';
import { Textarea } from '../ui/textarea';
import { ChannelModeSettings } from '../Forum';
import { ChannelRuleSettings } from '../channelRules';
import { Input } from '../ui/input';
import { inviteLink, inviteCodeOf } from '../inviteLinks';
import {
  Settings,
  Palette,
  LayoutTemplate,
  Award,
  Cake,
  Sparkles,
  UserPlus,
  FileText,
  Shield,
  Flag,
  BarChart3,
  Ban,
  Bot,
  Sticker,
} from 'lucide-react';
import { BotSettings } from '../bots';
import { ServerStickerSettings } from '../serverStickers';
import { ROLE_COLORS } from '../../shared/roleColors';
import { knownPeople, typedUsername } from '../knownPeople';

/** 0.81: a yes/no setting of a role. */
function RoleChoice({
  checked,
  disabled,
  label,
  hint,
  onChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  hint: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="private-channel-choice">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span>
        {label}
        <small>{hint}</small>
      </span>
    </label>
  );
}

export function ServerSettingsDialog({
  server,
  userId,
  open,
  onOpenChange,
  onChanged,
  notify,
}: {
  server: Server;
  userId: string;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onChanged: () => Promise<void>;
  notify: (text: string) => void;
}) {
  const [name, setName] = useState(server.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const templatesOn = useContext(FeaturesContext).includes('server-templates');
  // 0.65 (Day 1): members, to give them badges.
  const membersQuery = useQuery({
    queryKey: ['members', server.id],
    queryFn: () => api<ServerMember[]>(`/servers/${server.id}/members`),
    enabled: open && !!server.badges,
  });
  const iconInput = useRef<HTMLInputElement>(null);
  async function setIcon(file: File | null) {
    if (file && file.size > 25 * 1024 * 1024) {
      notify('Server pictures must be 25 MiB or smaller.');
      return;
    }
    setBusy(true);
    try {
      let iconId: string | null = null;
      if (file) {
        const form = new FormData();
        form.append('file', file);
        iconId = (await api<{ id: string }>('/uploads', { method: 'POST', body: form })).id;
      }
      await patch(`/servers/${server.id}`, { iconId });
      await onChanged();
      notify(file ? 'Server picture updated' : 'Server picture removed');
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not change the server picture');
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (open) {
      setName(server.name);
      setError('');
    }
  }, [open, server.name]);
  async function save(event: FormEvent) {
    event.preventDefault();
    const nextName = name.trim();
    if (busy || nextName.length < 2 || nextName.length > 60 || nextName === server.name) return;
    setBusy(true);
    setError('');
    try {
      await patch(`/servers/${server.id}`, { name: nextName });
      await onChanged();
      onOpenChange(false);
      notify('Server name updated');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not update server name');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Server settings · ${server.name}`}
      className="user-settings-dialog server-settings-dialog"
    >
      <SettingsNav body={bodyRef} known={SERVER_SETTINGS_SECTIONS} firstTitle="Overview" />
      <div className="settings-body" ref={bodyRef}>
        <form className="modal-form" onSubmit={(event) => void save(event)}>
          <TextField label="SERVER NAME" value={name} onChange={setName} />
          <p className="settings-help">Use 2 to 60 characters.</p>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <Button
            className="primary-button"
            type="submit"
            disabled={
              busy || name.trim().length < 2 || name.trim().length > 60 || name.trim() === server.name
            }
          >
            {busy ? 'Saving…' : 'Save server name'}
          </Button>
        </form>
        {/* 0.65 (Day 1): only on hosts that send server pictures. */}
        {'iconUrl' in server && (
          <div className="server-icon-setting">
            <span className="server-icon-preview" aria-hidden="true">
              {server.iconUrl ? <img src={server.iconUrl} alt="" draggable={false} /> : initials(server.name)}
            </span>
            <div>
              <strong>Server picture</strong>
              <p className="settings-help">Everyone in the server sees it in the server bar.</p>
              <div className="server-icon-actions">
                <Button
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => iconInput.current?.click()}
                >
                  {server.iconUrl ? 'Change picture' : 'Add a picture'}
                </Button>
                {server.iconUrl && (
                  <Button className="secondary-button" disabled={busy} onClick={() => void setIcon(null)}>
                    Remove
                  </Button>
                )}
              </div>
            </div>
            <input
              ref={iconInput}
              type="file"
              hidden
              accept="image/png,image/jpeg,image/gif,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void setIcon(file);
              }}
            />
          </div>
        )}
        {/* 0.57 (#3, #17): only on hosts that send server themes. */}
        {open && server.role !== 'member' && 'theme' in server && (
          <ServerThemeSettings server={server} onChanged={onChanged} notify={notify} />
        )}
        {/* 0.66 (old plan #10): owners publish the server's layout as a template. */}
        {open && server.role === 'owner' && templatesOn && (
          <TemplateSettings server={server} notify={notify} />
        )}
        {open && server.role !== 'member' && (
          <ServerBadgesSettings
            server={server}
            members={(membersQuery.data ?? []).map((member) => member.user)}
            onChanged={onChanged}
          />
        )}
        {open && server.role !== 'member' && (
          <BirthdayChannelSetting server={server} onChanged={() => void onChanged()} />
        )}
        {open && server.role !== 'member' && (
          <NicknameRuleSetting server={server} onChanged={() => void onChanged()} />
        )}
        {/* 0.59 (#27): approval and a question for new members. */}
        {open && server.role !== 'member' && (
          <JoinRulesSettings server={server} onChanged={() => void onChanged()} />
        )}
        {/* 0.62 (#12, #21, #22, #14) */}
        {open && server.role !== 'member' && (
          <RulesSettings server={server} onChanged={() => void onChanged()} />
        )}
        {/* 0.81 (Day 1, bot builder) */}
        {open && <BotSettings server={server} onChanged={() => void onChanged()} />}
        {/* 0.81 (release) */}
        {open && <ServerStickerSettings server={server} onChanged={() => void onChanged()} />}
        {/* 0.76 (Day 2 item 10) */}
        {open && server.role !== 'member' && (
          <FilterSettings server={server} onChanged={() => void onChanged()} />
        )}
        {open && server.role !== 'member' && (
          <ReportsPanel
            server={server}
            onOpen={(report) => {
              onOpenChange(false);
              window.dispatchEvent(
                new CustomEvent('orbit:open-message', {
                  detail: { scopeType: 'channel', scopeId: report.channelId, id: report.messageId },
                }),
              );
            }}
          />
        )}
        {open && server.role !== 'member' && <InviteJoinsPanel server={server} />}
        {open && server.role !== 'member' && <ServerStatsPanel server={server} />}
        <ServerBansPanel server={server} notify={notify} />
        {open && <AuditLog serverId={server.id} userId={userId} />}
      </div>
    </Modal>
  );
}

type ServerBan = {
  user: User;
  actorName: string;
  reason: string;
  createdAt: number;
  expiresAt?: number | null;
};

/** 0.51: "ends in 3 h", "ends in 2 days", or "permanent". */
function banEnds(expiresAt?: number | null) {
  if (!expiresAt) return 'permanent';
  const minutes = Math.max(1, Math.ceil((expiresAt - Date.now()) / 60_000));
  if (minutes < 60) return `ends in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `ends in ${hours} h`;
  return `ends ${new Date(expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

function ServerBansPanel({ server, notify }: { server: Server; notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const bans = useQuery({
    queryKey: ['bans', server.id],
    queryFn: () => api<ServerBan[]>(`/servers/${server.id}/bans`),
  });
  async function unban(item: ServerBan) {
    if (busy) return;
    const confirmed = await confirmAction({
      title: `Unban ${item.user.displayName}?`,
      body: 'They will need a new invite to rejoin.',
      confirmLabel: 'Unban',
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await remove(`/servers/${server.id}/bans/${item.user.id}`);
      await queryClient.invalidateQueries({ queryKey: ['bans', server.id] });
      notify('Member unbanned');
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Could not remove the ban');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="server-bans" aria-label="Banned members">
      <h3>Banned members</h3>
      <p className="settings-help">
        Banned accounts cannot join with any server invite until their ban ends. Unbanning does not restore
        membership or roles.
      </p>
      {bans.isPending && <LoadingSpot label="Loading bans" compact />}
      {bans.error && (
        <div className="message-error">
          Could not load bans.<Button onClick={() => void bans.refetch()}>Retry</Button>
        </div>
      )}
      {bans.data?.length === 0 && <p className="sidebar-hint">No banned members.</p>}
      <div className="server-ban-list">
        {bans.data?.map((item) => (
          <div className="server-ban-row" key={item.user.id}>
            <div>
              <strong>{item.user.displayName}</strong>
              <small>
                @{item.user.username} · {date(item.createdAt)} · by {item.actorName}
                {item.expiresAt !== undefined && (
                  <span className={`ban-ends${item.expiresAt ? '' : ' permanent'}`}>
                    {' '}
                    · {banEnds(item.expiresAt)}
                  </span>
                )}
              </small>
              {item.reason && <p>{item.reason}</p>}
            </div>
            <Button
              disabled={busy}
              aria-label={`Unban ${item.user.displayName}`}
              onClick={() => void unban(item)}
            >
              Unban
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

const BAN_LENGTHS: { label: string; minutes: number | null }[] = [
  { label: '10 min', minutes: 10 },
  { label: '1 hour', minutes: 60 },
  { label: '1 day', minutes: 24 * 60 },
  { label: '1 week', minutes: 7 * 24 * 60 },
  { label: 'Forever', minutes: null },
];

const BAN_UNITS = { minutes: 1, hours: 60, days: 24 * 60 } as const;

export function BanMemberDialog({
  server,
  user,
  lengthSupported = false,
  onClose,
  onChanged,
  notify,
}: {
  server: Server;
  user: User;
  /** 0.51 hosts: timed bans. */
  lengthSupported?: boolean;
  onClose: () => void;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState('');
  // 0.51: how long — a preset, or a custom number of minutes/hours/days.
  const [length, setLength] = useState<number | null | 'custom'>(null);
  const [customAmount, setCustomAmount] = useState('3');
  const [customUnit, setCustomUnit] = useState<keyof typeof BAN_UNITS>('days');
  const customMinutes = Math.round(Number(customAmount) * BAN_UNITS[customUnit]);
  const customValid =
    Number.isFinite(customMinutes) && customMinutes >= 1 && customMinutes <= 5 * 365 * 24 * 60;
  const minutes = length === 'custom' ? (customValid ? customMinutes : null) : length;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  async function ban(event: FormEvent) {
    event.preventDefault();
    if (pending.current || (lengthSupported && length === 'custom' && !customValid)) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await api(`/servers/${server.id}/bans/${user.id}`, {
        method: 'PUT',
        body: JSON.stringify(lengthSupported ? { reason, minutes: minutes ?? null } : { reason }),
      });
      void queryClient.invalidateQueries({ queryKey: ['bans', server.id] });
      onChanged();
      onClose();
      notify(
        lengthSupported && minutes
          ? `Member banned (${banEnds(Date.now() + minutes * 60_000)})`
          : 'Member banned',
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not ban member');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !pending.current && onClose()}
      title={`Ban ${user.displayName}`}
    >
      <form className="modal-form" onSubmit={(event) => void ban(event)}>
        <p className="modal-copy">
          Remove @{user.username} from {server.name} and prevent them from rejoining
          {lengthSupported ? ' for as long as you choose' : ''}. Their existing messages stay. You can remove
          the ban in Server settings.
        </p>
        {lengthSupported && (
          <fieldset className="ban-length" disabled={busy}>
            <legend>HOW LONG</legend>
            <div
              className="ban-length-options"
              role="radiogroup"
              aria-label="Ban length"
              onKeyDown={arrowFocus}
            >
              {BAN_LENGTHS.map((option) => (
                <button
                  key={option.label}
                  type="button"
                  role="radio"
                  aria-checked={length === option.minutes}
                  className={length === option.minutes ? 'selected' : undefined}
                  onClick={() => setLength(option.minutes)}
                >
                  {option.label}
                </button>
              ))}
              <button
                type="button"
                role="radio"
                aria-checked={length === 'custom'}
                className={length === 'custom' ? 'selected' : undefined}
                onClick={() => setLength('custom')}
              >
                Custom
              </button>
            </div>
            {length === 'custom' && (
              <div className="ban-length-custom">
                <input
                  type="number"
                  min={1}
                  step={1}
                  aria-label="Ban length amount"
                  value={customAmount}
                  onChange={(event) => setCustomAmount(event.target.value)}
                />
                <Select
                  aria-label="Ban length unit"
                  value={customUnit}
                  onChange={(event) => setCustomUnit(event.target.value as keyof typeof BAN_UNITS)}
                >
                  <option value="minutes">minutes</option>
                  <option value="hours">hours</option>
                  <option value="days">days</option>
                </Select>
                {!customValid && <small className="form-error">Between 1 minute and 5 years.</small>}
              </div>
            )}
            <small className="settings-help">
              {minutes
                ? `They can rejoin with a new invite once the ban ends (${banEnds(Date.now() + minutes * 60_000).replace(/^ends /, '')}).`
                : 'They stay banned until someone removes the ban.'}
            </small>
          </fieldset>
        )}
        <label className="field">
          <span>REASON (OPTIONAL)</span>
          <Textarea
            maxLength={300}
            value={reason}
            disabled={busy}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button className="primary-button danger" disabled={busy}>
          {busy ? 'Banning…' : 'Confirm ban'}
        </Button>
      </form>
    </Modal>
  );
}

export function ChannelSettingsDialog({
  channel,
  onClose,
  onChanged,
  notify,
}: {
  channel: Channel;
  onClose: () => void;
  onChanged: () => void;
  notify: (text: string) => void;
}) {
  const [name, setName] = useState(channel.name);
  const [category, setCategory] = useState(channel.category);
  const [topic, setTopic] = useState(channel.topic);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const valid =
    /^[a-zA-Z0-9_-]{1,40}$/.test(name.trim()) &&
    category.trim().length > 0 &&
    category.trim().length <= 40 &&
    topic.length <= 300;
  async function save(event: FormEvent) {
    event.preventDefault();
    if (pending.current || !valid) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await patch(`/channels/${channel.id}`, { name: name.trim(), category: category.trim(), topic });
      onChanged();
      onClose();
      notify('Channel settings saved');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save channel settings');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && !pending.current && onClose()}
      title={`Channel settings · ${channel.name}`}
    >
      <form className="modal-form" onSubmit={(event) => void save(event)}>
        <TextField label="CHANNEL NAME" value={name} onChange={setName} />
        <TextField label="CATEGORY" value={category} onChange={setCategory} />
        <label className="field">
          <span>TOPIC</span>
          <Textarea
            maxLength={300}
            disabled={busy}
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
          />
        </label>
        <p className="settings-help">
          Names use letters, numbers, hyphens, or underscores. Moving categories applies the destination’s
          default permissions; explicit channel rules stay in place.
        </p>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button className="primary-button" disabled={busy || !valid}>
          {busy ? 'Saving…' : 'Save channel settings'}
        </Button>
      </form>
      {/* 0.59 (#1, #6, #21): forum / announcements, read-only and slow mode (hosts that send them). */}
      {channel.type === 'text' && channel.slowMode !== undefined && (
        <ChannelModeSettings channel={channel} onChanged={onChanged} notify={notify} />
      )}
      {/* 0.81 (release): age-restricted (18+) and a voice channel's user limit (hosts that have them). */}
      <ChannelRuleSettings channel={channel} onChanged={onChanged} notify={notify} />
    </Modal>
  );
}

export function ChannelDialog({
  open,
  onOpenChange,
  serverId,
  initialCategory,
  onCreated,
  notify,
  modesSupported = false,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  serverId: string;
  initialCategory: string;
  onCreated: () => void;
  notify: (text: string) => void;
  /** 0.59 hosts: forums and announcement channels. */
  modesSupported?: boolean;
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'text' | 'voice' | 'forum' | 'announcement'>('text');
  const [category, setCategory] = useState(initialCategory);
  const [privateChannel, setPrivateChannel] = useState(false);
  useEffect(() => {
    if (open) setCategory(initialCategory);
  }, [initialCategory, open]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    try {
      const created = await post<{ id: string }>(`/servers/${serverId}/channels`, {
        name,
        type: type === 'voice' ? 'voice' : 'text',
        category,
        private: privateChannel,
      });
      if (type === 'forum' || type === 'announcement')
        await put(`/channels/${created.id}/mode`, { [type]: true }).catch(() =>
          notify(
            `The channel was made, but it couldn't be turned into ${type === 'forum' ? 'a forum' : 'announcements'}.`,
          ),
        );
      setName('');
      setPrivateChannel(false);
      onOpenChange(false);
      onCreated();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not create channel');
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Create channel">
      <form className="modal-form" onSubmit={submit}>
        <TextField label="CHANNEL NAME" value={name} onChange={setName} placeholder="announcements" />
        <TextField label="CATEGORY" value={category} onChange={setCategory} />
        <label className="field">
          <span>CHANNEL TYPE</span>
          <Select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
            <option value="text">Text</option>
            <option value="voice">Voice</option>
            {modesSupported && <option value="forum">Forum (posts with their own threads)</option>}
            {modesSupported && (
              <option value="announcement">Announcements (admins post, others “Got it”)</option>
            )}
          </Select>
        </label>
        <label className="private-channel-choice">
          <input
            type="checkbox"
            checked={privateChannel}
            onChange={(event) => setPrivateChannel(event.target.checked)}
          />
          <span>
            Private channel
            <small>Only people explicitly allowed in Permissions can view it.</small>
          </span>
        </label>
        <Button className="primary-button" type="submit">
          Create channel
        </Button>
      </form>
    </Modal>
  );
}

export function ServerRolesDialog({
  server,
  open,
  onOpenChange,
  onChange,
  notify,
}: {
  server: Server;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onChange: () => void;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const tempRoomRoles = !!queryClient
    .getQueryData<Bootstrap>(['bootstrap'])
    ?.features?.includes('temp-room-roles');
  const hostFeatures = useContext(FeaturesContext);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [newName, setNewName] = useState('');
  const [name, setName] = useState('');
  const [position, setPosition] = useState(0);
  const [busy, setBusy] = useState(false);
  const membersQuery = useQuery({
    queryKey: ['members', server.id],
    queryFn: () => api<ServerMember[]>(`/servers/${server.id}/members`),
    enabled: open,
  });
  useEffect(() => {
    if (open) void queryClient.invalidateQueries({ queryKey: ['members', server.id] });
  }, [open, server.id, queryClient]);
  const sortedRoles = [...server.roles].sort(
    (a, b) => a.position - b.position || a.name.localeCompare(b.name),
  );
  const selectedRole = server.roles.find((role) => role.id === selectedRoleId) ?? sortedRoles[0];
  useEffect(() => {
    setName(selectedRole?.name ?? '');
    setPosition(selectedRole?.position ?? 0);
  }, [selectedRole?.id, selectedRole?.name, selectedRole?.position]);
  async function runAction(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      onChange();
      await queryClient.invalidateQueries({ queryKey: ['members', server.id] });
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not update roles');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Roles · ${server.name}`}>
      <div className="access-dialog">
        <p className="modal-copy">
          Create roles, arrange their display order, then assign them to members. Channel permissions use
          these roles.
        </p>
        <form
          className="role-create"
          onSubmit={(event) => {
            event.preventDefault();
            if (!newName.trim()) return;
            void runAction(async () => {
              const created = await post<{ id: string }>(`/servers/${server.id}/roles`, {
                name: newName.trim(),
              });
              setSelectedRoleId(created.id);
              setNewName('');
            });
          }}
        >
          <label className="field">
            <span>NEW ROLE</span>
            <Input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              maxLength={32}
              placeholder="Moderators"
            />
          </label>
          <Button className="primary-button" disabled={busy || !newName.trim()}>
            Create role
          </Button>
        </form>
        {!!sortedRoles.length && (
          <>
            <div className="role-tabs" role="tablist" aria-label="Server roles" onKeyDown={arrowFocus}>
              {sortedRoles.map((role) => (
                <Button
                  key={role.id}
                  type="button"
                  role="tab"
                  aria-selected={selectedRole?.id === role.id}
                  className={selectedRole?.id === role.id ? 'active' : ''}
                  onClick={() => setSelectedRoleId(role.id)}
                >
                  {role.name}
                </Button>
              ))}
            </div>
            {selectedRole && (
              <div className="role-editor" key={selectedRole.id}>
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void runAction(async () => {
                      await patch(`/servers/${server.id}/roles/${selectedRole.id}`, {
                        name: name.trim(),
                        position,
                      });
                    });
                  }}
                >
                  <label className="field">
                    <span>ROLE NAME</span>
                    <Input
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      maxLength={32}
                      required
                    />
                  </label>
                  <label className="field">
                    <span>DISPLAY ORDER</span>
                    <Input
                      type="number"
                      min={0}
                      max={1000}
                      value={position}
                      onChange={(event) => setPosition(Number(event.target.value))}
                    />
                  </label>
                  <div className="role-actions">
                    <Button className="primary-button" disabled={busy || !name.trim()}>
                      Save role
                    </Button>
                    <Button
                      type="button"
                      className="danger-button"
                      disabled={busy}
                      onClick={async () => {
                        const confirmed = await confirmAction({
                          title: `Delete the ${selectedRole.name} role?`,
                          body: 'Its channel permissions are removed too. Members keep their other roles.',
                          confirmLabel: 'Delete role',
                          danger: true,
                        });
                        if (!confirmed) return;
                        void runAction(async () => {
                          await remove(`/servers/${server.id}/roles/${selectedRole.id}`);
                          setSelectedRoleId('');
                        });
                      }}
                    >
                      Delete role
                    </Button>
                  </div>
                </form>
                {/* 0.63.2 (report 2): who may make temporary rooms (owners and admins always can). */}
                {tempRoomRoles && (
                  <label className="private-channel-choice">
                    <input
                      type="checkbox"
                      checked={!!selectedRole.tempRooms}
                      disabled={busy}
                      onChange={(event) => {
                        const tempRooms = event.currentTarget.checked;
                        void runAction(async () => {
                          await patch(`/servers/${server.id}/roles/${selectedRole.id}`, { tempRooms });
                        });
                      }}
                    />
                    <span>
                      Can make temporary rooms
                      <small>Owners and admins always can. Without a role like this, members can’t.</small>
                    </span>
                  </label>
                )}
                {/* 0.81 (Day 1, gap day): the name colour, its own member list section, and who may @mention it. */}
                {hostFeatures.includes('role-colors') && (
                  <>
                    <div className="field">
                      <span id={`${selectedRole.id}-color`}>NAME COLOUR</span>
                      <div
                        className="role-swatches"
                        role="group"
                        aria-labelledby={`${selectedRole.id}-color`}
                      >
                        {[null, ...ROLE_COLORS].map((color) => (
                          <Button
                            key={color ?? 'none'}
                            type="button"
                            className={color ? 'role-swatch' : 'role-swatch none'}
                            aria-pressed={(selectedRole.color ?? null) === color}
                            aria-label={color ? color[0].toUpperCase() + color.slice(1) : 'No colour'}
                            title={color ? color[0].toUpperCase() + color.slice(1) : 'No colour'}
                            style={color ? { background: `var(--role-${color})` } : undefined}
                            disabled={busy}
                            onClick={() =>
                              void runAction(async () => {
                                await patch(`/servers/${server.id}/roles/${selectedRole.id}`, { color });
                              })
                            }
                          >
                            {!color && 'None'}
                          </Button>
                        ))}
                      </div>
                      <small>Members show in the colour of their highest role that has one.</small>
                    </div>
                    <RoleChoice
                      checked={!!selectedRole.hoist}
                      disabled={busy}
                      label="Show members separately in the member list"
                      hint="Online members with this role get their own section, in the order above."
                      onChange={(hoist) =>
                        void runAction(async () => {
                          await patch(`/servers/${server.id}/roles/${selectedRole.id}`, { hoist });
                        })
                      }
                    />
                  </>
                )}
                {hostFeatures.includes('role-mentions') && (
                  <RoleChoice
                    checked={!!selectedRole.mentionable}
                    disabled={busy}
                    label="Anyone can mention this role"
                    hint={`@${selectedRole.name} pings everyone with the role. Owners and admins always can.`}
                    onChange={(mentionable) =>
                      void runAction(async () => {
                        await patch(`/servers/${server.id}/roles/${selectedRole.id}`, { mentionable });
                      })
                    }
                  />
                )}
                {/* 0.81 (release) */}
                {hostFeatures.includes('server-events') && (
                  <RoleChoice
                    checked={!!selectedRole.events}
                    disabled={busy}
                    label="Can make events"
                    hint="Members with this role plan server events. Owners and admins always can."
                    onChange={(events) =>
                      void runAction(async () => {
                        await patch(`/servers/${server.id}/roles/${selectedRole.id}`, { events });
                      })
                    }
                  />
                )}
                <h3>Members</h3>
                {membersQuery.isPending && <LoadingSpot label="Loading members" compact />}
                {membersQuery.error && <p className="form-error">Could not load members.</p>}
                <div className="role-members">
                  {membersQuery.data?.map((member) => (
                    <label key={member.user.id} className="person-choice">
                      <input
                        type="checkbox"
                        checked={member.roleIds.includes(selectedRole.id)}
                        disabled={busy}
                        onChange={(event) => {
                          const assign = event.currentTarget.checked;
                          void runAction(async () => {
                            const path = `/servers/${server.id}/roles/${selectedRole.id}/members/${member.user.id}`;
                            if (assign) await api(path, { method: 'PUT', body: '{}' });
                            else await remove(path);
                          });
                        }}
                      />
                      <Avatar user={member.user} size="small" />
                      <span>
                        {member.user.displayName}
                        <small>@{member.user.username}</small>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
        {!sortedRoles.length && <p className="sidebar-hint">No custom roles yet.</p>}
      </div>
    </Modal>
  );
}

type InviteSummary = {
  code: string;
  createdBy: string;
  /** 0.59 hosts: null = never ends. */
  expiresAt: number | null;
  /** 0.59 hosts: null = no limit. */
  maxUses: number | null;
  uses: number;
  remainingUses: number | null;
  active: boolean;
};

export function ServerInvitesDialog({
  server,
  open,
  onOpenChange,
  notify,
}: {
  server: Server;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [newCode, setNewCode] = useState('');
  // 0.59 (#18): how long the next link works and how many people can use it.
  const [choice, setChoice] = useState<InviteChoice>({ minutes: 10_080, maxUses: 20 });
  const optionsSupported = !!server.joinRules;
  const invitesQuery = useQuery({
    queryKey: ['invites', server.id],
    queryFn: () => api<InviteSummary[]>(`/servers/${server.id}/invites`),
    enabled: open,
  });
  useEffect(() => {
    if (open) void queryClient.invalidateQueries({ queryKey: ['invites', server.id] });
    else setNewCode('');
  }, [open, server.id, queryClient]);
  async function createInvite() {
    if (busy) return;
    setBusy(true);
    try {
      const created = await post<InviteSummary>(
        `/servers/${server.id}/invites`,
        optionsSupported ? { minutes: choice.minutes, maxUses: choice.maxUses } : {},
      );
      setNewCode(created.code);
      void queryClient.invalidateQueries({ queryKey: ['invites', server.id] });
      notify(`Invite ${created.code} created`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not create invite code');
    } finally {
      setBusy(false);
    }
  }
  async function copyCode(code: string) {
    // The clipboard API works inside dialogs (a hidden text field there loses its selection).
    if (await copyText(code)) notify(`Invite ${code} copied`);
    else notify('Could not copy the code. Select and copy it from the list.');
  }
  // 0.73: a link opens Orbit at the invite — also for people without an account or the app yet.
  async function copyLink(code: string) {
    if (await copyText(inviteLink(code))) notify('Invite link copied');
    else notify('Could not copy the link');
  }
  async function revoke(code: string) {
    if (busy) return;
    const confirmed = await confirmAction({
      title: `Revoke invite ${code}?`,
      body: 'The code stops working immediately. People who already joined stay in the server.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await remove(`/servers/${server.id}/invites/${code}`);
      if (newCode === code) setNewCode('');
      await queryClient.invalidateQueries({ queryKey: ['invites', server.id] });
      notify(`Invite ${code} revoked`);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not revoke invite code');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Invites · ${server.name}`}>
      <div className="access-dialog">
        <p className="modal-copy">
          {optionsSupported
            ? 'Choose how long the code works and how many people can use it. Revoking a code stops new members from joining with it.'
            : 'Invite codes expire after seven days or 20 uses. Revoking a code stops new members from joining with it.'}
        </p>
        {optionsSupported && <InviteOptions value={choice} onChange={setChoice} />}
        <Button className="primary-button" disabled={busy} onClick={() => void createInvite()}>
          Generate invite code
        </Button>
        {newCode && (
          <p className="invite-created">
            New code: <strong>{newCode}</strong>
          </p>
        )}
        {invitesQuery.isPending && <LoadingSpot label="Loading invites" compact />}
        {invitesQuery.error && (
          <div className="message-error">
            Could not load invite codes.
            <Button onClick={() => void invitesQuery.refetch()}>Retry</Button>
          </div>
        )}
        <div className="invite-list">
          {invitesQuery.data?.map((invite) => {
            const status = invite.active
              ? 'Active'
              : invite.expiresAt !== null && invite.expiresAt <= Date.now()
                ? 'Expired'
                : invite.remainingUses === 0
                  ? 'Used up'
                  : 'Inactive';
            return (
              <div className="invite-row" key={invite.code}>
                <div className="invite-details">
                  <code>{invite.code}</code>
                  <span className={invite.active ? 'invite-active' : 'invite-inactive'}>{status}</span>
                  <small>
                    {invite.remainingUses === null ? 'No limit' : `${invite.remainingUses} uses left`} ·{' '}
                    {invite.expiresAt === null
                      ? 'Never expires'
                      : `Expires ${date(invite.expiresAt)} ${time(invite.expiresAt)}`}
                  </small>
                </div>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void copyCode(invite.code)}
                  aria-label={`Copy ${invite.code}`}
                >
                  Copy
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void copyLink(invite.code)}
                  aria-label={`Copy the invite link for ${invite.code}`}
                >
                  Copy link
                </Button>
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() => void revoke(invite.code)}
                  aria-label={`Revoke ${invite.code}`}
                >
                  Revoke
                </Button>
              </div>
            );
          })}
        </div>
        {!invitesQuery.isPending && !invitesQuery.data?.length && (
          <p className="sidebar-hint">No invite codes yet.</p>
        )}
      </div>
    </Modal>
  );
}

export function ChannelPermissionsDialog({
  server,
  channel,
  category,
  open,
  onOpenChange,
  onChange,
  notify,
}: {
  server: Server;
  channel?: Channel;
  category?: string;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onChange: () => void;
  notify: (text: string) => void;
}) {
  const queryClient = useQueryClient();
  const path = category
    ? `/servers/${server.id}/category-permissions?category=${encodeURIComponent(category)}`
    : `/channels/${channel!.id}/permissions`;
  const queryKey = ['permissions', server.id, category ? 'category' : 'channel', category ?? channel!.id];
  const fields: ('view' | 'send' | 'join')[] = category
    ? ['view', 'send', 'join']
    : ['view', channel!.type === 'text' ? 'send' : 'join'];
  const title = category ? `Category permissions · ${category}` : `Permissions · ${channel!.name}`;
  const [subject, setSubject] = useState('everyone');
  const [busy, setBusy] = useState(false);
  const permissionsQuery = useQuery({
    queryKey,
    queryFn: () => api<{ overrides: ChannelPermissionOverride[] }>(path),
    enabled: open,
  });
  const membersQuery = useQuery({
    queryKey: ['members', server.id],
    queryFn: () => api<ServerMember[]>(`/servers/${server.id}/members`),
    enabled: open,
  });
  const [subjectType, subjectId = ''] = subject.split(':');
  const override = permissionsQuery.data?.overrides.find(
    (item) => item.subjectType === subjectType && item.subjectId === subjectId,
  );
  async function changePermission(permission: 'view' | 'send' | 'join', decision: PermissionDecision) {
    if (busy || permissionsQuery.isPending) return;
    setBusy(true);
    try {
      const result = await api<{ overrides: ChannelPermissionOverride[] }>(path, {
        method: 'PUT',
        body: JSON.stringify({
          subjectType,
          ...(subjectId ? { subjectId } : {}),
          [permission]: decision,
        }),
      });
      queryClient.setQueryData(queryKey, result);
      onChange();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not update channel permission');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={title}>
      <div className="access-dialog">
        <p className="modal-copy">
          {category
            ? 'Set the defaults for all current and future channels in this category. Channel-specific decisions can override these defaults.'
            : 'Inherit uses this category’s defaults. Explicit channel decisions override them.'}{' '}
          Within each level, role Deny takes precedence over role Allow; a member’s explicit decision takes
          precedence over their roles.
        </p>
        <label className="field">
          <span>APPLY TO</span>
          <Select disabled={busy} value={subject} onChange={(event) => setSubject(event.target.value)}>
            <option value="everyone">Everyone</option>
            {server.roles.map((role) => (
              <option key={role.id} value={`role:${role.id}`}>
                Role: {role.name}
              </option>
            ))}
            {membersQuery.data?.map((member) => (
              <option key={member.user.id} value={`member:${member.user.id}`}>
                Member: {member.user.displayName}
              </option>
            ))}
          </Select>
        </label>
        {permissionsQuery.isPending && <LoadingSpot label="Loading permissions" compact />}
        {permissionsQuery.error && <p className="form-error">Could not load permissions.</p>}
        {fields.map((permission) => (
          <label className="field" key={permission}>
            <span>
              {permission === 'view'
                ? 'VIEW CHANNEL'
                : permission === 'send'
                  ? 'SEND MESSAGES'
                  : 'JOIN VOICE'}
            </span>
            <Select
              value={override?.[permission] ?? 'inherit'}
              disabled={busy || permissionsQuery.isPending || !!permissionsQuery.error}
              onChange={(event) =>
                void changePermission(permission, event.target.value as PermissionDecision)
              }
            >
              <option value="inherit">Inherit</option>
              <option value="allow">Allow</option>
              <option value="deny">Deny</option>
            </Select>
          </label>
        ))}
        <p className="modal-copy">Changes save immediately. Owners and admins always have access.</p>
      </div>
    </Modal>
  );
}

export function NewDmDialog({
  open,
  onOpenChange,
  data,
  onCreated,
  notify,
  friendIds,
}: {
  /** Friends are listed first. */
  friendIds?: ReadonlySet<string>;
  open: boolean;
  onOpenChange: (value: boolean) => void;
  data: Bootstrap;
  onCreated: (id: string) => void;
  notify: (text: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  // 1.0.2: with the friends rules, a new chat is only with friends.
  const friendsOnly = !!friendIds && !!data.features?.includes('dm-rules');
  const matches = knownPeople(data, friendIds, query).filter(
    (u) =>
      (!friendsOnly || friendIds.has(u.id)) &&
    `${u.username} ${u.displayName}`.toLowerCase().includes(typedUsername(query)),
  );
  // Someone already ticked stays listed (and can be unticked) when the search changes.
  const users = [...data.users.filter((u) => chosen.has(u.id) && !matches.includes(u)), ...matches]
    .sort((a, b) => Number(!!friendIds?.has(b.id)) - Number(!!friendIds?.has(a.id)));
  // 0.53 (#9): on hosts with the friends rules, a chat with one person may be anyone you can message,
  // but a group is friends only — so a non-friend can't join a choice of two or more.
  const groupsNeedFriends = friendsOnly;
  const choseNonFriend = [...chosen].some((id) => !friendIds?.has(id));
  const canPick = (id: string) => !chosen.size || (!choseNonFriend && !!friendIds?.has(id));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!chosen.size) return;
    try {
      const result = await post<{ id: string }>('/conversations', {
        userIds: [...chosen],
        name: name || undefined,
      });
      onOpenChange(false);
      setChosen(new Set());
      setName('');
      onCreated(result.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not start conversation');
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="New message">
      <form className="modal-form" onSubmit={submit}>
        <TextField label="FIND PEOPLE" value={query} onChange={setQuery} placeholder="A friend, a chat, or a full username" />
        {groupsNeedFriends && (
          <p className="settings-help">
            You can start a chat with your friends. To talk to someone new, add them as a friend first.
          </p>
        )}
        <div className="people-picker">
          {users.map((u) => (
            <label
              key={u.id}
              className="person-choice"
              data-unavailable={groupsNeedFriends && !chosen.has(u.id) && !canPick(u.id) ? 'true' : undefined}
            >
              <input
                type="checkbox"
                checked={chosen.has(u.id)}
                disabled={groupsNeedFriends && !chosen.has(u.id) && !canPick(u.id)}
                onChange={() =>
                  setChosen((previous) => {
                    const next = new Set(previous);
                    if (next.has(u.id)) next.delete(u.id);
                    else next.add(u.id);
                    return next;
                  })
                }
              />
              <Avatar user={u} size="small" />
              <span>
                {u.displayName}
                <small>@{u.username}</small>
              </span>
              {friendIds?.has(u.id) && <small className="friend-tag">Friend</small>}
            </label>
          ))}
          {!users.length && (
            <p className="sidebar-hint">
              {friendsOnly
                ? query.trim()
                  ? 'None of your friends is called that. To talk to someone new, add them as a friend first.'
                  : 'Your friends show here. To talk to someone new, add them as a friend first (Friends, then Add friend).'
                : query.trim()
                  ? 'Nobody you know is called that. To find someone new, type their full username.'
                  : 'Your friends and chats show here. To find someone new, type their full username.'}
            </p>
          )}
        </div>
        {chosen.size > 1 && (
          <TextField
            label="GROUP NAME (OPTIONAL)"
            value={name}
            onChange={setName}
            placeholder="Weekend plans"
          />
        )}
        <Button className="primary-button" disabled={!chosen.size}>
          Start conversation
        </Button>
      </form>
    </Modal>
  );
}

export function ServerDialog({
  open,
  onOpenChange,
  onCreated,
  notify,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onCreated: (id: string) => void;
  notify: (text: string) => void;
}) {
  const [name, setName] = useState('');
  const [invite, setInvite] = useState('');
  // 0.66 (old plan #10): start from a template ('' = an empty server).
  const templatesOn = useContext(FeaturesContext).includes('server-templates');
  const [templateId, setTemplateId] = useState('');
  async function create(event: FormEvent) {
    event.preventDefault();
    try {
      const result = await post<{ id: string }>('/servers', { name, ...(templateId ? { templateId } : {}) });
      onOpenChange(false);
      setName('');
      setTemplateId('');
      onCreated(result.id);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not create server');
    }
  }
  async function join(event: FormEvent) {
    event.preventDefault();
    try {
      // 0.59 (#27): a question first, or a request an admin answers.
      const result = await joinWithInvite(inviteCodeOf(invite));
      onOpenChange(false);
      setInvite('');
      if (result) onCreated(result.serverId);
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Invite failed');
    }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Your next space">
      <div className="modal-form">
        <p className="modal-copy">
          Create a private server on this host, or join with an invite link or code.
        </p>
        <form onSubmit={create}>
          <TextField label="CREATE A SERVER" value={name} onChange={setName} placeholder="My community" />
          <TemplateChoice enabled={open && templatesOn} value={templateId} onChange={setTemplateId} />
          <Button className="primary-button full">Create server</Button>
        </form>
        <div className="form-divider">OR</div>
        <form onSubmit={join}>
          <TextField
            label="INVITE CODE"
            value={invite}
            onChange={setInvite}
            placeholder="Paste an invite link or code"
          />
          <Button className="secondary-button full">Join server</Button>
        </form>
      </div>
    </Modal>
  );
}

// Session-1 fix (#33): server settings use the same layout and menu, with a server's own sections.
const SERVER_SETTINGS_SECTIONS: typeof SETTINGS_SECTIONS = {
  Overview: { label: 'Overview', group: 'Server', icon: Settings },
  Theme: { label: 'Theme', group: 'Server', icon: Palette },
  // 0.66 (old plan #10)
  Template: { label: 'Template', group: 'Server', icon: LayoutTemplate },
  // 0.65 (Day 1)
  Badges: { label: 'Badges', group: 'Server', icon: Award },
  Birthdays: { label: 'Birthdays', group: 'Server', icon: Cake },
  // 0.59 bugs (#11)
  Nicknames: { label: 'Nicknames', group: 'Server', icon: Sparkles },
  'Who can join': { label: 'Who can join', group: 'Server', icon: UserPlus },
  // 0.62 (#12, #21, #22, #14)
  'Welcome and rules': { label: 'Welcome & rules', group: 'Server', icon: FileText },
  // 0.81 (Day 1, bot builder)
  Bots: { label: 'Bots', group: 'Server', icon: Bot },
  // 0.81 (release)
  Stickers: { label: 'Stickers', group: 'Server', icon: Sticker },
  // 0.76 (Day 2 item 10)
  'Word and link filter': { label: 'Word filter', group: 'Moderation', icon: Shield },
  Reports: { label: 'Reports', group: 'Moderation', icon: Flag },
  'Who invited whom': { label: 'Invites', group: 'Moderation', icon: UserPlus },
  Activity: { label: 'Activity', group: 'Moderation', icon: BarChart3 },
  'Banned members': { label: 'Bans', group: 'Moderation', icon: Ban },
  'Moderation log': { label: 'Moderation log', group: 'Moderation', icon: FileText },
};
