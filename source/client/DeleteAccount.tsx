// 0.81 (Day 1, gap day): Settings → Account → Delete my account. The host checks every rule again.
import { useState } from 'react';
import type { Bootstrap } from '../shared/types';
import { post } from './api';
import { confirmAction } from './overlays';
import { useUI } from './store';
import { Button } from './ui/button';
import { TextField } from './ui/TextField';
import './profileExtras.css';

const openServer = (serverId: string) => {
  useUI.getState().setSettingsOpen(false);
  useUI.getState().setActiveServer(serverId);
};

/** `onDeleted`: the normal log-out, which ends on the sign-in screen. */
export function DeleteAccount({ data, onDeleted }: { data: Bootstrap; onDeleted: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const owned = data.servers.filter((server) => server.ownerId === data.me.id);
  async function deleteAccount() {
    if (
      !(await confirmAction({
        title: 'Delete your account for good?',
        body: 'This can’t be undone. You’ll be signed out everywhere.',
        confirmLabel: 'Delete my account',
        danger: true,
      }))
    )
      return;
    setBusy(true);
    setError('');
    try {
      await post('/account/delete', { password }, { 'X-Nexus-Account': data.me.id });
      // 0.81 (release): the desktop app also drops it from "Accounts on this PC", then opens another saved account
      // or the sign-in screen itself; elsewhere (or if that didn't happen) the normal log-out.
      if (await window.nexusDesktop?.accounts?.forgetDeleted?.().catch(() => false)) return;
      onDeleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Your account wasn’t deleted.');
      setBusy(false);
    }
  }
  return (
    <section aria-label="Delete my account">
      <h3>Delete my account</h3>
      {data.owner ? (
        <p className="settings-help">
          You run this server, so your account can’t be deleted here. Someone else has to run it first.
        </p>
      ) : (
        <>
          <p className="settings-help">
            Deleting your account can’t be undone. Your name, picture, banner, about me, pronouns, friends,
            nicknames, notes and birthday are erased, you leave every server and group chat, and every device
            is signed out. Messages you sent stay, shown as from “Deleted user”.
          </p>
          {owned.length > 0 && (
            <>
              <p className="settings-help" role="status">
                First delete the servers you own — Orbit can’t hand a server to someone else yet. Open each
                one, then right-click its icon in the server list → Delete server.
              </p>
              <ul className="delete-account-servers">
                {owned.map((server) => (
                  <li key={server.id}>
                    <Button type="button" className="secondary-button" onClick={() => openServer(server.id)}>
                      Open {server.name}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
          <TextField
            label="YOUR PASSWORD"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={setPassword}
          />
          <Button
            type="button"
            className="danger-button"
            disabled={busy || !password || owned.length > 0}
            onClick={() => void deleteAccount()}
          >
            Delete my account
          </Button>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
