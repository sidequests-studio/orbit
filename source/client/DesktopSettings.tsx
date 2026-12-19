import { useEffect, useState, useRef } from 'react';
import type { DesktopState, UpdateState } from './desktop';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { useSettingsSection } from './settingsDraft';
import { LoadingSpot } from './OrbitBrand';
import { DEVICE, LINUX } from './device';

// 0.80.2: a Mac keeps Orbit in its menu bar and has no Windows startup. 1.1: Linux starts it from its login entries.
const MAC = DEVICE === 'Mac';

/** What Settings saves: the two switches, plus the games switch when this app has it. */
const preferences = (value: Pick<DesktopState, 'background' | 'startup' | 'games' | 'music'>) => ({
  background: value.background,
  startup: value.startup,
  ...(value.games !== undefined ? { games: value.games } : {}),
  ...(value.music !== undefined ? { music: value.music } : {}),
});

export function DesktopSettings() {
  const [state, setState] = useState<DesktopState | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const desktop = window.nexusDesktop;
  // 0.53 (#49): the switches wait for Settings' "Save changes".
  const [draft, setDraft] = useState<Pick<DesktopState, 'background' | 'startup' | 'games' | 'music'> | null>(null);
  const { drafting } = useSettingsSection('desktop', {
    dirty:
      !!draft &&
      !!state &&
      (draft.background !== state.background ||
        draft.startup !== state.startup ||
        draft.games !== state.games ||
        draft.music !== state.music),
    save: async () => {
      if (!draft || !desktop) return;
      setState(await desktop.setPreferences(preferences(draft)));
      setDraft(null);
    },
    discard: () => setDraft(null),
  });
  useEffect(() => {
    let mounted = true;
    void desktop
      ?.getState()
      .then((result) => {
        if (mounted) setState(result);
      })
      .catch(() => {
        if (mounted) setError('Could not load desktop preferences.');
      });
    return () => {
      mounted = false;
    };
  }, [desktop]);
  if (!desktop) return null;
  const shown = state && draft ? { ...state, ...draft } : state;
  async function change(next: DesktopState) {
    if (drafting)
      return setDraft({ background: next.background, startup: next.startup, games: next.games, music: next.music });
    if (pending.current) return;
    pending.current = true;
    const previous = state;
    setState(next);
    setBusy(true);
    setError('');
    try {
      setState(await desktop!.setPreferences(preferences(next)));
    } catch (cause) {
      setState(previous);
      setError(cause instanceof Error ? cause.message : 'Could not save desktop preferences.');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <section aria-label="Desktop behavior" className="desktop-settings">
      <h3>Desktop behavior</h3>
      <p className="settings-help">
        Keep Orbit in the {MAC ? 'menu bar' : 'system tray'} to receive notifications and send queued messages when
        the connection returns. Calls continue while the window is hidden. To stop Orbit,{' '}
        {MAC ? 'click its icon in the menu bar' : 'right-click its tray icon'} and choose Quit.
      </p>
      {!state && !error && <LoadingSpot label="Loading desktop preferences" compact />}
      {shown && (
        <>
          <label className="check-row">
            <Input
              type="checkbox"
              checked={shown.background}
              disabled={busy}
              onChange={(event) => void change({ ...shown, background: event.target.checked })}
            />
            Keep running when I close the window
          </label>
          <label className="check-row">
            <Input
              type="checkbox"
              checked={shown.startup}
              disabled={busy || !shown.startupSupported}
              onChange={(event) => void change({ ...shown, startup: event.target.checked })}
            />
            {MAC
              ? 'Start Orbit when I log in to this Mac'
              : LINUX
                ? 'Start Orbit when I log in to this computer'
                : 'Start Orbit when I sign in to Windows'}
          </label>
          {/* 0.57 (#1): older apps don't have it. 0.58 (session 2 #7): its own setting, named for what it does. */}
          {shown.games !== undefined && (
            <>
              <h4>Game detection</h4>
              <label className="check-row">
                <Input
                  type="checkbox"
                  checked={shown.games}
                  disabled={busy}
                  onChange={(event) => void change({ ...shown, games: event.target.checked })}
                />
                Detect the games I play
              </label>
              <p className="settings-help">
                On: Orbit checks which game is running and shares only its name, icon and play time. Off: Orbit never
                looks at which programs run, for every game, and nobody sees "Playing".
              </p>
            </>
          )}
          {/* 0.62 (#5) */}
          {shown.music !== undefined && (
            <>
              <h4>Music</h4>
              <label className="check-row">
                <Input
                  type="checkbox"
                  checked={shown.music}
                  disabled={busy}
                  onChange={(event) => void change({ ...shown, music: event.target.checked })}
                />
                Show what I'm listening to
              </label>
              <p className="settings-help">
                On: the song playing in any music app (Spotify, a browser, Apple Music…) shows on your profile as
                "Listening to". Off: Orbit never looks.
              </p>
            </>
          )}
          {!shown.startupSupported && (
            <p className="settings-help">
              {MAC
                ? 'Starting Orbit when you log in works in the Windows and Linux apps for now.'
                : LINUX
                  ? 'Starting Orbit when you log in is available in the installed app.'
                  : 'Windows startup is available in the installed app.'}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}{' '}
          {!state && (
            <Button
              type="button"
              onClick={() =>
                void desktop
                  .getState()
                  .then(setState)
                  .then(() => setError(''))
                  .catch(() => {})
              }
            >
              Retry
            </Button>
          )}
        </p>
      )}
    </section>
  );
}

export function UpdateSettings() {
  const updates = window.nexusDesktop?.updates;
  const [state, setState] = useState<UpdateState | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!updates) return;
    let mounted = true;
    const unsubscribe = updates.onStatus((next) => {
      if (mounted) setState(next);
    });
    void updates
      .getState()
      .then((next) => {
        if (mounted) setState(next);
      })
      .catch((cause) => {
        if (mounted)
          setState({
            status: 'error',
            error: cause instanceof Error ? cause.message : 'Could not read update status',
          });
      });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [updates]);
  if (!updates) return null;
  const run = async (operation: () => Promise<UpdateState>) => {
    setBusy(true);
    try {
      setState(await operation());
    } catch (cause) {
      setState({
        status: 'error',
        error: cause instanceof Error ? cause.message : 'Update operation failed',
      });
    } finally {
      setBusy(false);
    }
  };
  // 0.60 (Day 2 #2): updates come from the online server and download by themselves.
  const description = !state
    ? 'Reading update status…'
    : state.status === 'unsupported'
      ? MAC
        ? 'Automatic updates work in the Windows and Linux apps. On a Mac, install each new Orbit by hand.'
        : LINUX
          ? 'Automatic updates work in the Orbit AppImage. With the .deb, install each new version by hand.'
          : 'Automatic updates work in the installed Windows app.'
      : state.status === 'no-server'
        ? 'Automatic updates come from an online Orbit server. On "this computer" they are off.'
        : state.status === 'unconfigured'
          ? 'This copy of Orbit has no update key, so it never installs updates.'
          : state.status === 'checking'
            ? 'Checking for updates…'
            : state.status === 'current'
              ? 'Orbit is up to date.'
              : state.status === 'downloading'
                ? `Downloading Orbit ${state.version}… ${Math.round((state.progress ?? 0) * 100)} %`
                : state.status === 'downloaded'
                  ? `Orbit ${state.version} is ready to install.`
                  : state.status === 'error'
                    ? state.error || 'Update check failed.'
                    : 'Orbit checks for updates when it starts and every few hours.';
  return (
    <section aria-label="Application updates">
      <h3>Application updates</h3>
      <p className="settings-help">
        New versions download by themselves from your Orbit server. Orbit only installs a version that is signed by
        the people who build it, and checks every byte before it does.
      </p>
      <p role={state?.status === 'error' ? 'alert' : 'status'}>{description}</p>
      {state?.status === 'downloaded' && state.notes && <p className="settings-help update-notes">{state.notes}</p>}
      {state && !['unsupported', 'no-server', 'unconfigured'].includes(state.status) && (
        <Button
          type="button"
          className="secondary-button"
          disabled={busy || state.status === 'checking' || state.status === 'downloading'}
          onClick={() => void run(updates.check)}
        >
          Check for updates
        </Button>
      )}{' '}
      {state?.status === 'downloaded' && (
        <Button type="button" className="primary-button" onClick={() => void updates.install()}>
          Install now
        </Button>
      )}
    </section>
  );
}
