// In-app screen picker for the desktop app. The user picks a screen or window, the quality
// and whether to share PC sound; "Go live" stores that one-time choice in the main process
// and only then asks for the capture, so no native dialog ever appears.
// In a browser (no desktop bridge) the browser's own picker is used instead.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { create } from 'zustand';
import { AppWindow, Monitor, RefreshCw, Volume2 } from 'lucide-react';
import type { DesktopCaptureSource } from './desktop';
import {
  readMediaPreferences,
  saveMediaPreferences,
  SCREEN_PRESETS,
  type ScreenPreset,
} from './mediaPreferences';
import type { HybridCall } from './useHybridCall';
import { Modal } from './ui/Modal';

const REFRESH_MS = 3000;
const lastSourceKey = (meId: string) => `nexus-screen-source:${meId}`;

// `session` changes on every opening so the picker starts fresh each time.
const usePicker = create<{ open: boolean; session: number; hosts: number }>(() => ({
  open: false,
  session: 0,
  hosts: 0,
}));

/** Stop sharing, or start: the in-app picker on desktop, the browser picker otherwise. */
export function toggleScreenShare(call: HybridCall): void {
  if (!call.room || call.screenUpdating) return;
  if (call.screenSharing) {
    void call.toggleScreen();
    return;
  }
  if (window.nexusDesktop?.screenShare && usePicker.getState().hosts > 0) {
    // The picker is a dialog in the app shell, which a fullscreen call would hide.
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    usePicker.setState((state) => ({ open: true, session: state.session + 1 }));
    return;
  }
  void call.toggleScreen();
}

function cancelPicker() {
  if (!usePicker.getState().open) return;
  usePicker.setState({ open: false });
  // Clear any pending choice so a stray capture request cannot use it.
  void window.nexusDesktop?.screenShare?.choose(null).catch(() => {});
}

/** Electron prefixes errors thrown in the main process; show only the readable part. */
function readableError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : '';
  return message.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '') || fallback;
}

const presetParts = (preset: ScreenPreset) => {
  const [name, detail = ''] = SCREEN_PRESETS[preset].label.split(' · ');
  return { name, detail };
};

function PickerBody({
  meId,
  callRef,
  onLaunched,
}: {
  meId: string;
  callRef: { current: HybridCall };
  onLaunched: () => void;
}) {
  const desktop = window.nexusDesktop?.screenShare;
  const [sources, setSources] = useState<DesktopCaptureSource[] | null>(null);
  const [listError, setListError] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'screen' | 'window'>('screen');
  const [selected, setSelected] = useState<string | null>(null);
  const [preset, setPreset] = useState<ScreenPreset>(() => readMediaPreferences(meId).screenPreset);
  const [audio, setAudio] = useState(() => readMediaPreferences(meId).systemAudio);
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);
  const loading = useRef(false);
  const firstLoad = useRef(true);
  const gridRef = useRef<HTMLDivElement>(null);
  // Windows can send PC sound (loopback); other systems share video only.
  const audioSupported = /Windows/i.test(navigator.userAgent);

  const load = useCallback(async () => {
    if (!desktop || loading.current) return;
    loading.current = true;
    try {
      const list = await desktop.listSources();
      if (!mounted.current) return;
      setSources(list);
      setListError('');
      if (firstLoad.current) {
        firstLoad.current = false;
        let remembered: string | null = null;
        try {
          remembered = sessionStorage.getItem(lastSourceKey(meId));
        } catch {
          // Private storage off: nothing is pre-selected.
        }
        const previous = list.find((source) => source.id === remembered);
        if (previous) {
          setSelected(previous.id);
          setTab(previous.kind);
        } else if (!list.some((source) => source.kind === 'screen')) setTab('window');
      } else {
        // A window that closed can no longer be chosen.
        setSelected((current) => (current && list.some((source) => source.id === current) ? current : null));
      }
    } catch {
      if (mounted.current && firstLoad.current)
        setListError(
          'Orbit could not list your screens and windows. Check that screen recording is allowed for Orbit, then try again.',
        );
    } finally {
      loading.current = false;
    }
  }, [desktop, meId]);

  useEffect(() => {
    mounted.current = true;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
    };
  }, [load]);

  const goLive = async (sourceId = selected) => {
    if (!desktop || !sourceId || busy) return;
    setBusy(true);
    setError('');
    const shareAudio = audioSupported && audio;
    try {
      const current = readMediaPreferences(meId);
      saveMediaPreferences(meId, {
        ...current,
        screenPreset: preset,
        systemAudio: audioSupported ? audio : current.systemAudio,
      });
    } catch (cause) {
      setError(readableError(cause, 'Could not save screen settings.'));
      setBusy(false);
      return;
    }
    try {
      sessionStorage.setItem(lastSourceKey(meId), sourceId);
    } catch {
      // Remembering the source is only a convenience.
    }
    try {
      await desktop.choose({ id: sourceId, audio: shareAudio });
    } catch (cause) {
      if (!mounted.current) return;
      setError(readableError(cause, 'That screen or window is no longer available. Pick it again.'));
      setBusy(false);
      void load();
      return;
    }
    onLaunched();
    await callRef.current.toggleScreen();
  };

  const shown = (sources ?? []).filter((source) => source.kind === tab);
  const screens = (sources ?? []).filter((source) => source.kind === 'screen').length;
  const windows = (sources ?? []).length - screens;
  const focusIndex = Math.max(
    0,
    shown.findIndex((source) => source.id === selected),
  );
  const moveSelection = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    const step =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? 1
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? -1
          : 0;
    if (event.key === 'Enter' && selected) {
      event.preventDefault();
      void goLive();
      return;
    }
    if (!step || !shown.length) return;
    event.preventDefault();
    const next = (index + step + shown.length) % shown.length;
    setSelected(shown[next].id);
    gridRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };

  return (
    <div className="screen-picker-body">
      <div className="screen-picker-tabs" role="tablist" aria-label="What to share">
        {(
          [
            ['screen', 'Screens', screens, Monitor],
            ['window', 'Windows', windows, AppWindow],
          ] as const
        ).map(([kind, label, count, Icon]) => (
          <button
            key={kind}
            type="button"
            role="tab"
            id={`screen-picker-tab-${kind}`}
            aria-selected={tab === kind}
            aria-controls="screen-picker-panel"
            className={tab === kind ? 'active' : undefined}
            onClick={() => setTab(kind)}
          >
            <Icon size={16} aria-hidden="true" />
            {label}
            {sources && <span className="screen-picker-count">{count}</span>}
          </button>
        ))}
        <button
          type="button"
          className="screen-picker-refresh icon-button"
          aria-label="Refresh list"
          title="Refresh list"
          onClick={() => void load()}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
      </div>
      <div
        id="screen-picker-panel"
        role="tabpanel"
        aria-labelledby={`screen-picker-tab-${tab}`}
        className="screen-picker-panel"
      >
        {listError ? (
          <div className="screen-picker-empty" role="alert">
            <p>{listError}</p>
            <button type="button" className="secondary-button" onClick={() => void load()}>
              Try again
            </button>
          </div>
        ) : !sources ? (
          <div className="screen-picker-grid loading" aria-busy="true">
            <p className="visually-hidden">Looking for screens and windows…</p>
            {[0, 1, 2].map((index) => (
              <span key={index} className="screen-source skeleton" aria-hidden="true" />
            ))}
          </div>
        ) : shown.length === 0 ? (
          <div className="screen-picker-empty">
            <p>
              {tab === 'window'
                ? 'No windows to share. Open the app you want to share and it appears here.'
                : 'No screens found.'}
            </p>
          </div>
        ) : (
          <div
            ref={gridRef}
            className="screen-picker-grid"
            role="radiogroup"
            aria-label={tab === 'window' ? 'Windows' : 'Screens'}
          >
            {shown.map((source, index) => (
              <button
                key={source.id}
                type="button"
                role="radio"
                aria-checked={source.id === selected}
                tabIndex={index === focusIndex ? 0 : -1}
                className="screen-source"
                title={source.name}
                onClick={() => setSelected(source.id)}
                onDoubleClick={() => {
                  setSelected(source.id);
                  void goLive(source.id);
                }}
                onKeyDown={(event) => moveSelection(event, index)}
              >
                <span className="screen-source-thumb">
                  {source.thumbnail ? (
                    <img src={source.thumbnail} alt="" draggable={false} />
                  ) : source.kind === 'screen' ? (
                    <Monitor size={30} aria-hidden="true" />
                  ) : (
                    <AppWindow size={30} aria-hidden="true" />
                  )}
                </span>
                <span className="screen-source-name">
                  {source.icon && <img className="screen-source-icon" src={source.icon} alt="" />}
                  <span>{source.name}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
      <fieldset className="screen-picker-quality">
        <legend>Quality</legend>
        <div className="screen-picker-presets">
          {(Object.keys(SCREEN_PRESETS) as ScreenPreset[]).map((key) => {
            const { name, detail } = presetParts(key);
            return (
              <label key={key} className={key === preset ? 'screen-preset active' : 'screen-preset'}>
                <input
                  type="radio"
                  name="screen-picker-preset"
                  value={key}
                  checked={key === preset}
                  onChange={() => setPreset(key)}
                />
                <strong>{name}</strong>
                <small>{detail}</small>
              </label>
            );
          })}
        </div>
      </fieldset>
      {audioSupported && (
        <label className="screen-picker-audio">
          <input
            type="checkbox"
            role="switch"
            checked={audio}
            onChange={(event) => setAudio(event.target.checked)}
          />
          <span className="screen-picker-switch" aria-hidden="true" />
          <Volume2 size={16} aria-hidden="true" />
          <span>
            Share sound from this PC
            <small>Everything you hear on this PC, like videos and games.</small>
          </span>
        </label>
      )}
      {error && (
        <p className="call-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions screen-picker-actions">
        <button type="button" className="secondary-button" onClick={cancelPicker}>
          Cancel
        </button>
        <button
          type="button"
          className="primary-button screen-picker-go"
          disabled={!selected || busy}
          onClick={() => void goLive()}
        >
          {busy ? 'Starting…' : 'Go live'}
        </button>
      </div>
    </div>
  );
}

/** Rendered once by the workspace. Opens when toggleScreenShare is called on the desktop app. */
export function ScreenPickerHost({ call, meId }: { call: HybridCall; meId: string }) {
  const open = usePicker((state) => state.open);
  const session = usePicker((state) => state.session);
  const callRef = useRef(call);
  callRef.current = call;
  useEffect(() => {
    usePicker.setState((state) => ({ hosts: state.hosts + 1 }));
    return () => {
      usePicker.setState((state) => ({ hosts: Math.max(0, state.hosts - 1) }));
      cancelPicker();
    };
  }, []);
  // Leaving the call (or being disconnected) closes the picker.
  const inCall = !!call.room;
  useEffect(() => {
    if (!inCall) cancelPicker();
  }, [inCall]);
  return (
    <Modal
      open={open}
      onOpenChange={(value) => {
        if (!value) cancelPicker();
      }}
      title="Share your screen"
      className="screen-picker"
    >
      <PickerBody
        key={session}
        meId={meId}
        callRef={callRef}
        onLaunched={() => usePicker.setState({ open: false })}
      />
    </Modal>
  );
}
