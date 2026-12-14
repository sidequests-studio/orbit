import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Globe, Laptop, Smartphone } from 'lucide-react';
import { api, post, remove } from './api';
import { addBellNote } from './bellNotes';
import { addLocalNotice } from './localInbox';
import { confirmAction } from './overlays';
import { newRecoveryCode, recoveryProof } from './recoveryCode';
import { useUI } from './store';
import { Button } from './ui/button';
import { TextField } from './ui/TextField';

/** Day 2 #7: one PC, phone or browser signed in to your account. */
export type DeviceSession = {
  id: string;
  device: string;
  createdAt: number;
  lastSeenAt: number | null;
  current: boolean;
};
const SIGN_INS_CHANGED = 'orbit:sign-ins-changed';
const knownKey = (userId: string) => `orbit:known-sign-ins:${userId}`;
const when = (at: number) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
let checks: Promise<void> = Promise.resolve();

/**
 * Day 2 #7: a sign-in this PC hasn't seen before drops from the bell ("New sign-in") and stays in your inbox. The
 * first check on a PC only remembers what's there. Runs on connect (sign-ins made while Orbit was closed) and when
 * the server says the account's sign-ins changed.
 */
export function checkNewSignIns(userId: string) {
  checks = checks.then(async () => {
    let sessions: DeviceSession[];
    try {
      sessions = (await api<{ sessions: DeviceSession[] }>('/account/sessions')).sessions;
    } catch {
      return; // Offline or signed out; the next connect checks again.
    }
    let known: string[] | null = null;
    try {
      const raw = localStorage.getItem(knownKey(userId));
      if (raw) known = JSON.parse(raw) as string[];
    } catch {
      known = null;
    }
    if (Array.isArray(known))
      for (const session of sessions) {
        if (session.current || known.includes(session.id)) continue;
        addBellNote({
          id: `sign-in:${session.id}`,
          kind: 'security',
          title: 'New sign-in',
          text: `${session.device} · ${when(session.createdAt)}`,
          open: () => useUI.getState().openSettingsAt('Signed-in devices'),
        });
        addLocalNotice(
          userId,
          'New sign-in to your account',
          `${session.device} signed in on ${when(session.createdAt)}. If it wasn't you, sign it out in Settings → Signed-in devices and change your password.`,
        );
      }
    try {
      localStorage.setItem(knownKey(userId), JSON.stringify(sessions.map((session) => session.id)));
    } catch {
      // Not remembered: the same sign-in may be noted once more.
    }
    window.dispatchEvent(new Event(SIGN_INS_CHANGED));
  });
}

const deviceIcon = (device: string) =>
  device.startsWith('Orbit app') ? (
    <Laptop size={18} />
  ) : /Android|iPhone|iPad/.test(device) ? (
    <Smartphone size={18} />
  ) : (
    <Globe size={18} />
  );

/** Day 2 #7: Settings → Signed-in devices — every sign-in, with sign out per device and everywhere else. */
export function SignedInDevices({ userId }: { userId: string }) {
  const list = useQuery({
    queryKey: ['account-sessions', userId],
    queryFn: () => api<{ sessions: DeviceSession[] }>('/account/sessions'),
  });
  const { refetch } = list;
  useEffect(() => {
    const changed = () => void refetch();
    window.addEventListener(SIGN_INS_CHANGED, changed);
    return () => window.removeEventListener(SIGN_INS_CHANGED, changed);
  }, [refetch]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const sessions = list.data?.sessions ?? [];
  const others = sessions.filter((session) => !session.current);
  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setMessage(await action());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not sign that device out.');
    } finally {
      setBusy(false);
      void refetch();
    }
  }
  const signOut = async (session: DeviceSession) => {
    if (
      !(await confirmAction({
        title: 'Sign out this device?',
        body: `${session.device} will have to sign in again.`,
        confirmLabel: 'Sign out',
        danger: true,
      }))
    )
      return;
    await run(async () => {
      await remove(`/account/sessions/${session.id}`);
      return `${session.device} is signed out.`;
    });
  };
  const signOutOthers = async () => {
    if (
      !(await confirmAction({
        title: 'Sign out everywhere else?',
        body: 'Every other PC, phone and browser will have to sign in again. This device stays signed in.',
        confirmLabel: 'Sign out everywhere else',
        danger: true,
      }))
    )
      return;
    await run(async () => {
      const { signedOut } = await post<{ signedOut: number }>('/account/sessions/sign-out-others', {});
      return signedOut === 1 ? 'Signed out 1 other device.' : `Signed out ${signedOut} other devices.`;
    });
  };
  return (
    <section aria-label="Signed-in devices">
      <h3>Signed-in devices</h3>
      <p className="settings-help">
        Every PC, phone and browser signed in to your account. If you don't recognise one, sign it out and
        change your password. A new sign-in shows under the bell.
      </p>
      {list.isPending && <p className="settings-help">Reading your devices…</p>}
      {list.isError && (
        <p className="settings-help" role="alert">
          Could not read your devices.
        </p>
      )}
      <ul className="db-backup-list device-list">
        {sessions.map((session) => (
          <li key={session.id}>
            <span className="device-icon" aria-hidden="true">
              {deviceIcon(session.device)}
            </span>
            <span>
              <strong>{session.device}</strong>
              {session.current && <span className="device-current"> · This device</span>}
              <small>
                Signed in {when(session.createdAt)}
                {!session.current && session.lastSeenAt ? ` · last used ${when(session.lastSeenAt)}` : ''}
              </small>
            </span>
            {!session.current && (
              <Button className="secondary-button" disabled={busy} onClick={() => void signOut(session)}>
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 0 && (
        <Button className="secondary-button" disabled={busy} onClick={() => void signOutOthers()}>
          Sign out everywhere else
        </Button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-help" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

export function AccountSecurity({ userId }: { userId: string }) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ['account-security', userId],
    queryFn: () => api<{ recoveryEnabled: boolean }>('/account/security'),
  });
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function perform(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Account update failed.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function changePassword() {
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    await perform(async () => {
      await post('/account/password', { currentPassword, newPassword }, { 'X-Nexus-Account': userId });
      window.dispatchEvent(new Event('nexus:session-renewed'));
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setMessage('Password changed. Other sessions have been signed out.');
    });
  }
  async function generateCode() {
    await perform(async () => {
      const next = newRecoveryCode();
      await post(
        '/account/recovery',
        { currentPassword, proof: await recoveryProof(next) },
        { 'X-Nexus-Account': userId },
      );
      setCode(next);
      setCurrentPassword('');
      await queryClient.invalidateQueries({ queryKey: ['account-security', userId] });
      setMessage('A new recovery code is ready. Save it securely; the previous code no longer works.');
    });
  }
  return (
    <section aria-label="Account security">
      <h3>Account security</h3>
      <p className="settings-help">
        Change your password or create a recovery code. Recovery needs your saved code; no email service is
        required.
      </p>
      <TextField
        label="CURRENT PASSWORD"
        type="password"
        value={currentPassword}
        onChange={setCurrentPassword}
      />
      <TextField
        label="NEW PASSWORD"
        type="password"
        value={newPassword}
        onChange={setNewPassword}
        placeholder="At least 10 characters"
      />
      <TextField
        label="CONFIRM NEW PASSWORD"
        type="password"
        value={confirmPassword}
        onChange={setConfirmPassword}
      />
      <Button
        type="button"
        className="secondary-button"
        disabled={busy || !currentPassword || newPassword.length < 10 || !confirmPassword}
        onClick={() => void changePassword()}
      >
        Change password
      </Button>
      <p className="settings-help">
        {status.data?.recoveryEnabled
          ? 'Recovery code enabled.'
          : status.isError
            ? 'Could not read recovery status.'
            : status.isPending
              ? 'Reading recovery status…'
              : 'No recovery code has been created.'}
      </p>
      <Button
        type="button"
        className="secondary-button"
        disabled={busy || !currentPassword}
        onClick={() => void generateCode()}
      >
        {status.data?.recoveryEnabled ? 'Replace recovery code' : 'Create recovery code'}
      </Button>
      {code && (
        <div className="recovery-code-box">
          <p>Save this recovery code. It is shown only during this session.</p>
          <code style={{ overflowWrap: 'anywhere' }}>{code}</code>
          <Button
            type="button"
            className="secondary-button"
            onClick={() =>
              void navigator.clipboard
                .writeText(code)
                .then(() => setMessage('Recovery code copied.'))
                .catch(() => setError('Could not copy. Select and save the code manually.'))
            }
          >
            Copy recovery code
          </Button>
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="settings-help" role="status">
          {message}
        </p>
      )}
    </section>
  );
}
