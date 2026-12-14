// Right-click menus for the microphone and headphones controls (user panel and call bar):
// pick a device, flip voice processing, change the output volume.
import { useCallback, useEffect, useRef, type MouseEvent } from 'react';
import { openContextMenu, type MenuItem } from './overlays';
import { readMediaPreferences, saveMediaPreferences, type MediaPreferences } from './mediaPreferences';
import type { HybridCall } from './useHybridCall';
import { appAudio, chooseAppAudio, inAndroidApp, postToApp } from './androidApp';
import { chooseIOSAudio, iosAudio, iosBridge, refreshIOSAudio } from './iosApp';

type DeviceChoice = { deviceId: string; label: string };

/** Android Chrome's names for a phone's audio routes. */
const ROUTE_NAMES: Record<string, string> = {
  Speakerphone: 'Speaker',
  'Headset earpiece': 'Phone (earpiece)',
  'Bluetooth headset': 'Bluetooth',
  'Wired headset': 'Headphones',
  'USB audio': 'USB',
  // 0.82.1: an iPhone in a browser lists its microphone; choosing it plays the call through the phone.
  'iPhone Microphone': 'iPhone',
};

/** Real devices of one kind. Chromium's 'default' / 'communications' aliases are shown as "Default". */
function choicesOf(devices: MediaDeviceInfo[], kind: MediaDeviceKind, fallback: string): DeviceChoice[] {
  return devices
    .filter(
      (device) =>
        device.kind === kind &&
        device.deviceId &&
        device.deviceId !== 'default' &&
        device.deviceId !== 'communications',
    )
    .map((device, index) => ({
      deviceId: device.deviceId,
      label: device.label || `${fallback} ${index + 1}`,
    }));
}

export function useVoiceMenus(
  meId: string,
  call: HybridCall,
  openSettings: () => void,
): {
  inputMenu: () => MenuItem[];
  outputMenu: () => MenuItem[];
  cameraMenu: () => MenuItem[];
  routeMenu: () => MenuItem[];
  open: (event: MouseEvent, build: () => MenuItem[]) => void;
} {
  // Menus are built when opened; read the latest devices, call and callback through refs.
  const devicesRef = useRef<MediaDeviceInfo[]>([]);
  const callRef = useRef(call);
  callRef.current = call;
  const settingsRef = useRef(openSettings);
  settingsRef.current = openSettings;
  const refresh = useCallback(async () => {
    try {
      const available = await navigator.mediaDevices?.enumerateDevices?.();
      if (available) devicesRef.current = available;
    } catch {
      // Without a device list the menus still offer the system default.
    }
  }, []);
  // 0.61 (Day 3): the list is kept current only during a call (joining also makes device names readable). Outside
  // one it's read when a menu opens (`open`): listing devices starts Chromium's camera service (~60 MB), which then
  // never stops, so doing it at start cost that memory all day.
  const roomKey = call.room ? `${call.room.type}:${call.room.id}` : '';
  useEffect(() => {
    if (!roomKey) return;
    void refresh();
    refreshIOSAudio();
    const changed = () => void refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', changed);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', changed);
  }, [roomKey, refresh]);
  const open = (event: MouseEvent, build: () => MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation();
    const at = { clientX: event.clientX, clientY: event.clientY, preventDefault() {}, stopPropagation() {} };
    void refresh().then(() => openContextMenu(at, build()));
  };

  const save = (change: Partial<MediaPreferences>, applyToCall: boolean) => {
    const current = callRef.current;
    try {
      saveMediaPreferences(meId, { ...readMediaPreferences(meId), ...change });
    } catch (error) {
      current.setError(error instanceof Error ? error.message : 'Could not save voice settings.');
      return;
    }
    if (applyToCall && current.room && typeof current.switchDevices === 'function')
      void current.switchDevices();
  };
  const settingsItem: MenuItem = { label: 'Voice settings…', onSelect: () => settingsRef.current() };

  // A saved device that is not listed: unplugged, or names are hidden until device access is allowed.
  const savedDevice = (listed: boolean): MenuItem => ({
    type: 'check',
    label: listed ? 'Saved device (not connected)' : 'Saved device',
    checked: true,
    disabled: true,
    onSelect: () => {},
  });

  const inputMenu = (): MenuItem[] => {
    void refresh();
    const preferences = readMediaPreferences(meId);
    const choices = choicesOf(devicesRef.current, 'audioinput', 'Microphone');
    const missing =
      !!preferences.microphoneId && !choices.some((choice) => choice.deviceId === preferences.microphoneId);
    return [
      { type: 'label', label: 'Input device' },
      {
        type: 'check',
        label: 'System default',
        checked: !preferences.microphoneId,
        onSelect: () => save({ microphoneId: '' }, true),
      },
      ...(missing ? [savedDevice(choices.length > 0)] : []),
      ...choices.map((choice): MenuItem => ({
        type: 'check',
        label: choice.label,
        checked: choice.deviceId === preferences.microphoneId,
        onSelect: () => save({ microphoneId: choice.deviceId }, true),
      })),
      { type: 'separator' },
      {
        type: 'check',
        label: 'Noise suppression',
        checked: preferences.noiseSuppression,
        keepOpen: true,
        onSelect: () => save({ noiseSuppression: !readMediaPreferences(meId).noiseSuppression }, true),
      },
      {
        type: 'check',
        label: 'Echo cancellation',
        checked: preferences.echoCancellation,
        keepOpen: true,
        onSelect: () => save({ echoCancellation: !readMediaPreferences(meId).echoCancellation }, true),
      },
      { type: 'separator' },
      settingsItem,
    ];
  };

  const outputMenu = (): MenuItem[] => {
    void refresh();
    const preferences = readMediaPreferences(meId);
    const choices = choicesOf(devicesRef.current, 'audiooutput', 'Speakers');
    const missing =
      !!preferences.speakerId && !choices.some((choice) => choice.deviceId === preferences.speakerId);
    return [
      { type: 'label', label: 'Output device' },
      {
        type: 'check',
        label: 'System default',
        checked: !preferences.speakerId,
        onSelect: () => save({ speakerId: '' }, false),
      },
      ...(missing ? [savedDevice(choices.length > 0)] : []),
      ...choices.map((choice): MenuItem => ({
        type: 'check',
        label: choice.label,
        checked: choice.deviceId === preferences.speakerId,
        onSelect: () => save({ speakerId: choice.deviceId }, false),
      })),
      { type: 'separator' },
      {
        type: 'slider',
        label: 'Output volume',
        value: preferences.outputVolume,
        min: 0,
        max: 100,
        step: 1,
        format: (value) => `${value}%`,
        onChange: (value) => save({ outputVolume: value }, false),
      },
      // 0.62 (#20)
      {
        type: 'check',
        label: 'Even out voices',
        checked: preferences.levelVoices,
        keepOpen: true,
        onSelect: () => save({ levelVoices: !readMediaPreferences(meId).levelVoices }, false),
      },
      { type: 'separator' },
      settingsItem,
    ];
  };

  // 0.53 (#10): pick the camera (and its quality) from the camera button's arrow or right-click.
  const cameraMenu = (): MenuItem[] => {
    void refresh();
    const preferences = readMediaPreferences(meId);
    const choices = choicesOf(devicesRef.current, 'videoinput', 'Camera');
    const missing =
      !!preferences.cameraId && !choices.some((choice) => choice.deviceId === preferences.cameraId);
    return [
      { type: 'label', label: 'Camera' },
      {
        type: 'check',
        label: 'System default',
        checked: !preferences.cameraId,
        onSelect: () => save({ cameraId: '' }, true),
      },
      ...(missing ? [savedDevice(choices.length > 0)] : []),
      ...choices.map((choice): MenuItem => ({
        type: 'check',
        label: choice.label,
        checked: choice.deviceId === preferences.cameraId,
        onSelect: () => save({ cameraId: choice.deviceId }, true),
      })),
      ...(choices.length ? [] : [{ type: 'label', label: 'No camera found' } as MenuItem]),
      { type: 'separator' },
      { type: 'label', label: 'Quality' },
      {
        type: 'check',
        label: '720p',
        checked: preferences.cameraQuality === '720p',
        onSelect: () => save({ cameraQuality: '720p' }, true),
      },
      {
        type: 'check',
        label: '1080p',
        checked: preferences.cameraQuality === '1080p',
        onSelect: () => save({ cameraQuality: '1080p' }, true),
      },
      { type: 'separator' },
      settingsItem,
    ];
  };

  // 0.71: a phone's call screen. Android Chrome lists the speaker, earpiece and headsets as microphones, and the call
  // plays through the one picked.
  const routeMenu = (): MenuItem[] => {
    // 0.74.1: in Orbit's Android app the app moves the call (a WebView can't).
    if (inAndroidApp()) {
      const { routes, current } = appAudio();
      postToApp({ type: 'audio-routes' });
      return [
        { type: 'label', label: 'Play the call through' },
        ...routes.map((route): MenuItem => ({
          type: 'check',
          label: route.name,
          checked: route.id === current,
          onSelect: () => chooseAppAudio(route.id),
        })),
        ...(routes.length ? [] : [{ type: 'label', label: 'Finding speakers…' } as MenuItem]),
      ];
    }
    // 0.82.1: in Orbit's iPhone app, the speaker or the earpiece (the app moves the call).
    if (iosBridge()) {
      // 1.0.1 (feedback: the iPhone choice "doesnt work, the call only works on speaker"): the app's switch can't
      // reach the web view's own sound, but iOS 18.4+ lists the speaker and the earpiece as outputs the page picks.
      void refresh();
      const speakerId = readMediaPreferences(meId).speakerId;
      const outputs = choicesOf(devicesRef.current, 'audiooutput', 'Speaker');
      if (outputs.length)
        return [
          { type: 'label', label: 'Play the call through' },
          ...outputs.map((choice): MenuItem => ({
            type: 'check',
            label: ROUTE_NAMES[choice.label] ?? choice.label,
            checked: choice.deviceId === speakerId || (!speakerId && /speaker/i.test(choice.label)),
            onSelect: () => save({ speakerId: choice.deviceId }, false),
          })),
        ];
      const { routes, current } = iosAudio();
      refreshIOSAudio();
      return [
        { type: 'label', label: 'Play the call through' },
        ...routes.map((route): MenuItem => ({
          type: 'check',
          label: route.name,
          checked: route.id === current,
          onSelect: () => chooseIOSAudio(route.id),
        })),
        ...(routes.length ? [] : [{ type: 'label', label: 'Finding speakers…' } as MenuItem]),
      ];
    }
    const preferences = readMediaPreferences(meId);
    const choices = choicesOf(devicesRef.current, 'audioinput', 'Audio');
    return [
      { type: 'label', label: 'Play the call through' },
      {
        type: 'check',
        label: 'Automatic',
        checked: !preferences.microphoneId,
        onSelect: () => save({ microphoneId: '' }, true),
      },
      ...choices.map((choice): MenuItem => ({
        type: 'check',
        label: ROUTE_NAMES[choice.label] ?? choice.label,
        checked: choice.deviceId === preferences.microphoneId,
        onSelect: () => save({ microphoneId: choice.deviceId }, true),
      })),
    ];
  };

  return { inputMenu, outputMenu, cameraMenu, routeMenu, open };
}
