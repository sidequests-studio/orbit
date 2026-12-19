import { Button } from './ui/button';
import { useSettingsSection } from './settingsDraft';
import { cleanMicrophone, NOISE_REMOVAL_PAUSES } from './noiseRemoval';
import { useEffect, useId, useRef, useState } from 'react';
import {
  cameraConstraints,
  DEFAULT_MEDIA_PREFERENCES,
  mediaError,
  microphoneConstraints,
  readMediaPreferences,
  routeAudio,
  saveMediaPreferences,
  SCREEN_PRESETS,
  speakerTestTone,
  useMediaPreferences,
  type MediaPreferences,
  type ScreenPreset,
} from './mediaPreferences';
import {
  beginShortcutCapture,
  globalAccelerator,
  heldModifiersLabel,
  keyLabel,
  mouseButtonOf,
  mouseShortcutFromEvent,
  keepPageOnRelease,
  pushToTalkKeyFromEvent,
  reservedShortcutReason,
  shortcutFromEvent,
  shortcutLabel,
  useGlobalShortcutStatus,
} from './keybinds';
import { Select } from './pickers';
import { TOUCH_ONLY } from './desktop';
import { OVERLAY_PLACES, TalkOverlayList } from './Popout';
import type { User } from '../shared/types';
import { DEVICE, LINUX, onThisDevice } from './device';

/** 0.80.2: the keys that make a shortcut work in other apps, by their names on this device. */
const MODIFIER_KEYS =
  DEVICE === 'Mac' ? 'Ctrl, Option or Cmd' : LINUX ? 'Ctrl, Alt or Super' : 'Ctrl, Alt or the Windows key';

// Push-to-talk and the shortcuts. Inside Settings they're drafts like everything else (saved as you go, 0.66.1).
type InstantPreference =
  'pushToTalk' | 'pushToTalkKey' | 'muteShortcut' | 'deafenShortcut' | 'globalShortcuts' | 'clipShortcut';
// Set from the call screen and menus, never by this form.
type ExternalPreference = 'userVolumes';
type FormPreferences = Omit<MediaPreferences, ExternalPreference>;
// Changing any of these during a call re-opens the microphone or camera.
const CAPTURE_KEYS = [
  'microphoneId',
  'cameraId',
  'echoCancellation',
  'noiseSuppression',
  'autoGainControl',
  'noiseRemoval',
  'cameraQuality',
] as const satisfies readonly (keyof FormPreferences)[];
const formDefaults = (): Partial<FormPreferences> => {
  const {
    pushToTalk: _pushToTalk,
    pushToTalkKey: _pushToTalkKey,
    muteShortcut: _muteShortcut,
    deafenShortcut: _deafenShortcut,
    globalShortcuts: _globalShortcuts,
    userVolumes: _userVolumes,
    ...form
  } = DEFAULT_MEDIA_PREFERENCES;
  return form;
};

// Made-up people for the overlay preview.
const PREVIEW_PEOPLE = ['Alex', 'Sam', 'Robin'].map(
  (displayName) => ({ id: `preview-${displayName}`, username: displayName.toLowerCase(), displayName, avatarUrl: null }) as unknown as User,
);

export function MediaSettings({
  userId,
  notify,
  onDevicesChanged,
}: {
  userId: string;
  notify: (message: string) => void;
  /** Called after saved microphone/camera settings changed, so a call in progress can switch devices. */
  onDevicesChanged?: () => void;
}) {
  // The form shows the saved settings plus your unsaved edits; settings changed elsewhere (call menus)
  // stay visible until you edit that field here.
  const stored = useMediaPreferences(userId);
  const [edits, setEdits] = useState<Partial<FormPreferences>>({});
  const preferences: MediaPreferences = { ...stored, ...edits };
  const unsaved = (Object.keys(edits) as (keyof FormPreferences)[]).some((key) => edits[key] !== stored[key]);
  // 0.53 (#49): inside Settings, these edits are saved (or discarded) by the dialog's save bar.
  const { drafting } = useSettingsSection('media', {
    dirty: unsaved,
    save: () => applySettings(true),
    discard: () => setEdits({}),
  });
  const [shortcutNote, setShortcutNote] = useState<{ text: string; error: boolean } | null>(null);
  const globalStatus = useGlobalShortcutStatus();
  const desktopShortcuts = !!window.nexusDesktop?.voiceShortcuts;
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [message, setMessage] = useState('');
  const [microphoneTesting, setMicrophoneTesting] = useState(false);
  const [microphoneBusy, setMicrophoneBusy] = useState(false);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [speakerPlaying, setSpeakerPlaying] = useState(false);
  const [level, setLevel] = useState(0);
  const mounted = useRef(true);
  const requests = useRef({ microphone: 0, camera: 0, speaker: 0 });
  const pending = useRef({ microphone: false, camera: false });
  const microphone = useRef<MediaStream | null>(null);
  const camera = useRef<MediaStream | null>(null);
  const audioContext = useRef<AudioContext | null>(null);
  const frame = useRef<number | null>(null);
  const speaker = useRef<{ element: HTMLAudioElement; url: string } | null>(null);
  const cameraElement = useRef<HTMLVideoElement>(null);
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;
  // Plays the microphone back during the test so you can hear yourself, like Discord's mic check.
  const [hearSelf, setHearSelf] = useState(true);
  const hearSelfRef = useRef(hearSelf);
  hearSelfRef.current = hearSelf;
  const playback = useRef<HTMLAudioElement | null>(null);
  const stopPlayback = () => {
    if (!playback.current) return;
    playback.current.pause();
    playback.current.srcObject = null;
    playback.current = null;
  };
  const startPlayback = async (stream: MediaStream) => {
    stopPlayback();
    const element = new Audio();
    element.srcObject = stream;
    element.volume = Math.min(1, Math.max(0, preferencesRef.current.outputVolume / 100));
    playback.current = element;
    try {
      await routeAudio(element, preferencesRef.current.speakerId);
      await element.play();
    } catch (error) {
      if (playback.current === element) stopPlayback();
      if (mounted.current) setMessage(mediaError(error));
    }
  };

  const stopMicrophone = () => {
    requests.current.microphone++;
    pending.current.microphone = false;
    if (playback.current) {
      playback.current.pause();
      playback.current.srcObject = null;
      playback.current = null;
    }
    microphone.current?.getTracks().forEach((track) => track.stop());
    microphone.current = null;
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    void audioContext.current?.close().catch(() => undefined);
    audioContext.current = null;
    if (mounted.current) {
      setMicrophoneTesting(false);
      setMicrophoneBusy(false);
      setLevel(0);
    }
  };
  const stopCamera = () => {
    requests.current.camera++;
    pending.current.camera = false;
    camera.current?.getTracks().forEach((track) => track.stop());
    camera.current = null;
    if (mounted.current) {
      setCameraStream(null);
      setCameraBusy(false);
    }
  };
  const stopSpeaker = () => {
    requests.current.speaker++;
    if (speaker.current) {
      speaker.current.element.pause();
      speaker.current.element.removeAttribute('src');
      URL.revokeObjectURL(speaker.current.url);
      speaker.current = null;
    }
    if (mounted.current) setSpeakerPlaying(false);
  };
  const refreshDevices = async () => {
    try {
      const available = await navigator.mediaDevices.enumerateDevices();
      if (mounted.current) setDevices(available);
    } catch (error) {
      if (mounted.current) setMessage(mediaError(error));
    }
  };
  useEffect(() => {
    mounted.current = true;
    void refreshDevices();
    const deviceChanged = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener('devicechange', deviceChanged);
    return () => {
      mounted.current = false;
      stopMicrophone();
      stopCamera();
      stopSpeaker();
      navigator.mediaDevices?.removeEventListener('devicechange', deviceChanged);
    };
  }, []);
  useEffect(() => {
    if (cameraElement.current) cameraElement.current.srcObject = cameraStream;
  }, [cameraStream]);

  const update = <K extends keyof FormPreferences>(key: K, value: FormPreferences[K]) =>
    setEdits((current) => ({ ...current, [key]: value }));
  const saveInstant = (change: Partial<Pick<MediaPreferences, InstantPreference | 'clips'>>, note: string) => {
    // Inside Settings they wait for "Save changes" with everything else; on their own they save at once.
    if (drafting) {
      setEdits((current) => ({ ...current, ...change }));
      setShortcutNote({ text: note, error: false });
      return;
    }
    try {
      saveMediaPreferences(userId, { ...readMediaPreferences(userId), ...change });
      setShortcutNote({ text: note, error: false });
    } catch (error) {
      setShortcutNote({ text: mediaError(error), error: true });
    }
  };
  const shortcutStatus = (shortcut: string, registered: boolean | null | undefined) => {
    if (!desktopShortcuts || !preferences.globalShortcuts || !shortcut) return '';
    if (!globalAccelerator(shortcut))
      return `Works while Orbit is the active window. Add ${MODIFIER_KEYS} to use it in other apps.`;
    if (registered === false)
      return 'Another app already uses this shortcut, so it only works while Orbit is the active window.';
    return '';
  };
  function applySettings(quiet = false) {
    try {
      const before = readMediaPreferences(userId);
      const next = { ...before, ...edits };
      saveMediaPreferences(userId, next);
      setEdits({});
      setShortcutNote(null);
      if (!quiet) {
        setMessage(onThisDevice('Call settings saved on this PC.'));
        notify('Call settings saved.');
      }
      if (CAPTURE_KEYS.some((key) => before[key] !== next[key])) onDevicesChanged?.();
    } catch (error) {
      setMessage(mediaError(error));
      if (quiet) throw error;
    }
  }

  async function testMicrophone() {
    if (microphone.current || pending.current.microphone) {
      stopMicrophone();
      return;
    }
    pending.current.microphone = true;
    setMessage('');
    setMicrophoneBusy(true);
    const request = ++requests.current.microphone;
    try {
      // 0.40: echo cancellation treats your own voice coming out of the speakers as echo and keeps
      // cutting it out ("beep beep"), so it is off while you listen to yourself.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: microphoneConstraints(
          hearSelfRef.current
            ? { ...preferencesRef.current, echoCancellation: false }
            : preferencesRef.current,
        ),
        video: false,
      });
      if (!mounted.current || request !== requests.current.microphone) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      // 0.58: the test goes through the noise removal you picked, so you hear what the others will.
      const cleaned = await cleanMicrophone(stream.getAudioTracks()[0], preferencesRef.current.noiseRemoval);
      if (!mounted.current || request !== requests.current.microphone) {
        cleaned.stop();
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const tested = cleaned === stream.getAudioTracks()[0] ? stream : new MediaStream([cleaned]);
      microphone.current = tested;
      const context = new AudioContext();
      audioContext.current = context;
      const analyser = context.createAnalyser();
      analyser.fftSize = 256;
      context.createMediaStreamSource(tested).connect(analyser);
      await context.resume();
      if (!mounted.current || request !== requests.current.microphone) return;
      setMicrophoneTesting(true);
      setMicrophoneBusy(false);
      pending.current.microphone = false;
      if (hearSelfRef.current) void startPlayback(tested);
      void refreshDevices();
      const bytes = new Uint8Array(analyser.fftSize);
      let lastUpdate = 0;
      const sample = (time: number) => {
        if (!mounted.current || request !== requests.current.microphone) return;
        if (time - lastUpdate >= 100) {
          analyser.getByteTimeDomainData(bytes);
          const rms = Math.sqrt(
            bytes.reduce((sum, value) => sum + ((value - 128) / 128) ** 2, 0) / bytes.length,
          );
          setLevel(Math.min(100, Math.round(rms * 300)));
          lastUpdate = time;
        }
        frame.current = requestAnimationFrame(sample);
      };
      frame.current = requestAnimationFrame(sample);
      for (const track of tested.getTracks()) track.addEventListener('ended', stopMicrophone, { once: true });
    } catch (error) {
      if (mounted.current && request === requests.current.microphone) {
        setMessage(mediaError(error));
        stopMicrophone();
      }
    }
  }
  async function testCamera() {
    if (camera.current || pending.current.camera) {
      stopCamera();
      return;
    }
    pending.current.camera = true;
    setMessage('');
    setCameraBusy(true);
    const request = ++requests.current.camera;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: cameraConstraints(preferencesRef.current),
      });
      if (!mounted.current || request !== requests.current.camera) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      camera.current = stream;
      setCameraStream(stream);
      setCameraBusy(false);
      pending.current.camera = false;
      void refreshDevices();
      for (const track of stream.getTracks()) track.addEventListener('ended', stopCamera, { once: true });
    } catch (error) {
      if (mounted.current && request === requests.current.camera) {
        setMessage(mediaError(error));
        stopCamera();
      }
    }
  }
  async function testSpeakers() {
    if (speaker.current) {
      stopSpeaker();
      return;
    }
    setMessage('');
    setSpeakerPlaying(true);
    const request = ++requests.current.speaker;
    const url = URL.createObjectURL(speakerTestTone());
    const element = new Audio(url);
    speaker.current = { element, url };
    element.volume = preferences.outputVolume / 100;
    element.onended = () => {
      if (request === requests.current.speaker) stopSpeaker();
    };
    try {
      await routeAudio(element, preferences.speakerId);
      if (!mounted.current || request !== requests.current.speaker) return;
      await element.play();
    } catch (error) {
      if (mounted.current && request === requests.current.speaker) {
        setMessage(mediaError(error));
        stopSpeaker();
      }
    }
  }
  const deviceSelect = (
    key: 'microphoneId' | 'cameraId' | 'speakerId',
    kind: MediaDeviceKind,
    label: string,
  ) => {
    const choices = devices.filter(
      (device) => device.kind === kind && device.deviceId && device.deviceId !== 'default',
    );
    return (
      <label className="field">
        <span>{label}</span>
        <Select
          aria-label={label}
          value={preferences[key]}
          onChange={(event) => update(key, event.target.value)}
        >
          <option value="">System default</option>
          {preferences[key] && !choices.some((device) => device.deviceId === preferences[key]) && (
            <option value={preferences[key]}>Previously selected device (unavailable)</option>
          )}
          {choices.map((device, index) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label || `${label} ${index + 1}`}
            </option>
          ))}
        </Select>
      </label>
    );
  };
  return (
    <section className="media-settings" aria-label="Call media settings">
      <h3>Microphone, camera, and speakers</h3>
      <p className="settings-help">
        {drafting
          ? onThisDevice('Saved for this account on this PC as you change it.')
          : onThisDevice('Saved for this account on this PC when you select Apply call settings.')}{' '}
        Device names appear after you allow access. Changes also apply to a call in progress.
      </p>
      <div className="media-device-grid">
        {deviceSelect('microphoneId', 'audioinput', 'Microphone')}
        {deviceSelect('cameraId', 'videoinput', 'Camera')}
        {deviceSelect('speakerId', 'audiooutput', 'Speakers')}
        <label className="field">
          <span>Camera quality</span>
          <Select
            aria-label="Camera quality"
            value={preferences.cameraQuality}
            onChange={(event) =>
              update('cameraQuality', event.target.value as MediaPreferences['cameraQuality'])
            }
          >
            <option value="720p">720p · 30 fps</option>
            <option value="1080p">1080p · 30 fps</option>
          </Select>
        </label>
      </div>
      <label className="field">
        <span>Output volume · {preferences.outputVolume}%</span>
        <input
          aria-label="Call output volume"
          type="range"
          min={0}
          max={100}
          value={preferences.outputVolume}
          onChange={(event) => update('outputVolume', Number(event.target.value))}
        />
      </label>
      {(['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const).map((key) => (
        <label className="check-row" key={key}>
          <input
            type="checkbox"
            checked={preferences[key]}
            onChange={(event) => update(key, event.target.checked)}
          />
          {key === 'echoCancellation'
            ? 'Echo cancellation'
            : key === 'noiseSuppression'
              ? "The browser's noise suppression"
              : 'Automatic microphone gain'}
        </label>
      ))}
      {/* 0.62 (#20): evens out how loud people are, on what you hear. */}
      <label className="check-row">
        <input
          type="checkbox"
          checked={preferences.levelVoices}
          onChange={(event) => update('levelVoices', event.target.checked)}
        />
        Even out voices (loud people quieter, quiet people louder)
      </label>
      {/* 0.62.1 (report 10): the in-game overlay, with how see-through it is and what it looks like. */}
      {window.nexusDesktop && (
        <fieldset className="overlay-settings">
          <legend>In-game overlay</legend>
          <label className="check-row">
            <input
              type="checkbox"
              checked={preferences.talkOverlay}
              onChange={(event) => update('talkOverlay', event.target.checked)}
            />
            Show who’s in the call over games; whoever talks lights up, and what people write in the call’s
            chat shows under the names for a few seconds. Only while a game runs and Orbit isn’t the window in front
            (borderless or windowed games, not exclusive fullscreen)
          </label>
          <label className="field">
            <span>Overlay opacity: {preferences.talkOverlayOpacity} %</span>
            <input
              type="range"
              min={20}
              max={100}
              step={5}
              aria-label="Overlay opacity"
              value={preferences.talkOverlayOpacity}
              disabled={!preferences.talkOverlay}
              onChange={(event) => update('talkOverlayOpacity', Number(event.target.value))}
            />
          </label>
          <OverlayPlace
            x={preferences.talkOverlayX}
            y={preferences.talkOverlayY}
            disabled={!preferences.talkOverlay}
            onChange={(x, y) => {
              update('talkOverlayX', x);
              update('talkOverlayY', y);
            }}
          />
          <div className="overlay-preview" aria-label="Overlay preview" data-off={!preferences.talkOverlay || undefined}>
            <TalkOverlayList
              opacity={preferences.talkOverlayOpacity}
              people={[
                { key: 'a', user: PREVIEW_PEOPLE[0], speaking: true },
                { key: 'b', user: PREVIEW_PEOPLE[1], speaking: false },
                { key: 'c', user: PREVIEW_PEOPLE[2], speaking: false, muted: true },
              ]}
            />
          </div>
        </fieldset>
      )}
      {/* 0.58 (session 2 #13): Orbit's own noise removal, much stronger than the browser's. */}
      <label className="field">
        <span>Background noise removal</span>
        <Select
          aria-label="Background noise removal"
          value={NOISE_REMOVAL_PAUSES ? 'off' : preferences.noiseRemoval}
          disabled={NOISE_REMOVAL_PAUSES}
          onChange={(event) => update('noiseRemoval', event.target.value as MediaPreferences['noiseRemoval'])}
        >
          <option value="strong">Strong: takes out traffic, fans, keyboards and voices in the background</option>
          <option value="light">Light: uses less of your {DEVICE}</option>
          <option value="off">Off: only the browser's own filter</option>
        </Select>
      </label>
      <p className="settings-help">
        {NOISE_REMOVAL_PAUSES
          ? "On an iPhone or iPad, Orbit's noise removal would stop your voice whenever you leave the app, so iOS's own filter cleans your microphone instead."
          : 'Cleans your microphone before it\'s sent, so the others don\'t hear what\'s around you. Try it with the microphone test and "hear yourself".'}
      </p>
      <label className="check-row">
        <input
          type="checkbox"
          checked={preferences.callSounds}
          onChange={(event) => update('callSounds', event.target.checked)}
        />
        Call sounds when people join or leave and when you mute or deafen
      </label>
      <div className="media-test-actions">
        <Button type="button" className="secondary-button" onClick={() => void testMicrophone()}>
          {microphoneBusy
            ? 'Cancel microphone test'
            : microphoneTesting
              ? 'Stop microphone test'
              : 'Test microphone'}
        </Button>
        <Button type="button" className="secondary-button" onClick={() => void testCamera()}>
          {cameraBusy ? 'Cancel camera test' : cameraStream ? 'Stop camera test' : 'Test camera'}
        </Button>
        <Button type="button" className="secondary-button" onClick={() => void testSpeakers()}>
          {speakerPlaying ? 'Stop speaker test' : 'Test speakers'}
        </Button>
        <Button type="button" className="secondary-button" onClick={() => void refreshDevices()}>
          Refresh devices
        </Button>
      </div>
      {microphoneTesting && (
        <div className="microphone-meter">
          <label htmlFor="microphone-test-level">Microphone level</label>
          <meter id="microphone-test-level" min={0} max={100} value={level} />
          <label className="check-row">
            <input
              type="checkbox"
              checked={hearSelf}
              onChange={(event) => {
                setHearSelf(event.target.checked);
                hearSelfRef.current = event.target.checked;
                // The microphone is opened again so echo cancellation matches (off while listening).
                if (microphone.current) {
                  stopMicrophone();
                  void testMicrophone();
                }
              }}
            />
            Hear yourself while testing
          </label>
          <p className="settings-help">
            Speak to check the meter. Use headphones when listening to yourself to avoid echo. Test audio
            stays on this {DEVICE}.
          </p>
        </div>
      )}
      {cameraStream && (
        <video
          className="camera-test-preview"
          ref={cameraElement}
          aria-label="Local camera preview"
          autoPlay
          muted
          playsInline
        />
      )}
      {/* 0.71.3: a phone has no key to hold, and no keyboard for shortcuts. */}
      {!TOUCH_ONLY && (
        <>
          <h3>Push-to-talk and shortcuts</h3>
          <p className="settings-help">They also work during a call.</p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={preferences.pushToTalk}
              onChange={(event) =>
                saveInstant(
                  { pushToTalk: event.target.checked },
                  event.target.checked
                    ? `Push-to-talk is on. Hold ${keyLabel(preferences.pushToTalkKey) || 'your key'} to talk.`
                    : 'Push-to-talk is off. Your microphone uses voice activity.',
                )
              }
            />
            Use push-to-talk
          </label>
          <p className="settings-help">
            Your microphone only sends sound while you hold the key.{' '}
            {window.nexusDesktop?.pushToTalk
              ? 'In the desktop app it also works while another window (like a game) is in front.'
              : 'In the browser it works while Orbit is the active tab.'}
          </p>
          <ShortcutField
            label="Push-to-talk key"
            mode="key"
            value={preferences.pushToTalkKey}
            onChange={(code) =>
              saveInstant({ pushToTalkKey: code }, `Push-to-talk key set to ${keyLabel(code)}.`)
            }
          />
          <div className="media-device-grid">
            <ShortcutField
              label="Mute shortcut"
              mode="shortcut"
              value={preferences.muteShortcut}
              conflict={preferences.deafenShortcut}
              conflictName="deafen"
              status={shortcutStatus(preferences.muteShortcut, globalStatus.toggleMute)}
              onChange={(shortcut) =>
                saveInstant(
                  { muteShortcut: shortcut },
                  shortcut ? `Mute shortcut set to ${shortcutLabel(shortcut)}.` : 'Mute shortcut cleared.',
                )
              }
            />
            <ShortcutField
              label="Deafen shortcut"
              mode="shortcut"
              value={preferences.deafenShortcut}
              conflict={preferences.muteShortcut}
              conflictName="mute"
              status={shortcutStatus(preferences.deafenShortcut, globalStatus.toggleDeafen)}
              onChange={(shortcut) =>
                saveInstant(
                  { deafenShortcut: shortcut },
                  shortcut ? `Deafen shortcut set to ${shortcutLabel(shortcut)}.` : 'Deafen shortcut cleared.',
                )
              }
            />
            {/* 0.62.1 (report 3): clip the share on screen with a key or a mouse button, also from a game. */}
            <ShortcutField
              label="Clip the last 30 seconds"
              mode="shortcut"
              mouse
              value={preferences.clipShortcut}
              conflict={preferences.muteShortcut}
              conflictName="mute"
              status={
                mouseButtonOf(preferences.clipShortcut)
                  ? window.nexusDesktop?.pushToTalk?.setMouse && preferences.globalShortcuts
                    ? 'Also works while a game is in front.'
                    : ''
                  : shortcutStatus(preferences.clipShortcut, globalStatus.clip)
              }
              onChange={(shortcut) =>
                saveInstant(
                  { clipShortcut: shortcut, ...(shortcut ? { clips: true } : {}) },
                  shortcut
                    ? `Clip shortcut set to ${shortcutLabel(shortcut)}. Clips go to Videos\\Orbit Clips.`
                    : 'Clip shortcut cleared.',
                )
              }
            />
          </div>
          {desktopShortcuts && (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={preferences.globalShortcuts}
                  onChange={(event) =>
                    saveInstant(
                      { globalShortcuts: event.target.checked },
                      event.target.checked
                        ? 'Mute and deafen shortcuts now work while Orbit is in the background.'
                        : 'Mute and deafen shortcuts now only work while Orbit is the active window.',
                    )
                  }
                />
                Shortcuts work while Orbit is in the background
              </label>
              <p className="settings-help">
                Mute, deafen and clip shortcuts need {MODIFIER_KEYS} to work in other apps (a mouse
                button for clips works as it is). Push-to-talk works there too.
              </p>
            </>
          )}
        </>
      )}
      {shortcutNote && (
        <p
          className={shortcutNote.error ? 'settings-help shortcut-note error' : 'settings-help shortcut-note'}
          role="status"
        >
          {shortcutNote.text}
        </p>
      )}
      {/* 0.74.1: phones can't share a screen. */}
      {!TOUCH_ONLY && (
        <>
      <h3>Screen sharing</h3>
      <label className="field">
        <span>Screen-sharing quality</span>
        <Select
          aria-label="Screen-sharing quality"
          value={preferences.screenPreset}
          onChange={(event) => update('screenPreset', event.target.value as ScreenPreset)}
        >
          {Object.entries(SCREEN_PRESETS).map(([key, preset]) => (
            <option value={key} key={key}>
              {preset.label}
            </option>
          ))}
        </Select>
      </label>
      <label className="check-row">
        <input
          type="checkbox"
          checked={preferences.systemAudio}
          onChange={(event) => update('systemAudio', event.target.checked)}
        />
        Request system audio when sharing
      </label>
      {/* 0.62 (#3) */}
      <label className="check-row">
        <input
          type="checkbox"
          checked={preferences.clips}
          onChange={(event) => update('clips', event.target.checked)}
        />
        Clips: keep the last 30 seconds of screen shares (right-click a share → Clip the last 30 seconds)
      </label>
      <p className="settings-help">
        Quality is a requested ceiling; your display, capture device, browser, and connection can provide
        less. Higher quality needs more upload bandwidth. System audio depends on the selected source and
        platform.
      </p>
        </>
      )}
      {message && (
        <p className="settings-help" role="alert">
          {message}
        </p>
      )}
      <div className="media-test-actions">
        <Button
          type="button"
          className="secondary-button"
          onClick={() => {
            stopMicrophone();
            stopCamera();
            stopSpeaker();
            setEdits(formDefaults());
          }}
        >
          Reset call settings
        </Button>
        {!drafting && (
          <Button type="button" className="primary-button" onClick={() => applySettings()}>
            Apply call settings
          </Button>
        )}
        {!drafting && unsaved && (
          <span className="settings-help unsaved-note" role="status">
            Unsaved changes
          </span>
        )}
      </div>
    </section>
  );
}

/** Click, then press a key (push-to-talk) or a key combination (mute/deafen). Esc cancels. */
function ShortcutField({
  label,
  mode,
  value,
  onChange,
  conflict = '',
  conflictName = '',
  status = '',
  mouse = false,
}: {
  label: string;
  mode: 'key' | 'shortcut';
  /** 0.62.1 (report 3): a mouse button (middle, back, forward) also counts. */
  mouse?: boolean;
  value: string;
  onChange: (value: string) => void;
  conflict?: string;
  conflictName?: string;
  status?: string;
}) {
  const id = useId();
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState('');
  const [error, setError] = useState('');
  const stopRef = useRef<(() => void) | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const checks = useRef({ conflict, conflictName });
  checks.current = { conflict, conflictName };
  const stop = () => {
    stopRef.current?.();
    stopRef.current = null;
    setRecording(false);
    setHeld('');
  };
  useEffect(() => () => stopRef.current?.(), []);
  useEffect(() => {
    if (!recording) return;
    const finish = (next: string) => {
      stop();
      const reserved = mode === 'shortcut' ? reservedShortcutReason(next) : '';
      if (reserved) {
        setError(`${reserved} Choose another shortcut.`);
        return;
      }
      if (mode === 'shortcut' && next === checks.current.conflict) {
        setError(`${shortcutLabel(next)} is already your ${checks.current.conflictName} shortcut.`);
        return;
      }
      setError('');
      onChangeRef.current(next);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Keep the key away from the app (and from closing this dialog) while recording.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (event.code === 'Escape' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        stop();
        return;
      }
      if (mode === 'key') {
        const code = pushToTalkKeyFromEvent(event);
        if (code) finish(code);
        return;
      }
      const shortcut = shortcutFromEvent(event);
      if (shortcut) finish(shortcut);
      else setHeld(heldModifiersLabel(event));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (mode === 'shortcut') setHeld(heldModifiersLabel(event));
    };
    const cancel = () => stop();
    const onMouseDown = (event: MouseEvent) => {
      const button = mouseShortcutFromEvent(event);
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      keepPageOnRelease(event);
      finish(button);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('blur', cancel);
    if (mouse) window.addEventListener('mousedown', onMouseDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
      window.removeEventListener('blur', cancel);
      window.removeEventListener('mousedown', onMouseDown, true);
    };
  }, [recording, mode, mouse]);
  const current = mode === 'key' ? keyLabel(value) : shortcutLabel(value);
  return (
    <div className="field shortcut-field">
      <span id={`${id}-label`}>{label}</span>
      <div className="shortcut-input">
        <button
          type="button"
          className="shortcut-recorder"
          data-recording={recording ? '' : undefined}
          aria-labelledby={`${id}-label ${id}-value`}
          aria-describedby={error || status ? `${id}-note` : undefined}
          onClick={() => {
            if (recording) {
              stop();
              return;
            }
            setError('');
            stopRef.current = beginShortcutCapture();
            setRecording(true);
          }}
          onBlur={() => {
            if (recording) stop();
          }}
        >
          <span id={`${id}-value`}>
            {recording ? (
              held ? (
                `${held} + …`
              ) : mode === 'key' ? (
                'Press a key…'
              ) : mouse ? (
                'Press a shortcut or a mouse button…'
              ) : (
                'Press a shortcut…'
              )
            ) : current ? (
              <kbd>{current}</kbd>
            ) : (
              'Not set'
            )}
          </span>
        </button>
        {mode === 'shortcut' && (
          <Button
            type="button"
            className="secondary-button shortcut-clear"
            aria-label={`Clear ${label.toLowerCase()}`}
            disabled={!value || recording}
            onClick={() => {
              setError('');
              onChange('');
            }}
          >
            Clear
          </Button>
        )}
      </div>
      {recording ? (
        <small className="shortcut-hint">Esc cancels.</small>
      ) : (
        (error || status) && (
          <small
            id={`${id}-note`}
            className={error ? 'shortcut-hint error' : 'shortcut-hint'}
            role={error ? 'alert' : undefined}
          >
            {error || status}
          </small>
        )
      )}
    </div>
  );
}

/** The box's share of the small screen picture (CSS `.overlay-place-box`: 18 % × 36 %). */
const PLACE_BOX = { w: 0.18, h: 0.36 };
/**
 * 0.67.3 (report 4): where the in-game overlay sits — a place from the list, or the box dragged anywhere on a small
 * picture of the screen (arrow keys move it too). `x` / `y` are 0–100 % from the left and the top.
 */
function OverlayPlace({
  x,
  y,
  disabled,
  onChange,
}: {
  x: number;
  y: number;
  disabled: boolean;
  onChange: (x: number, y: number) => void;
}) {
  // Where on the box it was grabbed (px), while it's dragged.
  const [grab, setGrab] = useState<{ dx: number; dy: number } | null>(null);
  const box = useRef<HTMLButtonElement>(null);
  const percent = (value: number) => Math.max(0, Math.min(100, Math.round(value)));
  const custom = !OVERLAY_PLACES.some((place) => place.x === x && place.y === y);
  return (
    <div className="overlay-place" data-off={disabled || undefined}>
      <span>Where it sits on your screen — pick a place, or drag the box anywhere</span>
      <div className="overlay-place-screen">
        <button
          ref={box}
          type="button"
          className="overlay-place-box"
          aria-label={`Overlay position: ${x} % from the left, ${y} % from the top. Drag it, or use the arrow keys`}
          disabled={disabled}
          data-dragging={grab ? '' : undefined}
          style={{ left: `${x * (1 - PLACE_BOX.w)}%`, top: `${y * (1 - PLACE_BOX.h)}%` }}
          onPointerDown={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            event.currentTarget.setPointerCapture(event.pointerId);
            setGrab({ dx: event.clientX - box.left, dy: event.clientY - box.top });
          }}
          onPointerMove={(event) => {
            const screen = event.currentTarget.parentElement?.getBoundingClientRect();
            if (!grab || !screen) return;
            onChange(
              percent(((event.clientX - grab.dx - screen.left) / (screen.width * (1 - PLACE_BOX.w))) * 100),
              percent(((event.clientY - grab.dy - screen.top) / (screen.height * (1 - PLACE_BOX.h))) * 100),
            );
          }}
          onPointerUp={() => setGrab(null)}
          onPointerCancel={() => setGrab(null)}
          onKeyDown={(event) => {
            const steps: Record<string, [number, number] | undefined> = {
              ArrowLeft: [-5, 0],
              ArrowRight: [5, 0],
              ArrowUp: [0, -5],
              ArrowDown: [0, 5],
            };
            const step = steps[event.key];
            if (!step) return;
            event.preventDefault();
            onChange(percent(x + step[0]), percent(y + step[1]));
          }}
        />
      </div>
      <div className="overlay-place-presets" role="group" aria-label="Overlay place">
        {OVERLAY_PLACES.map((place) => (
          <button
            key={place.label}
            type="button"
            disabled={disabled}
            aria-pressed={place.x === x && place.y === y}
            onClick={() => onChange(place.x, place.y)}
          >
            {place.label}
          </button>
        ))}
        <button
          type="button"
          disabled={disabled}
          aria-pressed={custom}
          title="Drag the box on the picture anywhere you like"
          onClick={() => box.current?.focus()}
        >
          Custom
        </button>
      </div>
    </div>
  );
}
