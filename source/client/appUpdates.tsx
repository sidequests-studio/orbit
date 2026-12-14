// 0.60 (Day 2 #2): automatic app updates — the bell notes ("ready to install", "what's new") and, for whoever runs
// the server, Settings → Help → App updates (publish a new installer with its signed update file).
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { api, ApiError, remove } from './api';
import { addBellNote } from './bellNotes';
import { Button } from './ui/button';
import { TOUCH_ONLY } from './desktop';

type Published = { payload: { version: string; notes: string; size: number } };
/** The published update, or null when nothing is published. */
const fetchPublished = () =>
  api<Published>('/app-update').catch((error) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });

/** In a browser on a Windows PC (not the PC app itself, not a phone). */
export const desktopAppOffered = () =>
  !window.nexusDesktop && !TOUCH_ONLY && /Windows/.test(navigator.userAgent);

/** 0.71.3 (the browser check-up): in a browser on a Windows PC, the PC app this server publishes. */
export function GetDesktopApp() {
  const shown = desktopAppOffered();
  const current = useQuery({ queryKey: ['app-update'], queryFn: fetchPublished, enabled: shown });
  if (!shown || !current.isSuccess) return null;
  return (
    <>
      <h3>Get the desktop app</h3>
      {current.data ? (
        <>
          <p className="settings-help">
            Orbit for Windows: push-to-talk and shortcuts that work while a game is in front, and it updates itself.
          </p>
          <a className="secondary-button" href="/api/app-update/installer" download>
            Download Orbit {current.data.payload.version} ({(current.data.payload.size / 1024 ** 2).toFixed(0)} MB)
          </a>
        </>
      ) : (
        <p className="settings-help">This server hasn't published the desktop app yet.</p>
      )}
    </>
  );
}

/** Shows the desktop app's update as notes under the bell. */
export function useUpdateNotes() {
  useEffect(() => {
    const updates = window.nexusDesktop?.updates;
    if (!updates) return;
    const show = (state: Awaited<ReturnType<typeof updates.getState>>) => {
      if (state.whatsNew)
        addBellNote({
          id: `updated-${state.whatsNew.version}`,
          kind: 'update',
          title: `Orbit is updated to ${state.whatsNew.version}`,
          text: state.whatsNew.notes || 'Enjoy the new version.',
        });
      if (state.status === 'downloaded' && state.version)
        addBellNote({
          id: `update-${state.version}`,
          kind: 'update',
          title: `Orbit ${state.version} is ready`,
          text: 'Click to install now · Orbit restarts',
          open: () => void updates.install(),
        });
    };
    void updates.getState().then(show).catch(() => {});
    return updates.onStatus(show);
  }, []);
}

/** Owner only: what's published, and a new version (installer .exe + its update .json). */
/** `publisher`: shown to someone the owner made a publisher (Settings → Help), not to the owner. */
export function AppUpdatesOwner({ publisher = false }: { publisher?: boolean }) {
  const queryClient = useQueryClient();
  const current = useQuery({ queryKey: ['app-update'], queryFn: fetchPublished });
  const installer = useRef<HTMLInputElement>(null);
  const manifest = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const publish = async () => {
    const exe = installer.current?.files?.[0];
    const json = manifest.current?.files?.[0];
    if (!exe || !json) return setMessage('Choose the installer (.exe) and its update file (.json).');
    setMessage('');
    setProgress(0);
    const form = new FormData();
    // The update file goes first: the server checks it before it takes the installer.
    form.append('manifest', await json.text());
    form.append('installer', exe, exe.name);
    try {
      const result = await new Promise<{ version: string }>((resolve, reject) => {
        const request = new XMLHttpRequest();
        request.open('POST', '/api/app-update');
        request.withCredentials = true;
        request.responseType = 'json';
        const uploadId = crypto.randomUUID();
        const stopRelay = window.nexusDesktop?.onUploadProgress?.((value) => {
          if (value.id === uploadId) setProgress(Math.min(0.99, value.loaded / exe.size));
        });
        if (stopRelay) request.setRequestHeader('X-Orbit-Upload', uploadId);
        else request.upload.onprogress = (event) => event.lengthComputable && setProgress(event.loaded / event.total);
        request.onloadend = () => {
          stopRelay?.();
          const body = request.response as { version?: string; error?: string } | null;
          if (request.status === 200 && body?.version) resolve({ version: body.version });
          else reject(new Error(body?.error ?? 'Could not publish the update'));
        };
        request.send(form);
      });
      setMessage(`Orbit ${result.version} is published. Everyone's app gets it within a few hours (or when it starts).`);
      if (installer.current) installer.current.value = '';
      if (manifest.current) manifest.current.value = '';
      await queryClient.invalidateQueries({ queryKey: ['app-update'] });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not publish the update');
    } finally {
      setProgress(null);
    }
  };
  const withdraw = async () => {
    setMessage('');
    try {
      await remove('/app-update');
      await queryClient.invalidateQueries({ queryKey: ['app-update'] });
      setMessage('The update is no longer offered. Apps that already have it keep it.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not remove the update');
    }
  };
  return (
    <section aria-label="App updates" className="app-updates-owner">
      <h3>{publisher ? 'Publish an update' : 'App updates'}</h3>
      <p className="settings-help">
        {publisher ? 'The person who runs this server made you a publisher' : 'You run this server'}, so you publish
        new versions of the desktop app: the installer (Orbit Setup ….exe) and its
        update file (Orbit-…-update.json) that come with each version. Everyone's Orbit downloads it by itself and
        only installs it if its signature is right.
      </p>
      <p className="settings-help" role="status">
        {current.isPending
          ? 'Reading what is published…'
          : current.data
            ? `Published now: Orbit ${current.data.payload.version} (${Math.round(current.data.payload.size / 1048576)} MB).`
            : 'No update is published.'}
      </p>
      <label className="field">
        <span>INSTALLER (.EXE)</span>
        <input ref={installer} type="file" accept=".exe" />
      </label>
      <label className="field">
        <span>UPDATE FILE (.JSON)</span>
        <input ref={manifest} type="file" accept=".json,application/json" />
      </label>
      {progress !== null && (
        <p className="settings-help" role="status">
          Uploading… {Math.round(progress * 100)} %
        </p>
      )}
      {message && (
        <p className="settings-help" role="alert">
          {message}
        </p>
      )}
      <div className="report-actions report-actions-start">
        <Button className="primary-button" disabled={progress !== null} onClick={() => void publish()}>
          <Upload size={16} /> Publish update
        </Button>
        {current.data && (
          <Button className="secondary-button" disabled={progress !== null} onClick={() => void withdraw()}>
            Stop offering it
          </Button>
        )}
      </div>
    </section>
  );
}
