// 0.81 (release): two-step sign-in — Settings → Account → Two-step sign-in, and the sign-in screen's code step.
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Copy, Download } from 'lucide-react';
import { ApiError, api, post } from './api';
import { saveText } from './DownloadMyData';
import { QrCode } from './QrCode';
import './twoStep.css';
import { confirmAction } from './overlays';
import { Button } from './ui/button';
import { TextField } from './ui/TextField';

export type TwoStepStatus = { on: boolean; backupCodesLeft: number };
type Setup = { secret: string; uri: string };

export const twoStepQuery = (userId: string) => ({
  queryKey: ['two-step', userId],
  queryFn: () => api<TwoStepStatus>('/account/two-step'),
});
const grouped = (secret: string) => secret.match(/.{1,4}/g)?.join(' ') ?? secret;
const sixDigits = (code: string) => /^\d{6}$/.test(code.replace(/\s/g, ''));

export function TwoStepSettings({ userId, username }: { userId: string; username: string }) {
  const queryClient = useQueryClient();
  const status = useQuery(twoStepQuery(userId));
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const send = <T,>(path: string, body: object) => post<T>(path, body, { 'X-Nexus-Account': userId });
  async function run(work: () => Promise<string>) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      setMessage(await work());
      await queryClient.invalidateQueries({ queryKey: ['two-step', userId] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'That didn’t work. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const copy = (text: string, done: string) =>
    void navigator.clipboard
      .writeText(text)
      .then(() => setMessage(done))
      .catch(() => setError('Could not copy. Select it and copy it yourself.'));
  const start = () =>
    run(async () => {
      setSetup(await send<Setup>('/account/two-step/setup', { password }));
      setPassword('');
      setBackupCodes(null);
      return 'Add Orbit to your authenticator app, then type the code it shows.';
    });
  const confirm = () =>
    run(async () => {
      const result = await send<{ backupCodes: string[] }>('/account/two-step/enable', { code });
      setSetup(null);
      setCode('');
      setBackupCodes(result.backupCodes);
      return 'Two-step sign-in is on. Signing in now takes your password and a code from the app.';
    });
  const newCodes = () =>
    run(async () => {
      const result = await send<{ backupCodes: string[] }>('/account/two-step/backup-codes', {
        password,
        code,
      });
      setPassword('');
      setCode('');
      setBackupCodes(result.backupCodes);
      return 'New backup codes are ready. The old ones no longer work.';
    });
  const turnOff = async () => {
    const ok = await confirmAction({
      title: 'Turn off two-step sign-in?',
      body: 'Signing in will take only your password again.',
      confirmLabel: 'Turn off',
      danger: true,
    });
    if (!ok) return;
    await run(async () => {
      await send('/account/two-step/disable', { password, code });
      setPassword('');
      setCode('');
      setBackupCodes(null);
      return 'Two-step sign-in is off.';
    });
  };
  const on = status.data?.on;
  return (
    <section aria-label="Two-step sign-in">
      <h3>Two-step sign-in</h3>
      <p className="settings-help">
        After your password, Orbit also asks for a 6-digit code from an authenticator app on your phone
        (Google Authenticator, Microsoft Authenticator, 2FAS, Aegis, 1Password…), so a stolen password alone
        can’t get in.
      </p>
      {status.isPending && <p className="settings-help">Reading…</p>}
      {status.isError && (
        <p className="settings-help" role="alert">
          Could not read your two-step sign-in.
        </p>
      )}
      {status.data && !on && !setup && (
        <>
          <p className="settings-help">Two-step sign-in is off.</p>
          <TextField
            label="YOUR PASSWORD"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
          />
          <Button
            type="button"
            className="secondary-button"
            disabled={busy || !password}
            onClick={() => void start()}
          >
            Turn on two-step sign-in
          </Button>
        </>
      )}
      {setup && (
        <div className="recovery-code-box">
          <p>
            1. In your authenticator app, add an account and scan this code — or, on the phone itself, copy
            the key under it and type it in (time-based).
          </p>
          <QrCode text={setup.uri} label="QR code for your authenticator app" />
          <div className="two-step-key">
            <code>{grouped(setup.secret)}</code>
            <Button
              type="button"
              className="secondary-button"
              onClick={() => copy(setup.secret, 'Key copied.')}
            >
              <Copy size={14} /> Copy key
            </Button>
            <Button
              type="button"
              className="secondary-button"
              onClick={() => copy(setup.uri, 'Link copied.')}
            >
              <Copy size={14} /> Copy link
            </Button>
          </div>
          <p>2. Type the 6-digit code the app shows for Orbit.</p>
          <TextField
            label="CODE FROM THE APP"
            value={code}
            onChange={setCode}
            placeholder="123456"
            autoComplete="one-time-code"
            maxLength={7}
            verbatim
          />
          <Button
            type="button"
            className="primary-button"
            disabled={busy || !sixDigits(code)}
            onClick={() => void confirm()}
          >
            Turn on
          </Button>
          <Button
            type="button"
            className="text-button"
            onClick={() => {
              setSetup(null);
              setCode('');
            }}
          >
            Cancel
          </Button>
        </div>
      )}
      {backupCodes && (
        <div className="recovery-code-box">
          <p>
            Save these backup codes somewhere safe. Each one signs you in once without your phone. They’re
            shown only now.
          </p>
          <ol>
            {backupCodes.map((backup) => (
              <li key={backup}>
                <code>{backup}</code>
              </li>
            ))}
          </ol>
          <Button
            type="button"
            className="secondary-button"
            onClick={() => copy(backupCodes.join('\n'), 'Backup codes copied.')}
          >
            <Copy size={14} /> Copy codes
          </Button>
          <Button
            type="button"
            className="secondary-button"
            onClick={() =>
              saveText(
                `Orbit backup codes for ${username}. Each one works once.\n\n${backupCodes.join('\n')}\n`,
                `orbit-backup-codes-${username}.txt`,
              )
            }
          >
            <Download size={14} /> Save as .txt
          </Button>
          <Button type="button" className="text-button" onClick={() => setBackupCodes(null)}>
            Done
          </Button>
        </div>
      )}
      {on && (
        <>
          <p className="settings-help">
            Two-step sign-in is on.{' '}
            {status.data?.backupCodesLeft === 1
              ? '1 backup code left.'
              : `${status.data?.backupCodesLeft ?? 0} backup codes left.`}{' '}
            To make new backup codes or turn it off, type your password and a code.
          </p>
          <TextField
            label="YOUR PASSWORD"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
          />
          <TextField
            label="CODE FROM THE APP OR A BACKUP CODE"
            value={code}
            onChange={setCode}
            autoComplete="one-time-code"
            maxLength={32}
            verbatim
          />
          <Button
            type="button"
            className="secondary-button"
            disabled={busy || !password || !code.trim()}
            onClick={() => void newCodes()}
          >
            Make new backup codes
          </Button>
          <Button
            type="button"
            className="danger-button"
            disabled={busy || !password || !code.trim()}
            onClick={() => void turnOff()}
          >
            Turn off two-step sign-in
          </Button>
        </>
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

/** The sign-in's second step: the password was right, and a code from the app (or a backup code) finishes it. */
export function SignInCode({
  token,
  onSignedIn,
  onRestart,
}: {
  token: string;
  onSignedIn: (userId: string) => void | Promise<void>;
  /** The sign-in ended (timed out, too many wrong codes, or Back): enter the password again. */
  onRestart: (reason: string) => void;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const result = await post<{ user: { id: string } }>('/auth/two-step', { token, code });
      await onSignedIn(result.user.id);
    } catch (cause) {
      const text = cause instanceof Error ? cause.message : 'Sign in failed';
      if (cause instanceof ApiError && cause.status === 410) onRestart(text);
      else setError(text);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} aria-label="Two-step sign-in">
      <p className="settings-help">
        Open your authenticator app and type the 6-digit code for Orbit. No phone? Type one of your backup
        codes.
      </p>
      <TextField
        label="TWO-STEP CODE"
        value={code}
        onChange={setCode}
        placeholder="123456"
        autoComplete="one-time-code"
        maxLength={32}
        verbatim
      />
      {error && (
        <p className="form-error">
          <AlertCircle size={16} />
          {error}
        </p>
      )}
      <Button className="primary-button full" disabled={busy || !code.trim()}>
        {busy ? 'Please wait…' : 'Sign in'}
      </Button>
      <Button type="button" className="text-button auth-switch" onClick={() => onRestart('')}>
        Back
      </Button>
    </form>
  );
}
