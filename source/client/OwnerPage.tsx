// Day 2 #6: the Owner page — Settings → Server owner, only for whoever runs the server (NEXUS_OWNER).
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpFromLine, Copy, KeyRound, Power, RefreshCw, ShieldOff, Ticket, Trash2, UserX } from 'lucide-react';
import type { User } from '../shared/types';
import { api, post, put, remove } from './api';
import { addBellNote } from './bellNotes';
import { LockedAccounts } from './people';
import { OwnerLegal } from './legal';
import { confirmAction } from './overlays';
import { newRecoveryCode, recoveryProof } from './recoveryCode';
import { useUI } from './store';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { Input } from './ui/input';

export type OwnerHealth = {
  version: string;
  startedAt: number;
  node: string;
  memoryBytes: number;
  accounts: number;
  online: number;
  databaseBytes: number;
  uploadsBytes: number;
  uploadsQuotaBytes: number;
  disk: { free: number; total: number; low: boolean } | null;
  registrationMode: 'open' | 'invite';
};
type OwnerAccount = {
  user: User;
  createdAt: number;
  lastSeenAt: number | null;
  online: boolean;
  storageBytes: number;
  state: 'active' | 'off' | 'age-locked';
  runsServer: boolean;
  /** 0.67.2 hosts: may publish app updates (missing on older hosts: no button). */
  publisher?: boolean;
  /** 0.81 (release) hosts: two-step sign-in is on. */
  twoStep?: boolean;
};
type Invite = { id: string; createdAt: number; expiresAt: number };

export const sizeText = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${Math.max(0, Math.round(bytes / 1024))} KB`;
const since = (time: number) => {
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 60) return `${Math.max(1, minutes)} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} days`;
};
const failed = (error: unknown, fallback: string) =>
  window.dispatchEvent(
    new CustomEvent('nexus:notify', { detail: error instanceof Error ? error.message : fallback }),
  );

/** At start, owners get a bell note when the server's disk is nearly full (once a day). */
export async function checkServerDisk() {
  const health = await api<OwnerHealth>('/owner/health').catch(() => null);
  if (!health?.disk?.low) return;
  const key = `orbit:low-disk-noted:${new Date().toDateString()}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
  } catch {
    // No storage: note it every start.
  }
  addBellNote({
    id: 'owner:low-disk',
    kind: 'security',
    title: 'The server’s disk is nearly full',
    text: `${sizeText(health.disk.free)} free of ${sizeText(health.disk.total)}`,
    open: () => useUI.getState().openSettingsAt('Server health'),
  });
}

export function OwnerSettings({ meId }: { meId: string }) {
  return (
    <>
      <ServerHealth />
      <OwnerAccounts meId={meId} />
      <OwnerSignUp />
      <OwnerLegal />
    </>
  );
}

function ServerHealth() {
  const health = useQuery({ queryKey: ['owner-health'], queryFn: () => api<OwnerHealth>('/owner/health') });
  const data = health.data;
  const used = data ? Math.min(1, data.uploadsBytes / Math.max(1, data.uploadsQuotaBytes)) : 0;
  return (
    <>
      <h3>Server health</h3>
      <p className="settings-help">You run this server, so you see this group. Nobody else does.</p>
      {health.isError && (
        <p className="settings-help" role="alert">
          Could not load the server’s health.
        </p>
      )}
      {data && (
        <section className="settings-card owner-health" aria-label="Server health">
          {data.disk?.low && (
            <p className="owner-warning" role="alert">
              The disk is nearly full: {sizeText(data.disk.free)} left. Uploads and backups fail when it’s
              full — free some space on the server.
            </p>
          )}
          <dl className="owner-facts">
            <div>
              <dt>Version</dt>
              <dd>{data.version}</dd>
            </div>
            <div>
              <dt>Running for</dt>
              <dd>{since(data.startedAt)}</dd>
            </div>
            <div>
              <dt>Accounts</dt>
              <dd>
                {data.accounts} · {data.online} online now
              </dd>
            </div>
            <div>
              <dt>Database</dt>
              <dd>{sizeText(data.databaseBytes)}</dd>
            </div>
            <div>
              <dt>Uploaded files</dt>
              <dd>
                {sizeText(data.uploadsBytes)} of {sizeText(data.uploadsQuotaBytes)}
              </dd>
            </div>
            <div>
              <dt>Disk</dt>
              <dd>
                {data.disk ? `${sizeText(data.disk.free)} free of ${sizeText(data.disk.total)}` : 'Unknown'}
              </dd>
            </div>
            <div>
              <dt>Memory</dt>
              <dd>
                {sizeText(data.memoryBytes)} · Node {data.node}
              </dd>
            </div>
          </dl>
          <div
            className="owner-meter"
            role="meter"
            aria-label="Uploaded files"
            aria-valuenow={Math.round(used * 100)}
          >
            <span style={{ width: `${used * 100}%` }} />
          </div>
          <ClearFiles onCleared={() => void health.refetch()} />
          <div className="report-actions report-actions-start">
            <Button
              className="secondary-button"
              disabled={health.isFetching}
              onClick={() => void health.refetch()}
            >
              <RefreshCw size={16} /> Refresh
            </Button>
          </div>
        </section>
      )}
    </>
  );
}

const CLEAR_AGES = [
  [7, '1 week'],
  [30, '1 month'],
  [90, '3 months'],
  [0, 'Everything'],
] as const;

/** 0.68.2: frees upload storage — files in messages older than the pick; files in bookmarked messages stay. */
function ClearFiles({ onCleared }: { onCleared: () => void }) {
  const [days, setDays] = useState<number>(30);
  const [busy, setBusy] = useState(false);
  const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
  const clear = async () => {
    setBusy(true);
    try {
      const which = days ? `older than ${CLEAR_AGES.find(([value]) => value === days)?.[1]}` : 'of any age';
      const preview = await api<{ files: number; bytes: number; kept: number }>(
        `/owner/files?olderThanDays=${days}`,
      );
      const keptText = preview.kept ? ` ${preview.kept} in bookmarked messages stay.` : '';
      if (!preview.files) return notify(`No files ${which} to clear.${keptText}`);
      const ok = await confirmAction({
        title: `Clear ${preview.files} file${preview.files === 1 ? '' : 's'} (up to ${sizeText(preview.bytes)})?`,
        body: `Files ${which} are deleted from this server in every chat, direct messages too. The messages stay, with “File removed to free space” where only a file was. Files in bookmarked messages stay.${keptText} Saved GIFs and stickers, profile and server pictures aren’t touched. This can’t be undone.`,
        confirmLabel: 'Clear files',
        danger: true,
      });
      if (!ok) return;
      const done = await post<{ files: number; freedBytes: number }>('/owner/files/clear', {
        olderThanDays: days,
      });
      notify(`Cleared ${done.files} file${done.files === 1 ? '' : 's'} · ${sizeText(done.freedBytes)} freed`);
      onCleared();
    } catch (error) {
      failed(error, 'Could not clear the files');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="owner-accounts-tools" aria-label="Clear files">
      <div className="segmented" role="group" aria-label="Clear files older than">
        {CLEAR_AGES.map(([value, label]) => (
          <Button
            key={value}
            className={days === value ? 'active' : ''}
            aria-pressed={days === value}
            onClick={() => setDays(value)}
          >
            {label}
          </Button>
        ))}
      </div>
      <Button className="danger-button" disabled={busy} onClick={() => void clear()}>
        <Trash2 size={16} /> Clear files…
      </Button>
    </div>
  );
}

function OwnerAccounts({ meId }: { meId: string }) {
  const queryClient = useQueryClient();
  const accounts = useQuery({
    queryKey: ['owner-accounts'],
    queryFn: () => api<{ accounts: OwnerAccount[] }>('/owner/accounts'),
  });
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'name' | 'storage' | 'seen'>('name');
  const [busy, setBusy] = useState('');
  const [resetCode, setResetCode] = useState<{ id: string; code: string } | null>(null);
  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    const list = (accounts.data?.accounts ?? []).filter(
      (entry) =>
        !words ||
        entry.user.displayName.toLowerCase().includes(words) ||
        entry.user.username.toLowerCase().includes(words),
    );
    return list.sort((a, b) =>
      sort === 'storage'
        ? b.storageBytes - a.storageBytes
        : sort === 'seen'
          ? (b.online ? Infinity : (b.lastSeenAt ?? 0)) - (a.online ? Infinity : (a.lastSeenAt ?? 0))
          : a.user.displayName.localeCompare(b.user.displayName),
    );
  }, [accounts.data, search, sort]);
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['owner-accounts'] });
    void queryClient.invalidateQueries({ queryKey: ['owner-health'] });
  };
  const act = async (id: string, work: () => Promise<unknown>, fallback: string) => {
    setBusy(id);
    try {
      await work();
      refresh();
    } catch (error) {
      failed(error, fallback);
    } finally {
      setBusy('');
    }
  };
  const turnOff = async (entry: OwnerAccount) => {
    const ok = await confirmAction({
      title: `Turn off ${entry.user.displayName}’s account?`,
      body: 'They’re signed out everywhere at once and can’t sign in until you turn the account on again. Nothing is deleted.',
      confirmLabel: 'Turn off',
      danger: true,
    });
    if (ok)
      await act(
        entry.user.id,
        () => post(`/owner/accounts/${entry.user.id}/turn-off`, {}),
        'Could not turn it off',
      );
  };
  const turnOn = (entry: OwnerAccount) =>
    act(entry.user.id, () => post(`/owner/accounts/${entry.user.id}/turn-on`, {}), 'Could not turn it on');
  const removeAccount = async (entry: OwnerAccount) => {
    const ok = await confirmAction({
      title: `Remove ${entry.user.displayName}’s account?`,
      body: 'Their name, picture, password, friends and birthday are deleted, and they leave every group and server. Their messages stay in the chats as “Deleted user”. This can’t be undone.',
      confirmLabel: 'Remove account',
      danger: true,
    });
    if (ok)
      await act(
        entry.user.id,
        () => remove(`/owner/accounts/${entry.user.id}`),
        'Could not remove the account',
      );
  };
  const makeResetCode = async (entry: OwnerAccount) => {
    const ok = await confirmAction({
      title: `Make a password reset code for ${entry.user.displayName}?`,
      body: 'You get a code to give them privately. It replaces any recovery code they made themselves and works once.',
      confirmLabel: 'Make code',
    });
    if (!ok) return;
    const code = newRecoveryCode();
    await act(
      entry.user.id,
      async () => {
        await post(`/owner/accounts/${entry.user.id}/reset-code`, { proof: await recoveryProof(code) });
        setResetCode({ id: entry.user.id, code });
      },
      'Could not make a reset code',
    );
  };
  // 0.81 (release): for someone who lost the phone with their authenticator app and their backup codes.
  const turnOffTwoStep = async (entry: OwnerAccount) => {
    const ok = await confirmAction({
      title: `Turn off two-step sign-in for ${entry.user.displayName}?`,
      body: 'Do this only when you’re sure it’s them (they lost their phone and backup codes). Their next sign-in takes only the password; they can turn two-step sign-in on again in Settings.',
      confirmLabel: 'Turn off two-step sign-in',
      danger: true,
    });
    if (ok)
      await act(
        entry.user.id,
        () => post(`/owner/accounts/${entry.user.id}/two-step-off`, {}),
        'Could not turn off two-step sign-in',
      );
  };
  return (
    <>
      <h3>Accounts</h3>
      <p className="settings-help">
        Everyone with an account on this server, with how much they’ve uploaded. Turning an account off signs
        it out everywhere until you turn it on again.
      </p>
      <section className="settings-card owner-accounts" aria-label="Accounts">
        <div className="owner-accounts-tools">
          <Input
            type="search"
            placeholder="Search accounts"
            aria-label="Search accounts"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="segmented" role="group" aria-label="Sort accounts">
            {(
              [
                ['name', 'Name'],
                ['storage', 'Storage'],
                ['seen', 'Last seen'],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                className={sort === value ? 'active' : ''}
                aria-pressed={sort === value}
                onClick={() => setSort(value)}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        {accounts.isError && (
          <p className="settings-help" role="alert">
            Could not load the accounts.
          </p>
        )}
        <ul className="owner-account-list">
          {shown.map((entry) => {
            const me = entry.user.id === meId;
            return (
              <li key={entry.user.id} data-state={entry.state}>
                <div className="owner-account-row">
                  <Avatar user={entry.user} size="small" />
                  <span className="owner-account-name">
                    <strong>{entry.user.displayName}</strong> @{entry.user.username}
                    <small>
                      {entry.online
                        ? 'Online now'
                        : entry.lastSeenAt
                          ? `Last seen ${new Date(entry.lastSeenAt).toLocaleDateString()}`
                          : 'Not signed in anywhere'}
                      {' · '}joined {new Date(entry.createdAt).toLocaleDateString()} ·{' '}
                      {sizeText(entry.storageBytes)}
                    </small>
                  </span>
                  {(me || entry.runsServer || entry.state !== 'active') && (
                    <span className="owner-badge">
                      {me
                        ? 'You'
                        : entry.runsServer
                          ? 'Runs this server'
                          : entry.state === 'off'
                            ? 'Turned off'
                            : 'Locked (age check)'}
                    </span>
                  )}
                  {entry.publisher && <span className="owner-badge">Publisher</span>}
                  {!me && (
                    <span className="owner-account-actions">
                      {!entry.runsServer && entry.state === 'active' && entry.publisher !== undefined && (
                        <Button
                          className="secondary-button"
                          disabled={busy === entry.user.id}
                          title="A publisher can publish app updates (Settings → Help → Publish an update)"
                          onClick={() =>
                            void act(
                              entry.user.id,
                              () => put(`/owner/accounts/${entry.user.id}/publisher`, { publisher: !entry.publisher }),
                              'Could not change the publisher role',
                            )
                          }
                        >
                          <ArrowUpFromLine size={14} /> {entry.publisher ? 'Remove publisher' : 'Make publisher'}
                        </Button>
                      )}
                      {entry.state === 'active' && (
                        <Button
                          className="secondary-button"
                          disabled={busy === entry.user.id}
                          onClick={() => void makeResetCode(entry)}
                        >
                          <KeyRound size={14} /> Reset password
                        </Button>
                      )}
                      {entry.twoStep && (
                        <Button
                          className="secondary-button"
                          disabled={busy === entry.user.id}
                          onClick={() => void turnOffTwoStep(entry)}
                        >
                          <ShieldOff size={14} /> Turn off two-step sign-in
                        </Button>
                      )}
                      {!entry.runsServer && entry.state === 'active' && (
                        <Button
                          className="secondary-button"
                          disabled={busy === entry.user.id}
                          onClick={() => void turnOff(entry)}
                        >
                          <Power size={14} /> Turn off
                        </Button>
                      )}
                      {entry.state === 'off' && (
                        <Button
                          className="secondary-button"
                          disabled={busy === entry.user.id}
                          onClick={() => void turnOn(entry)}
                        >
                          <Power size={14} /> Turn on
                        </Button>
                      )}
                      {!entry.runsServer && (
                        <Button
                          className="danger-button"
                          disabled={busy === entry.user.id}
                          onClick={() => void removeAccount(entry)}
                        >
                          <UserX size={14} /> Remove
                        </Button>
                      )}
                    </span>
                  )}
                </div>
                {resetCode?.id === entry.user.id && (
                  <div className="owner-code" role="status">
                    <p>
                      Give this code to {entry.user.displayName} privately. On the sign-in screen they press{' '}
                      <strong>Forgot password?</strong>, type <strong>{entry.user.username}</strong>, this
                      code and a new password. It works once.
                    </p>
                    <code>{resetCode.code}</code>
                    <span className="owner-account-actions">
                      <Button
                        className="secondary-button"
                        onClick={() => void navigator.clipboard.writeText(resetCode.code)}
                      >
                        <Copy size={14} /> Copy
                      </Button>
                      <Button className="secondary-button" onClick={() => setResetCode(null)}>
                        Done
                      </Button>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {accounts.data && !shown.length && <p className="settings-help">No account matches “{search}”.</p>}
      </section>
      <LockedAccounts />
    </>
  );
}

function OwnerSignUp() {
  const queryClient = useQueryClient();
  const health = useQuery({ queryKey: ['owner-health'], queryFn: () => api<OwnerHealth>('/owner/health') });
  const invites = useQuery({
    queryKey: ['owner-invites'],
    queryFn: () => api<{ invites: Invite[] }>('/owner/invites'),
  });
  const [newCode, setNewCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const mode = health.data?.registrationMode;
  const setMode = async (next: 'open' | 'invite') => {
    if (next === mode) return;
    if (
      next === 'open' &&
      !(await confirmAction({
        title: 'Let anyone make an account?',
        body: 'Anyone who can reach this server can sign up without a code. You can switch back at any time; accounts made meanwhile stay.',
        confirmLabel: 'Open sign-up',
      }))
    )
      return;
    setBusy(true);
    try {
      await put('/owner/sign-up', { mode: next });
      await queryClient.invalidateQueries({ queryKey: ['owner-health'] });
    } catch (error) {
      failed(error, 'Could not change sign-up');
    } finally {
      setBusy(false);
    }
  };
  const makeCode = async () => {
    setBusy(true);
    try {
      setNewCode(await post<{ code: string; expiresAt: number }>('/owner/invites', { days: 7 }));
      await queryClient.invalidateQueries({ queryKey: ['owner-invites'] });
    } catch (error) {
      failed(error, 'Could not make a code');
    } finally {
      setBusy(false);
    }
  };
  const deleteCode = async (invite: Invite) => {
    try {
      await remove(`/owner/invites/${invite.id}`);
      await queryClient.invalidateQueries({ queryKey: ['owner-invites'] });
    } catch (error) {
      failed(error, 'Could not delete the code');
    }
  };
  return (
    <>
      <h3>Sign-up</h3>
      <p className="settings-help">
        Who can make a new account on this server. This switch wins over the server’s settings file and stays
        after a restart.
      </p>
      <section className="settings-card owner-signup" aria-label="Sign-up">
        <div className="segmented" role="group" aria-label="Who can sign up">
          <Button
            className={mode === 'invite' ? 'active' : ''}
            aria-pressed={mode === 'invite'}
            disabled={busy || !mode}
            onClick={() => void setMode('invite')}
          >
            Invite only
          </Button>
          <Button
            className={mode === 'open' ? 'active' : ''}
            aria-pressed={mode === 'open'}
            disabled={busy || !mode}
            onClick={() => void setMode('open')}
          >
            Open to anyone
          </Button>
        </div>
        <p className="settings-help">
          {mode === 'open'
            ? 'Anyone who can reach this server can make an account.'
            : 'New people need a sign-up code from you. Each code works once and lasts 7 days.'}
        </p>
        <div className="report-actions report-actions-start">
          <Button className="secondary-button" disabled={busy} onClick={() => void makeCode()}>
            <Ticket size={16} /> Make a sign-up code
          </Button>
        </div>
        {newCode && (
          <div className="owner-code" role="status">
            <p>
              Send this code to the person you’re inviting. They paste it into “Invitation code” when they
              make their account. It works once, until {new Date(newCode.expiresAt).toLocaleDateString()}.
            </p>
            <code>{newCode.code}</code>
            <span className="owner-account-actions">
              <Button
                className="secondary-button"
                onClick={() => void navigator.clipboard.writeText(newCode.code)}
              >
                <Copy size={14} /> Copy
              </Button>
              <Button className="secondary-button" onClick={() => setNewCode(null)}>
                Done
              </Button>
            </span>
          </div>
        )}
        {!!invites.data?.invites.length && (
          <ul className="db-backup-list">
            {invites.data.invites.map((invite) => (
              <li key={invite.id}>
                <span>
                  <strong>Unused code</strong> · made {new Date(invite.createdAt).toLocaleDateString()} ·
                  works until {new Date(invite.expiresAt).toLocaleDateString()}
                </span>
                <Button className="secondary-button" onClick={() => void deleteCode(invite)}>
                  <Trash2 size={14} /> Delete
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
