import { recoveryProof } from './recoveryCode';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle } from 'lucide-react';
import { api, post } from './api';
import type { LocalSignOutStatus } from './offline';
import { brandControlStyle, useBranding } from './BrandingProvider';
import { BrandName, OrbitLogo } from './OrbitBrand';
import { TextField } from './ui/TextField';
import { InviteBanner } from './inviteLinks';
import { SignedInHere } from './accounts';
import { BirthDateFields, completeDate, takeAuthNotice, turns13, type BirthDate } from './people';
import { ageBlockedUntil, deviceId, rememberAgeBlock } from './deviceId';
import { SignInCode } from './TwoStep';
import { SignUpConsent } from './legal';
import { LEGAL_VERSION } from '../shared/legal';
import { appChangesServer, changeAppServer } from './androidApp';
import { changeIOSServer, iosChangesServer } from './iosApp';

/**
 * 0.68.1 (bug list): in the desktop app, which server this sign-in is for and a way to change it. Someone who picked
 * "This computer" by mistake (Orbit remembers the choice) had no visible way back before signing in.
 */
function ConnectionLine() {
  const desktop = window.nexusDesktop;
  // 1.0.0: the Android and iPhone apps ask which server to join, like the PC app; this changes it.
  const changePhoneServer = appChangesServer()
    ? changeAppServer
    : iosChangesServer()
      ? changeIOSServer
      : null;
  if (changePhoneServer) {
    return (
      <p className="auth-foot auth-connection">
        Server: <strong>{window.location.host}</strong>{' '}
        <Button type="button" className="text-button" onClick={changePhoneServer}>
          Change server…
        </Button>
      </p>
    );
  }
  if (!desktop?.chooseConnection) return null;
  return (
    <p className="auth-foot auth-connection">
      {desktop.trustedRemoteInterface ? (
        <>
          Server: <strong>{window.location.host}</strong>
        </>
      ) : (
        'Using the Orbit server on this computer.'
      )}{' '}
      <Button type="button" className="text-button" onClick={() => void desktop.chooseConnection?.()}>
        {desktop.trustedRemoteInterface ? 'Change server…' : 'Connect to a server instead…'}
      </Button>
    </p>
  );
}

export function AuthScreen({
  onSuccess,
  signOutStatus,
  signOutBusy,
  signOutStorageError,
  onRetrySignOut,
}: {
  onSuccess: (userId: string) => void | Promise<void>;
  signOutStatus?: LocalSignOutStatus | null;
  signOutBusy?: boolean;
  signOutStorageError?: string;
  onRetrySignOut?: () => void;
}) {
  const branding = useBranding();
  const registrationConfig = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => api<{ registrationMode: 'open' | 'invite' }>('/auth/config'),
    retry: false,
  });
  const [register, setRegister] = useState(false);
  const [recover, setRecover] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  // 0.59 (#9): why the last account went away (locked by the age check), shown once.
  const [notice, setNotice] = useState(() => takeAuthNotice());
  const [birthDate, setBirthDate] = useState<Partial<BirthDate>>({});
  const [ageBlock, setAgeBlock] = useState(() => ageBlockedUntil());
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [invitationCode, setInvitationCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  // 0.81 (release): the password was right and the account uses two-step sign-in.
  const [twoStepToken, setTwoStepToken] = useState('');
  const inviteRequired = registrationConfig.data?.registrationMode === 'invite';
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (register && !registrationConfig.data) return;
    if (register && ageBlock) return;
    if (register && !completeDate(birthDate)) {
      setError('Pick your birth date (day, month and year).');
      return;
    }
    setError('');
    setLoading(true);
    try {
      if (recover) {
        await post('/auth/recover', {
          username,
          proof: await recoveryProof(recoveryCode),
          newPassword: password,
        });
        setRecover(false);
        setPassword('');
        setRecoveryCode('');
        setNotice(
          'Password reset. Sign in with your new password. Your recovery code was used; create a new one in Settings.',
        );
        return;
      }
      const result = await post<{ user?: { id: string }; twoStepToken?: string }>(
        register ? '/auth/register' : '/auth/login',
        register
          ? {
              username,
              displayName,
              password,
              ...(inviteRequired ? { invitationCode: invitationCode.trim() } : {}),
              birthDate,
              // 0.82 (legal): pressing "Agree and create account" is agreeing to this version.
              acceptedTerms: LEGAL_VERSION,
            }
          : // 0.81 (release): this app can ask for a two-step code.
            { username, password, twoStep: true },
        // 0.81.1 (security): sign-ins send it too, so a device that signed in before isn't locked out by strangers.
        { 'X-Orbit-Device': await deviceId() },
      );
      if (result.twoStepToken) {
        setPassword('');
        setTwoStepToken(result.twoStepToken);
        return;
      }
      await onSuccess(result.user!.id);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Sign in failed';
      // Too young: this device can't simply try another date.
      if (register && /at least 13/.test(message) && completeDate(birthDate)) {
        const until = Math.max(turns13(birthDate), Date.now() + 24 * 60 * 60_000);
        rememberAgeBlock(until);
        setAgeBlock(until);
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  }
  const accountSwitchBlocked = !!signOutStatus && signOutStatus !== 'complete';
  const switchMessage =
    signOutStatus === 'pending'
      ? signOutBusy
        ? 'Signing out and clearing this device…'
        : 'The previous account switch was interrupted. Retry before signing in.'
      : signOutStatus === 'server-failed'
        ? 'The host could not be reached to revoke the previous session. This device is locked until that succeeds.'
        : signOutStatus === 'clear-failed'
          ? 'Some saved data on this device could not be cleared. Retry before signing in.'
          : signOutStatus === 'both-failed'
            ? 'The host session was not revoked, and some saved data could not be cleared. Retry before signing in.'
            : '';
  return (
    <main className="auth-screen" style={brandControlStyle(branding)}>
      <div className="auth-glow" />
      <div className="auth-card">
        <OrbitLogo size={84} className="auth-logo" />
        <p className="eyebrow">YOUR FRIENDS, YOUR SERVER</p>
        <h1>
          Welcome to <BrandName name={branding.name} />
        </h1>
        <p className="auth-subtitle">{branding.tagline}</p>
        <InviteBanner />
        {switchMessage && (
          <p className="form-error" role="alert">
            <AlertCircle size={16} /> {switchMessage}
          </p>
        )}
        {signOutStorageError && (
          <p className="form-error" role="alert">
            <AlertCircle size={16} /> {signOutStorageError}
          </p>
        )}
        {accountSwitchBlocked && !signOutBusy && onRetrySignOut && (
          <Button className="secondary-button full" type="button" onClick={onRetrySignOut}>
            Retry sign-out and clear this device
          </Button>
        )}
        {twoStepToken ? (
          <SignInCode
            token={twoStepToken}
            onSignedIn={onSuccess}
            onRestart={(reason) => {
              setTwoStepToken('');
              setError(reason);
            }}
          />
        ) : (
          <form onSubmit={submit}>
            {/* 0.80: as typed: a phone keyboard capitalises and "corrects" words (the iPhone test once failed to sign in). */}
            <TextField
              label="USERNAME"
              value={username}
              onChange={setUsername}
              placeholder="Your username"
              autoComplete="username"
              verbatim
            />
            {register && (
              <>
                <TextField
                  label="DISPLAY NAME"
                  value={displayName}
                  onChange={setDisplayName}
                  placeholder="How others see you"
                />
                <div className="field">
                  <span>BIRTH DATE</span>
                  <BirthDateFields value={birthDate} onChange={setBirthDate} disabled={!!ageBlock} />
                  <small className="settings-help">
                    You need to be at least 13. Only the day and month are kept, for birthday wishes you can
                    turn off, and whether you’re 18 yet (if you aren’t, the day you will be), for
                    age-restricted channels.
                  </small>
                </div>
                {!!ageBlock && (
                  <p className="form-error" role="alert">
                    <AlertCircle size={16} />
                    Sorry — you need to be at least 13 to use Orbit, so this device can’t make an account for
                    now.
                  </p>
                )}
                {inviteRequired && (
                  <label className="field">
                    <span>INVITATION CODE</span>
                    <Input
                      value={invitationCode}
                      onChange={(event) => setInvitationCode(event.target.value)}
                      placeholder="Code from your host"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </label>
                )}
              </>
            )}
            {recover && (
              <TextField
                label="RECOVERY CODE"
                value={recoveryCode}
                onChange={setRecoveryCode}
                placeholder="NX-…"
                verbatim
              />
            )}
            <TextField
              label={recover ? 'NEW PASSWORD' : 'PASSWORD'}
              type="password"
              value={password}
              onChange={setPassword}
              placeholder="At least 10 characters"
            />
            {register && registrationConfig.isError && (
              <p className="form-error">
                <AlertCircle size={16} />
                Could not load registration settings. Check the connection and try again.
              </p>
            )}
            {error && (
              <p className="form-error">
                <AlertCircle size={16} />
                {error}
              </p>
            )}
            {register && <SignUpConsent />}
            <Button
              className="primary-button full"
              disabled={
                loading ||
                signOutBusy ||
                accountSwitchBlocked ||
                (register && (!registrationConfig.data || !!ageBlock))
              }
            >
              {loading
                ? 'Please wait…'
                : register && registrationConfig.isPending
                  ? 'Checking registration…'
                  : recover
                    ? 'Reset password'
                    : register
                      ? 'Agree and create account'
                      : 'Sign in'}
            </Button>
          </form>
        )}
        {!twoStepToken && (
          <Button
            className="text-button auth-switch"
            onClick={() => {
              setRegister(!register);
              setRecover(false);
              setNotice('');
              setError('');
              setInvitationCode('');
            }}
          >
            {register ? 'Already have an account? Sign in' : 'New here? Create an account'}
          </Button>
        )}
        {!register && !twoStepToken && (
          <Button
            type="button"
            className="text-button auth-switch"
            disabled={loading || accountSwitchBlocked}
            onClick={() => {
              setRecover(!recover);
              setError('');
              setNotice('');
              setPassword('');
            }}
          >
            {recover ? 'Back to sign in' : 'Forgot password?'}
          </Button>
        )}
        {recover && (
          <p className="settings-help">
            Use the recovery code you created in Settings. Without it, this form cannot reset your password.
          </p>
        )}
        {notice && (
          <p className="settings-help" role="status">
            {notice}
          </p>
        )}
        <p className="auth-foot">Accounts and messages live on the host computer.</p>
        <ConnectionLine />
        <SignedInHere />
      </div>
    </main>
  );
}
