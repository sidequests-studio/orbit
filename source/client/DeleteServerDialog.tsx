// The owner deletes a server: password first, then one last "are you sure".
import { useState, type FormEvent } from 'react';
import type { Server } from '../shared/types';
import { api, ApiError } from './api';
import { confirmAction } from './overlays';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Modal } from './ui/Modal';

export function DeleteServerDialog({
  server,
  onClose,
  onDeleted,
}: {
  server: Server | null;
  onClose: () => void;
  onDeleted: (server: Server) => void;
}) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => {
    setPassword('');
    setError('');
    onClose();
  };
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!server || busy) return;
    if (!password) {
      setError('Enter your password.');
      return;
    }
    const confirmed = await confirmAction({
      title: `Really delete ${server.name}?`,
      body: 'Every channel, message and file in it is deleted for everyone. This cannot be undone.',
      confirmLabel: 'Delete forever',
      danger: true,
    });
    if (!confirmed) return;
    setBusy(true);
    setError('');
    try {
      await api(`/servers/${server.id}`, { method: 'DELETE', body: JSON.stringify({ password }) });
      setPassword('');
      onDeleted(server);
    } catch (problem) {
      setError(
        problem instanceof ApiError && (problem.status === 404 || problem.status === 405)
          ? 'Your online server needs the latest update before servers can be deleted.'
          : problem instanceof Error
            ? problem.message
            : 'Could not delete the server.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={!!server}
      onOpenChange={(open) => !open && close()}
      title={`Delete ${server?.name ?? 'server'}`}
    >
      <form className="modal-form" onSubmit={submit}>
        <p className="modal-copy">
          This deletes the server with all of its channels, messages and files, for everyone. Enter your
          password to continue.
        </p>
        <label className="field">
          <span>YOUR PASSWORD</span>
          <Input
            type="password"
            autoComplete="current-password"
            autoFocus
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError('');
            }}
          />
        </label>
        {error && (
          <p className="poll-error" role="alert">
            {error}
          </p>
        )}
        <Button className="primary-button danger-button" type="submit" disabled={busy}>
          {busy ? 'Deleting…' : 'Delete server'}
        </Button>
      </form>
    </Modal>
  );
}
