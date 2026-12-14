// 0.68 (Day 1, 3 Dec 2026): the screens for end-to-end encryption — the recovery key shown once, unlocking a new
// device (recovery key or approval from another device), approving a device, the lock in a chat's header and
// Settings → Encryption. The keys and the crypto live in e2ee.ts.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertTriangle, Copy, Download, Lock, LockOpen, ShieldCheck } from 'lucide-react';
import type { Conversation, User } from '../shared/types';
import { approvalCodeReady } from '../shared/e2ee';
import {
  approveDevice,
  askAnotherDevice,
  confirmKeyChange,
  declineDevice,
  makeNewRecoveryKey,
  problemMessage,
  resetEncryption,
  safetyNumberWith,
  unlockWithRecoveryKey,
  useE2ee,
  type DeviceRequest,
} from './e2ee';
import { useUI } from './store';
import { Button } from './ui/button';
import { arrowFocus } from './ui/arrowFocus';
import { Modal } from './ui/Modal';

const problemText = (problem: unknown, fallback: string) =>
  problem instanceof Error && problem.message ? problemMessage(problem) : fallback;
const nameIn = (users: User[], id: string) => users.find((user) => user.id === id)?.displayName ?? 'Someone';

/** How this device calls itself when it asks another device for the keys. */
export function thisDeviceName(agent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const system = /Windows/i.test(agent)
    ? 'Windows'
    : /iPhone|iPad/i.test(agent)
      ? 'iPhone or iPad'
      : /Mac/i.test(agent)
        ? 'Mac'
        : /Android/i.test(agent)
          ? 'Android'
          : /Linux/i.test(agent)
            ? 'Linux'
            : 'a device';
  return `${/Electron/i.test(agent) ? 'Orbit app' : 'Browser'} on ${system}`;
}

/** Everything that pops up on its own: rendered once in the workspace. */
export function E2eeHost({ waitFor = false }: { waitFor?: boolean }) {
  const status = useE2ee((state) => state.status);
  const recovery = useE2ee((state) => state.recoveryToShow);
  const dismissed = useE2ee((state) => state.unlockDismissed);
  const requests = useE2ee((state) => state.deviceRequests);
  const [laterIds, setLaterIds] = useState<string[]>([]);
  const waiting = status === 'ready' ? requests.find((request) => !laterIds.includes(request.id)) : undefined;
  // Settings → Encryption → "Approve…" brings back a request put off with "Later".
  useEffect(() => {
    const again = (event: Event) =>
      setLaterIds((ids) => ids.filter((id) => id !== (event as CustomEvent<string>).detail));
    window.addEventListener('orbit:e2ee-approve', again);
    return () => window.removeEventListener('orbit:e2ee-approve', again);
  }, []);
  if (waitFor) return null;
  return (
    <>
      {recovery && <RecoveryKeyDialog recoveryKey={recovery} />}
      {!recovery && status === 'locked' && !dismissed && <UnlockDialog />}
      {!recovery && waiting && (
        <ApproveDeviceDialog
          key={waiting.id}
          request={waiting}
          onLater={() => setLaterIds((ids) => [...ids, waiting.id])}
        />
      )}
    </>
  );
}

/** Shown once, right after the keys are made (or a new recovery key). Never stored anywhere. */
export function RecoveryKeyDialog({ recoveryKey }: { recoveryKey: string }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [nudge, setNudge] = useState(false);
  const close = () => {
    if (!saved) return setNudge(true);
    useE2ee.setState({ recoveryToShow: null });
  };
  const download = () => {
    const text =
      `Orbit recovery key\n\n${recoveryKey}\n\n` +
      'This key unlocks your encrypted chats on a new device. Keep it somewhere safe and private — ' +
      'anyone with it and your password can read your encrypted messages.\n';
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    link.download = 'orbit-recovery-key.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title="Save your recovery key"
      className="e2ee-dialog"
    >
      <div className="e2ee-body">
        <p className="settings-help">
          Your direct messages and group chats are now end-to-end encrypted: only the people in a chat can
          read it — not the server, and not whoever runs it.
        </p>
        <p className="settings-help">
          This key unlocks them on a new device. Orbit can’t show it again or get it back for you, so save it
          now.
        </p>
        <output className="e2ee-recovery-key" aria-label="Recovery key">
          {recoveryKey}
        </output>
        <div className="settings-row-actions">
          <Button
            type="button"
            className="secondary-button"
            onClick={() =>
              void navigator.clipboard?.writeText(recoveryKey).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            <Copy size={15} /> {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button type="button" className="secondary-button" onClick={download}>
            <Download size={15} /> Save as a file
          </Button>
        </div>
        <label className="private-channel-choice">
          <input
            type="checkbox"
            checked={saved}
            onChange={(event) => {
              setSaved(event.target.checked);
              setNudge(false);
            }}
          />
          <span>I’ve saved my recovery key somewhere safe</span>
        </label>
        {nudge && (
          <p className="form-error" role="alert">
            Tick the box once it’s saved. Without it, a new device can only get your keys from a device that
            has them.
          </p>
        )}
        <div className="settings-row-actions">
          <Button type="button" className="primary-button" disabled={!saved} onClick={close}>
            Done
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** A device without the keys: type the recovery key, or ask a device that has them. */
export function UnlockDialog() {
  const [mode, setMode] = useState<'recovery' | 'device'>('recovery');
  const [typed, setTyped] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);
  const notNow = () => {
    asking.current?.abort();
    useE2ee.setState({ unlockDismissed: true });
  };
  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (busy || !typed.trim()) return;
    setBusy(true);
    setError('');
    try {
      await unlockWithRecoveryKey(typed);
      setTyped('');
    } catch (problem) {
      setError(problemText(problem, 'That recovery key didn’t work.'));
    } finally {
      setBusy(false);
    }
  }
  function ask() {
    asking.current?.abort();
    const controller = new AbortController();
    asking.current = controller;
    setMode('device');
    setCode('');
    setError('');
    askAnotherDevice(thisDeviceName(), setCode, controller.signal).catch((problem) => {
      if (!controller.signal.aborted) setError(problemText(problem, 'Asking your other device didn’t work.'));
    });
  }
  return (
    <Modal open onOpenChange={(open) => !open && notNow()} title="Unlock encryption" className="e2ee-dialog">
      <div className="e2ee-body">
        <p className="settings-help">
          Your chats are end-to-end encrypted. This device doesn’t have your keys yet, so encrypted messages
          show as locked here until you unlock it.
        </p>
        <div className="e2ee-tabs" role="tablist" onKeyDown={arrowFocus}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'recovery'}
            className={mode === 'recovery' ? 'active' : ''}
            onClick={() => {
              asking.current?.abort();
              setMode('recovery');
              setError('');
            }}
          >
            Recovery key
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'device'}
            className={mode === 'device' ? 'active' : ''}
            onClick={ask}
          >
            Another device
          </button>
        </div>
        {mode === 'recovery' ? (
          <form className="pin-form" onSubmit={unlock}>
            <label className="field">
              <span>RECOVERY KEY</span>
              <textarea
                className="e2ee-recovery-input"
                rows={2}
                autoFocus
                spellCheck={false}
                autoComplete="off"
                value={typed}
                placeholder="XXXX-XXXX-XXXX-…"
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="settings-row-actions">
              <Button type="submit" className="primary-button" disabled={busy || !typed.trim()}>
                {busy ? 'Unlocking…' : 'Unlock'}
              </Button>
              <Button type="button" className="secondary-button" onClick={notNow}>
                Not now
              </Button>
            </div>
          </form>
        ) : (
          <div className="pin-form">
            <p className="settings-help">
              On a device where you’re already signed in, open Orbit. It asks whether to approve this device —
              type this code there:
            </p>
            <output className="e2ee-code" aria-label="Approval code">
              {code || '…'}
            </output>
            <p className="settings-help">
              Only approve it if the codes match. This stays open for 15 minutes.
            </p>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <div className="settings-row-actions">
              {error && (
                <Button type="button" className="primary-button" onClick={ask}>
                  Try again
                </Button>
              )}
              <Button type="button" className="secondary-button" onClick={notNow}>
                Not now
              </Button>
            </div>
          </div>
        )}
        <p className="settings-help e2ee-small">
          Lost your recovery key and every other device?{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => {
              notNow();
              useUI.getState().openSettingsAt('Encryption');
            }}
          >
            Start over in Settings → Encryption
          </button>
        </p>
      </div>
    </Modal>
  );
}

/** Another device of yours asks for the keys. Approving needs the code it shows. */
export function ApproveDeviceDialog({ request, onLater }: { request: DeviceRequest; onLater: () => void }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function approve(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await approveDevice(request, typed);
    } catch (problem) {
      setError(problemText(problem, 'Approving didn’t work.'));
      setBusy(false);
    }
  }
  async function decline() {
    setBusy(true);
    try {
      await declineDevice(request.id);
    } catch (problem) {
      setError(problemText(problem, 'Declining didn’t work.'));
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onLater()}
      title="Approve a new device?"
      className="e2ee-dialog"
    >
      <form className="e2ee-body pin-form" onSubmit={approve}>
        <p className="settings-help">
          <strong>{request.device}</strong> wants the keys to your encrypted chats. Only approve it if it’s
          your own device and you just asked from it.
        </p>
        <label className="field pin-field">
          <span>THE 16-CHARACTER CODE IT SHOWS</span>
          <input
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            maxLength={24}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              setError('');
            }}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="settings-row-actions">
          <Button type="submit" className="primary-button" disabled={busy || !approvalCodeReady(typed)}>
            Approve
          </Button>
          <Button
            type="button"
            className="secondary-button danger"
            disabled={busy}
            onClick={() => void decline()}
          >
            It’s not me
          </Button>
          <Button type="button" className="secondary-button" disabled={busy} onClick={onLater}>
            Later
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/** The lock next to a chat's name. Opens what's encrypted, the safety number and any key changes. */
export function EncryptionChip({ chat, meId }: { chat: Conversation; meId: string }) {
  const status = useE2ee((state) => state.status);
  const changes = useE2ee((state) => state.keyChanges);
  const [open, setOpen] = useState(false);
  if (status === 'off') return null;
  const changed = changes.filter((change) => chat.members.some((member) => member.id === change.userId));
  const label =
    status === 'ready'
      ? changed.length
        ? 'Encrypted — someone’s keys changed'
        : 'End-to-end encrypted'
      : 'Encrypted — locked on this device';
  return (
    <>
      <button
        type="button"
        className={`e2ee-chip${changed.length ? ' warn' : ''}${status !== 'ready' ? ' locked' : ''}`}
        title={label}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        {changed.length ? <AlertTriangle size={14} /> : <Lock size={14} />}
      </button>
      {open && <ChatEncryptionDialog chat={chat} meId={meId} onClose={() => setOpen(false)} />}
    </>
  );
}

function ChatEncryptionDialog({
  chat,
  meId,
  onClose,
}: {
  chat: Conversation;
  meId: string;
  onClose: () => void;
}) {
  const status = useE2ee((state) => state.status);
  const changes = useE2ee((state) => state.keyChanges);
  const others = chat.members.filter((member) => member.id !== meId);
  const [numbers, setNumbers] = useState<Record<string, string | null>>({});
  useEffect(() => {
    if (status !== 'ready') return;
    let live = true;
    void Promise.all(
      others.map(async (member) => [member.id, await safetyNumberWith(member.id)] as const),
    ).then((found) => live && setNumbers(Object.fromEntries(found)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, chat.id, others.length]);
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title="End-to-end encryption"
      className="e2ee-dialog"
    >
      <div className="e2ee-body">
        <p className="settings-help">
          Messages, polls and link previews in this chat are locked on the sender’s device and opened on the
          readers’. The server only passes them on — it can’t read them. Files, pictures and calls aren’t
          encrypted yet.
        </p>
        {status !== 'ready' ? (
          <p className="settings-help">
            This device can’t read them yet.{' '}
            <button
              type="button"
              className="link-button"
              onClick={() => useE2ee.setState({ unlockDismissed: false })}
            >
              Unlock encryption
            </button>
          </p>
        ) : (
          <>
            <p className="settings-help">
              To be sure nobody is in the middle, compare the safety number with each person — in person or on
              a call. If it matches on both screens, the chat is between you two only.
            </p>
            <ul className="e2ee-people">
              {others.map((member) => {
                const change = changes.find((item) => item.userId === member.id);
                const number = numbers[member.id];
                return (
                  <li key={member.id}>
                    <strong>{member.displayName}</strong>
                    {change && (
                      <p className="e2ee-warning" role="status">
                        <AlertTriangle size={14} /> {member.displayName}’s keys changed on{' '}
                        {new Date(change.at).toLocaleString()}. They may have reset encryption — or someone
                        may be pretending to be them. New messages still reach them; older ones are only
                        shared once you check.
                      </p>
                    )}
                    {number === undefined ? (
                      <span className="settings-help">…</span>
                    ) : number === null ? (
                      <span className="settings-help">Hasn’t set up encryption yet (an older Orbit).</span>
                    ) : (
                      <code className="e2ee-safety">{number}</code>
                    )}
                    {change && (
                      <Button
                        type="button"
                        className="secondary-button"
                        onClick={() => void confirmKeyChange(member.id)}
                      >
                        <ShieldCheck size={15} /> I checked — it’s really {member.displayName}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Settings → Privacy & safety → Encryption. */
export function EncryptionSettings({ users, notify }: { users: User[]; notify: (text: string) => void }) {
  const status = useE2ee((state) => state.status);
  const error = useE2ee((state) => state.error);
  const requests = useE2ee((state) => state.deviceRequests);
  const changes = useE2ee((state) => state.keyChanges);
  const [mode, setMode] = useState<'idle' | 'reset'>('idle');
  const [password, setPassword] = useState('');
  const [sure, setSure] = useState(false);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  async function newKey() {
    setBusy(true);
    setProblem('');
    try {
      await makeNewRecoveryKey();
      notify('New recovery key made — the old one no longer works');
    } catch (failure) {
      setProblem(problemText(failure, 'Making a new recovery key didn’t work.'));
    } finally {
      setBusy(false);
    }
  }
  async function reset(event: FormEvent) {
    event.preventDefault();
    if (!password || !sure || busy) return;
    setBusy(true);
    setProblem('');
    try {
      await resetEncryption(password);
      setPassword('');
      setSure(false);
      setMode('idle');
      notify('Encryption started over with new keys');
    } catch (failure) {
      setProblem(problemText(failure, 'Starting over didn’t work.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="e2ee-settings">
      <h3>Encryption</h3>
      <p className="settings-help">
        Direct messages and group chats are end-to-end encrypted: only the people in a chat can read them, not
        the server. Server channels, files and calls come next.
      </p>
      <p className={`e2ee-status ${status}`} role="status">
        {status === 'ready' ? <LockOpen size={15} /> : <Lock size={15} />}{' '}
        {status === 'ready'
          ? 'This device has your keys.'
          : status === 'locked'
            ? 'Locked on this device — encrypted messages can’t be read or sent here yet.'
            : status === 'checking'
              ? 'Checking…'
              : status === 'error'
                ? `Couldn’t check your keys: ${error ?? 'unknown problem'}`
                : 'This server doesn’t support encryption yet (update the server).'}
      </p>
      {status === 'locked' && (
        <div className="settings-row-actions">
          <Button
            type="button"
            className="primary-button"
            onClick={() => useE2ee.setState({ unlockDismissed: false })}
          >
            Unlock this device
          </Button>
        </div>
      )}
      {status === 'ready' && (
        <>
          {requests.length > 0 && (
            <ul className="e2ee-people">
              {requests.map((request) => (
                <li key={request.id}>
                  <strong>{request.device}</strong>
                  <span className="settings-help">is waiting to be approved</span>
                  <Button
                    type="button"
                    className="secondary-button"
                    onClick={() =>
                      window.dispatchEvent(new CustomEvent('orbit:e2ee-approve', { detail: request.id }))
                    }
                  >
                    Approve…
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {changes.length > 0 && (
            <ul className="e2ee-people">
              {changes.map((change) => (
                <li key={change.userId}>
                  <p className="e2ee-warning">
                    <AlertTriangle size={14} /> {nameIn(users, change.userId)}’s keys changed on{' '}
                    {new Date(change.at).toLocaleString()}. Check the safety number in your chat with them
                    (the lock next to its name).
                  </p>
                </li>
              ))}
            </ul>
          )}
          <div className="settings-row-actions">
            <Button type="button" className="secondary-button" disabled={busy} onClick={() => void newKey()}>
              Make a new recovery key
            </Button>
          </div>
        </>
      )}
      {(status === 'ready' || status === 'locked') &&
        (mode === 'idle' ? (
          <p className="settings-help e2ee-small">
            Lost your recovery key and every device with your keys?{' '}
            <button type="button" className="link-button" onClick={() => setMode('reset')}>
              Start over with new keys…
            </button>
          </p>
        ) : (
          <form className="pin-form" onSubmit={reset}>
            <p className="e2ee-warning">
              <AlertTriangle size={14} /> Starting over makes new keys. Encrypted messages you can’t read now
              stay unreadable unless someone in the chat shares them again, and everyone you talk to sees that
              your keys changed. Your other devices will need unlocking again.
            </p>
            <label className="field pin-field">
              <span>ACCOUNT PASSWORD</span>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <label className="private-channel-choice">
              <input type="checkbox" checked={sure} onChange={(event) => setSure(event.target.checked)} />
              <span>I understand</span>
            </label>
            <div className="settings-row-actions">
              <Button type="submit" className="danger-button solid" disabled={busy || !password || !sure}>
                Start over
              </Button>
              <Button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setMode('idle');
                  setPassword('');
                  setSure(false);
                }}
              >
                Cancel
              </Button>
            </div>
          </form>
        ))}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
