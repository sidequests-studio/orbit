// 0.60 (Day 2 #2): automatic app updates — the bell notes ("ready to install", "what's new") and, for whoever runs
// the server, Settings → Help → App updates (publish a new installer with its signed update file).
import { useEffect, useRef, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Upload } from 'lucide-react';
import { api, ApiError, remove } from './api';
import { addBellNote } from './bellNotes';
import { Button } from './ui/button';
import { TOUCH_ONLY } from './desktop';

type Published = { payload: { version: string; notes: string; size: number } };
/** The published update, or null when nothing is published. */
const fetchPublished = (path = '/app-update') =>
  api<Published>(path).catch((error) => {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  });

/** 1.1 (Linux app): each desktop app a server publishes — its update file (`manifest`) and its installer (`file`). */
const APPS = {
  windows: { name: 'Windows', label: '', queryKey: ['app-update'], manifest: '/app-update', file: '/api/app-update/installer' },
  deb: {
    name: 'Linux .deb',
    label: '.deb, for Ubuntu, Debian and Mint',
    queryKey: ['app-update', 'deb'],
    manifest: '/app-update/deb',
    file: '/api/app-update/deb/file',
  },
  appimage: {
    name: 'Linux AppImage',
    label: 'AppImage, for other Linux',
    queryKey: ['app-update', 'appimage'],
    manifest: '/app-update/appimage',
    file: '/api/app-update/appimage/file',
  },
};
type DesktopApp = (typeof APPS)[keyof typeof APPS];

const linuxBrowser = () => /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
/** In a browser on a Windows or (1.1) Linux PC (not the PC app itself, not a phone). */
export const desktopAppOffered = () =>
  !window.nexusDesktop && !TOUCH_ONLY && (/Windows/.test(navigator.userAgent) || linuxBrowser());
/** 1.1: the system of this browser's computer, and the apps for it. */
const appsHere = () =>
  linuxBrowser() ? { system: 'Linux', apps: [APPS.deb, APPS.appimage] } : { system: 'Windows', apps: [APPS.windows] };

/** The apps for this browser's computer that this server publishes (`invite`: for someone not signed in yet). */
export function usePublishedApps(enabled: boolean, invite?: string) {
  const { system, apps } = appsHere();
  const published = useQueries({
    queries: apps.map((app) => ({
      queryKey: invite ? [...app.queryKey, 'invite', invite] : app.queryKey,
      queryFn: () => (invite ? fetchPublished(`${app.manifest}?invite=${invite}`).catch(() => null) : fetchPublished(app.manifest)),
      enabled,
    })),
  });
  const ready = published.every((query) => query.isSuccess);
  const found = apps.flatMap((app, index) => {
    const release = published[index].data;
    return release ? [{ ...app, release, href: invite ? `${app.file}?invite=${invite}` : app.file }] : [];
  });
  return { system, ready, found };
}

const megabytes = (release: Published) => (release.payload.size / 1024 ** 2).toFixed(0);

/** 0.71.3 (the browser check-up): in a browser on a Windows (1.1: or Linux) PC, the PC app this server publishes. */
export function GetDesktopApp() {
  const shown = desktopAppOffered();
  const { system, ready, found } = usePublishedApps(shown);
  if (!shown || !ready) return null;
  return (
    <>
      <h3>Get the desktop app</h3>
      {found.length ? (
        <>
          <p className="settings-help">
            Orbit for {system}: push-to-talk and shortcuts that work while a game is in front, and it updates itself.
            {system === 'Linux' && ' An AppImage needs "Allow running as a program" (its Properties) before it opens.'}
          </p>
          {found.map((app) => (
            <a key={app.file} className="secondary-button" href={app.href} download>
              Download Orbit {app.release.payload.version}
              {app.label && ` (${app.label})`} ({megabytes(app.release)} MB)
            </a>
          ))}
        </>
      ) : (
        <p className="settings-help">This server hasn't published the desktop app yet.</p>
      )}
    </>
  );
}

const publishedText = (app: DesktopApp, published: Published | null | undefined) =>
  `${app.name}: ${published ? `Orbit ${published.payload.version} (${Math.round(published.payload.size / 1048576)} MB).` : 'nothing published.'}`;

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
  const apps = [APPS.windows, APPS.deb, APPS.appimage];
  const published = useQueries({
    queries: apps.map((app) => ({ queryKey: app.queryKey, queryFn: () => fetchPublished(app.manifest) })),
  });
  const installer = useRef<HTMLInputElement>(null);
  const manifest = useRef<HTMLInputElement>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const publish = async () => {
    const exe = installer.current?.files?.[0];
    const json = manifest.current?.files?.[0];
    if (!exe || !json) return setMessage('Choose the installer (.exe, .deb or .AppImage) and its update file (.json).');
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
  const withdraw = async (path: string) => {
    setMessage('');
    try {
      await remove(path);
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
        new versions of the desktop app: the installer (Orbit Setup ….exe; for Linux Orbit-….deb or Orbit-….AppImage) and its
        update file (Orbit-…-update.json) that come with each version. Everyone's Orbit downloads it by itself and
        only installs it if its signature is right.
      </p>
      <p className="settings-help" role="status">
        {published.some((query) => query.isPending)
          ? 'Reading what is published…'
          : apps.map((app, index) => publishedText(app, published[index].data)).join(' ')}
      </p>
      <label className="field">
        <span>INSTALLER (.EXE, .DEB OR .APPIMAGE)</span>
        <input ref={installer} type="file" accept=".exe,.deb,.AppImage" />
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
        {apps.map(
          (app, index) =>
            published[index].data && (
              <Button
                key={app.manifest}
                className="secondary-button"
                disabled={progress !== null}
                onClick={() => void withdraw(app.manifest)}
              >
                Stop offering the {app.name} app
              </Button>
            ),
        )}
      </div>
    </section>
  );
}
