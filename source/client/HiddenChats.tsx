// 0.40 (feedback 3): hidden chats behind a PIN. The PIN dialog unlocks them for this session;
// Settings → Privacy sets, changes or removes the PIN.
import { useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Bootstrap, Conversation } from '../shared/types';
import { api, ApiError, post } from './api';
import { useUI } from './store';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

const PIN_PATTERN = /^\d{4,8}$/;

function PinInput({
  label,
  value,
  onChange,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <label className="field pin-field">
      <span>{label}</span>
      <input
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={8}
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ''))}
      />
    </label>
  );
}

/** Asks for your PIN and hands back the hidden chats it unlocks (0.59: or says it was the decoy PIN). */
export function PinDialog({
  open,
  onClose,
  onUnlocked,
  decoySupported = false,
}: {
  open: boolean;
  onClose: () => void;
  onUnlocked: (chats: Conversation[], decoy?: boolean) => void;
  decoySupported?: boolean;
}) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPin('');
    setError('');
    setWrong(false);
    onClose();
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!PIN_PATTERN.test(pin) || busy) return;
    setBusy(true);
    setError('');
    try {
      if (decoySupported) {
        const result = await post<{ conversations: Conversation[]; decoy: boolean }>('/hidden-chats/unlock', {
          pin,
        });
        setPin('');
        setWrong(false);
        onUnlocked(result.conversations, result.decoy);
        return;
      }
      const chats = await post<Conversation[]>('/hidden-chats/open', { pin });
      setPin('');
      setWrong(false);
      onUnlocked(chats);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not open hidden chats.');
      // 0.53 (#41): resetting a forgotten PIN lives in Settings; say so after a wrong PIN.
      setWrong(problem instanceof ApiError && problem.status === 403);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal open={open} onOpenChange={(value) => !value && close()} title="Hidden chats">
      <form className="pin-form" onSubmit={submit}>
        <p className="settings-help">Enter your PIN to see your hidden chats.</p>
        <PinInput label="PIN" value={pin} onChange={setPin} autoFocus />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {wrong && (
          <p className="settings-help pin-reset-hint">
            Forgot your PIN? You can reset it with your account password in{' '}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                close();
                useUI.getState().openSettingsAt('Hidden chats');
              }}
            >
              Settings → Hidden chats
            </button>
            .
          </p>
        )}
        <div className="dialog-actions">
          <Button type="button" className="secondary-button" onClick={close}>
            Cancel
          </Button>
          <Button type="submit" className="primary-button" disabled={busy || !PIN_PATTERN.test(pin)}>
            {busy ? 'Checking…' : 'Unlock'}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** 0.59 (#26): Settings → Hidden chats → a decoy PIN, which opens made-up chats instead of the hidden ones. */
function DecoyPinSettings({ data, notify }: { data: Bootstrap; notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const decoySet = !!data.settings.decoyPin;
  const [mode, setMode] = useState<'idle' | 'set' | 'remove'>('idle');
  const [realPin, setRealPin] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = () => {
    setMode('idle');
    setRealPin('');
    setPin('');
    setAgain('');
    setError('');
  };
  async function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (mode === 'set') {
      if (!PIN_PATTERN.test(pin)) return setError('Use 4 to 8 digits.');
      if (pin !== again) return setError("The two PINs don't match.");
    }
    setBusy(true);
    try {
      if (mode === 'set')
        await api('/hidden-chats/decoy', { method: 'PUT', body: JSON.stringify({ pin, realPin }) });
      else await post('/hidden-chats/decoy/remove', { realPin });
      notify(mode === 'set' ? 'Decoy PIN saved' : 'Decoy PIN removed');
      reset();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="decoy-pin-settings">
      <h4 className="appearance-subhead">Decoy PIN</h4>
      <p className="settings-help">
        If someone makes you open your hidden chats, type this PIN instead: Orbit shows a few ordinary made-up
        chats, and your real hidden chats stay hidden. {decoySet ? 'A decoy PIN is set.' : ''}
      </p>
      {mode === 'idle' ? (
        <div className="settings-row-actions">
          <Button className="secondary-button" onClick={() => setMode('set')}>
            {decoySet ? 'Change decoy PIN' : 'Set a decoy PIN'}
          </Button>
          {decoySet && (
            <Button className="secondary-button danger" onClick={() => setMode('remove')}>
              Remove decoy PIN
            </Button>
          )}
        </div>
      ) : (
        <form className="pin-form" onSubmit={save}>
          <PinInput label="YOUR REAL PIN" value={realPin} onChange={setRealPin} autoFocus />
          {mode === 'set' && (
            <>
              <PinInput label="DECOY PIN (4–8 DIGITS, NOT YOUR REAL ONE)" value={pin} onChange={setPin} />
              <PinInput label="DECOY PIN AGAIN" value={again} onChange={setAgain} />
            </>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="settings-row-actions">
            <Button type="button" className="secondary-button" onClick={reset}>
              Cancel
            </Button>
            <Button
              type="submit"
              className={mode === 'remove' ? 'danger-button solid' : 'primary-button'}
              disabled={busy}
            >
              {busy ? 'Saving…' : mode === 'remove' ? 'Remove decoy PIN' : 'Save decoy PIN'}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Settings → Privacy → Hidden chats. */
export function HiddenChatsSettings({ data, notify }: { data: Bootstrap; notify: (text: string) => void }) {
  const queryClient = useQueryClient();
  const pinSet = !!data.settings.hiddenChats?.pinSet;
  // 0.53 (#7, #41): "Forgot your PIN?" lives here — your account password sets a new PIN.
  const [mode, setMode] = useState<'idle' | 'set' | 'remove' | 'forgot'>('idle');
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const reset = () => {
    setMode('idle');
    setCurrent('');
    setPassword('');
    setPin('');
    setAgain('');
    setError('');
  };
  const choosingPin = mode === 'set' || mode === 'forgot';
  async function save(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (mode === 'forgot' && !password) return setError('Enter your account password.');
    if (choosingPin) {
      if (!PIN_PATTERN.test(pin)) return setError('Use 4 to 8 digits.');
      if (pin !== again) return setError("The two PINs don't match.");
    }
    setBusy(true);
    try {
      if (mode === 'forgot') await post('/hidden-chats/pin/reset', { password, pin });
      else if (mode === 'set')
        await api('/hidden-chats/pin', {
          method: 'PUT',
          body: JSON.stringify(pinSet ? { pin, currentPin: current } : { pin }),
        });
      else await post('/hidden-chats/pin/remove', { pin: current });
      notify(
        mode === 'forgot'
          ? 'New PIN set'
          : mode === 'set'
            ? pinSet
              ? 'PIN changed'
              : 'Hidden chats are now behind your PIN'
            : 'PIN removed',
      );
      reset();
      await queryClient.invalidateQueries({ queryKey: ['bootstrap'] });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'That did not work.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="hidden-chats-settings">
      <h3>Hidden chats</h3>
      <p className="settings-help">
        {pinSet
          ? 'Hidden chats stay out of your chat list, even when new messages arrive, until you enter your PIN (chat list → Hidden chats). They make no sounds or pop-ups.'
          : 'Set a PIN and chats you hide (right-click a chat → Hide conversation) stay hidden until you enter it. Without a PIN, a hidden chat comes back when someone writes.'}
      </p>
      {mode === 'idle' ? (
        <div className="settings-row-actions">
          <Button className="secondary-button" onClick={() => setMode('set')}>
            {pinSet ? 'Change PIN' : 'Set a PIN'}
          </Button>
          {pinSet && (
            <Button className="secondary-button danger" onClick={() => setMode('remove')}>
              Remove PIN
            </Button>
          )}
          {pinSet && (
            <button type="button" className="link-button" onClick={() => setMode('forgot')}>
              Forgot your PIN?
            </button>
          )}
        </div>
      ) : (
        <form className="pin-form" onSubmit={save}>
          {mode === 'forgot' ? (
            <>
              <p className="settings-help">Enter your account password and choose a new PIN.</p>
              <label className="field pin-field">
                <span>ACCOUNT PASSWORD</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
            </>
          ) : (
            pinSet && <PinInput label="CURRENT PIN" value={current} onChange={setCurrent} autoFocus />
          )}
          {choosingPin && (
            <>
              <PinInput label="NEW PIN (4–8 DIGITS)" value={pin} onChange={setPin} autoFocus={!pinSet} />
              <PinInput label="NEW PIN AGAIN" value={again} onChange={setAgain} />
            </>
          )}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="settings-row-actions">
            <Button type="button" className="secondary-button" onClick={reset}>
              Cancel
            </Button>
            <Button
              type="submit"
              className={mode === 'remove' ? 'danger-button solid' : 'primary-button'}
              disabled={busy}
            >
              {busy ? 'Saving…' : mode === 'remove' ? 'Remove PIN' : 'Save PIN'}
            </Button>
          </div>
        </form>
      )}
      {pinSet && data.features?.includes('decoy-pin') && <DecoyPinSettings data={data} notify={notify} />}
    </div>
  );
}
