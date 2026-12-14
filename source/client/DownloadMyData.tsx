// 0.81 (release): Settings → Account → Download my data. The host builds the file; message text isn't in it.
import { useState } from 'react';
import { Download } from 'lucide-react';
import { post } from './api';
import { saveFile } from './overlays';
import { Button } from './ui/button';

/** Saves text as a file (the desktop app asks where). */
export function saveText(text: string, name: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  saveFile(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function DownloadMyData({ userId, username }: { userId: string; username: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const file = await post<unknown>('/account/export', {}, { 'X-Nexus-Account': userId });
      const day = new Date().toISOString().slice(0, 10);
      saveText(JSON.stringify(file, null, 2), `orbit-data-${username}-${day}.json`, 'application/json');
      setMessage('Your data is saved as a JSON file.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not get your data.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Download my data">
      <h3>Download my data</h3>
      <p className="settings-help">
        A file (JSON) with what this server keeps about you: your profile and settings, friends and blocks,
        the servers you’re in and your roles, your private notes, when your scheduled messages go out, your
        signed-in devices, and how many messages you wrote in each chat and when. Message text isn’t in it:
        encrypted messages can be read only on your own devices. You can download it once every 10 minutes.
      </p>
      <Button type="button" className="secondary-button" disabled={busy} onClick={() => void download()}>
        <Download size={16} /> {busy ? 'Getting your data…' : 'Download my data'}
      </Button>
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
