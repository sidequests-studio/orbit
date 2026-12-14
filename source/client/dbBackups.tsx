// Day 2 #4: Settings → Help → Database backups, for whoever runs the server (server/backups.ts).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DatabaseBackup, Download } from 'lucide-react';
import { api, post } from './api';
import { Button } from './ui/button';

type Backup = { name: string; size: number; createdAt: number; beforeUpdate: boolean };

const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

export function DatabaseBackupsOwner() {
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['db-backups'], queryFn: () => api<{ backups: Backup[] }>('/db-backups') });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const backUpNow = async () => {
    setBusy(true);
    setMessage('');
    try {
      await post('/db-backups', {});
      await queryClient.invalidateQueries({ queryKey: ['db-backups'] });
      setMessage('Backup made.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not make a backup');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Database backups" className="db-backups-owner">
      <h3>Database backups</h3>
      <p className="settings-help">
        Once a day the server copies its database — accounts, messages, servers and settings, not uploaded files — and
        keeps the newest 7. It also makes one before every update that changes the database. Download one now and then
        to keep a copy off the server.
      </p>
      {list.isError && (
        <p className="settings-help" role="alert">
          Could not load the backups.
        </p>
      )}
      {list.data?.backups.length === 0 && (
        <p className="settings-help">No backups yet — the first one is made a minute after the server starts.</p>
      )}
      <ul className="db-backup-list">
        {list.data?.backups.map((backup) => (
          <li key={backup.name}>
            <span>
              <strong>{new Date(backup.createdAt).toLocaleString()}</strong>
              {' · '}
              {sizeText(backup.size)}
              {backup.beforeUpdate ? ' · before an update' : ''}
            </span>
            <a className="secondary-button" href={`/api/db-backups/${encodeURIComponent(backup.name)}`} download>
              <Download size={16} /> Download
            </a>
          </li>
        ))}
      </ul>
      {message && (
        <p className="settings-help" role="status">
          {message}
        </p>
      )}
      <div className="report-actions report-actions-start">
        <Button className="secondary-button" disabled={busy} onClick={() => void backUpNow()}>
          <DatabaseBackup size={16} /> {busy ? 'Backing up…' : 'Back up now'}
        </Button>
      </div>
    </section>
  );
}
