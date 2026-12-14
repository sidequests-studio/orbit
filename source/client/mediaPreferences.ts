import { useEffect, useRef, useState, type RefObject } from 'react';
import { systemName } from './device';

export const SCREEN_PRESETS = {
  low: {
    label: 'Low bandwidth · 720p / 15 fps',
    width: 1280,
    height: 720,
    frameRate: 15,
    maxBitrate: 1_200_000,
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
  },
  balanced: {
    label: 'Balanced · 720p / 30 fps',
    width: 1280,
    height: 720,
    frameRate: 30,
    maxBitrate: 2_500_000,
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
  },
  // 0.61.1: sharing a game while playing it. On the user's PC (VALORANT running) 1080p / 60 reached ~32 fps — the
  // software encoder needs 17–31 ms a frame there — while 720p / 60 sent 41–51 fps.
  games: {
    label: 'Games · 720p / 60 fps',
    width: 1280,
    height: 720,
    frameRate: 60,
    maxBitrate: 5_000_000,
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
  },
  motion: {
    label: 'Smooth video · 1080p / 60 fps',
    width: 1920,
    height: 1080,
    frameRate: 60,
    maxBitrate: 6_000_000,
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
  },
  sharp: {
    label: 'Text and detail · 1080p / 15 fps',
    width: 1920,
    height: 1080,
    frameRate: 15,
    maxBitrate: 3_500_000,
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
  },
} as const satisfies Record<
  string,
  {
    label: string;
    width: number;
    height: number;
    frameRate: number;
    maxBitrate: number;
    contentHint: 'detail' | 'motion';
    degradationPreference: RTCDegradationPreference;
  }
>;

export type ScreenPreset = keyof typeof SCREEN_PRESETS;
export type MediaPreferences = {
  microphoneId: string;
  cameraId: string;
  speakerId: string;
  outputVolume: number;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  /** 0.58: Orbit's own background noise removal on your microphone (strong = GTCRN, light = RNNoise). */
  noiseRemoval: 'strong' | 'light' | 'off';
  cameraQuality: '720p' | '1080p';
  screenPreset: ScreenPreset;
  systemAudio: boolean;
  /** Only transmit while the push-to-talk key is held. */
  pushToTalk: boolean;
  /** KeyboardEvent.code of the push-to-talk key, e.g. 'Backquote' or 'F13'. '' = unbound. */
  pushToTalkKey: string;
  /** Shortcut as modifiers + KeyboardEvent.code, e.g. 'Ctrl+Shift+KeyM'. '' = unbound. */
  muteShortcut: string;
  deafenShortcut: string;
  /** Desktop app: also register mute/deafen shortcuts system-wide. */
  globalShortcuts: boolean;
  /** Join/leave/mute/deafen sounds. */
  callSounds: boolean;
  /** Per-person playback volume in percent (0-200), keyed by user id. Missing = 100. */
  userVolumes: Record<string, number>;
  /** 0.40: people you muted just for yourself in calls. */
  mutedUsers: string[];
  /** 0.59 bugs (#8): people whose soundboard sounds you don't hear (apart from muting their voice). */
  soundboardMutedUsers: string[];
  /** 0.59 (#13): how loud soundboard sounds play for you (0 = never). */
  soundboardVolume: number;
  /** 0.60 bugs (#8): the soundboard's own mute (keeps the volume for when it's back on). */
  soundboardMuted: boolean;
  /** 0.62 (#20): loud people a bit quieter and quiet people a bit louder, each on their own. */
  levelVoices: boolean;
  /** 0.62 (#10): a see-through corner window showing who's talking in a call (desktop app). */
  talkOverlay: boolean;
  /** 0.62.1 (report 10): how see-through that overlay is, 20–100 %. */
  talkOverlayOpacity: number;
  /** 0.67.3 (report 4): where the overlay sits on the screen, 0–100 % from the left and from the top. */
  talkOverlayX: number;
  talkOverlayY: number;
  /** 0.62 (#3): keep the last 30 s of screen shares you see, for "Clip the last 30 seconds". */
  clips: boolean;
  /** 0.62.1 (report 3): clip with a key ('Ctrl+Shift+KeyC') or a mouse button ('Mouse4'); '' = none. */
  clipShortcut: string;
};
export const DEFAULT_MEDIA_PREFERENCES: MediaPreferences = {
  microphoneId: '',
  cameraId: '',
  speakerId: '',
  outputVolume: 100,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  noiseRemoval: 'strong',
  cameraQuality: '720p',
  screenPreset: 'balanced',
  systemAudio: true,
  pushToTalk: false,
  pushToTalkKey: 'Backquote',
  muteShortcut: 'Ctrl+Shift+KeyM',
  deafenShortcut: 'Ctrl+Shift+KeyD',
  globalShortcuts: true,
  callSounds: true,
  userVolumes: {},
  mutedUsers: [],
  soundboardMutedUsers: [],
  soundboardVolume: 70,
  soundboardMuted: false,
  levelVoices: false,
  talkOverlay: false,
  talkOverlayOpacity: 85,
  talkOverlayX: 100,
  talkOverlayY: 50,
  clips: false,
  clipShortcut: '',
};
const CHANGE_EVENT = 'nexus:media-preferences-changed';
const keyFor = (userId: string) => `nexus-media-preferences:v1:${userId}`;

function normalize(value: unknown): MediaPreferences {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const result = {
    ...DEFAULT_MEDIA_PREFERENCES,
    userVolumes: {} as Record<string, number>,
    mutedUsers: [] as string[],
    soundboardMutedUsers: [] as string[],
  };
  for (const key of ['mutedUsers', 'soundboardMutedUsers'] as const) {
    const list = raw[key];
    if (Array.isArray(list))
      result[key] = list
        .filter((id): id is string => typeof id === 'string' && id.length <= 64)
        .slice(0, 200);
  }
  for (const key of ['microphoneId', 'cameraId', 'speakerId'] as const)
    if (typeof raw[key] === 'string' && raw[key].length <= 512) result[key] = raw[key];
  for (const key of [
    'echoCancellation',
    'noiseSuppression',
    'autoGainControl',
    'systemAudio',
    'pushToTalk',
    'globalShortcuts',
    'callSounds',
    'soundboardMuted',
    'levelVoices',
    'talkOverlay',
    'clips',
  ] as const)
    if (typeof raw[key] === 'boolean') result[key] = raw[key];
  if (raw.noiseRemoval === 'strong' || raw.noiseRemoval === 'light' || raw.noiseRemoval === 'off')
    result.noiseRemoval = raw.noiseRemoval;
  // 0.71: a phone's processor can't keep the neural filter up (calls went choppy); Chrome's own suppression stays on.
  else if (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches)
    result.noiseRemoval = 'off';
  if (typeof raw.pushToTalkKey === 'string' && /^[A-Za-z0-9]{0,32}$/.test(raw.pushToTalkKey))
    result.pushToTalkKey = raw.pushToTalkKey;
  for (const key of ['muteShortcut', 'deafenShortcut', 'clipShortcut'] as const)
    if (typeof raw[key] === 'string' && /^[A-Za-z0-9+]{0,64}$/.test(raw[key])) result[key] = raw[key];
  if (raw.userVolumes && typeof raw.userVolumes === 'object' && !Array.isArray(raw.userVolumes)) {
    for (const [id, volume] of Object.entries(raw.userVolumes as Record<string, unknown>).slice(0, 200)) {
      if (id.length > 64 || typeof volume !== 'number' || !Number.isFinite(volume)) continue;
      result.userVolumes[id] = Math.max(0, Math.min(200, Math.round(volume)));
    }
  }
  if (typeof raw.outputVolume === 'number' && Number.isFinite(raw.outputVolume))
    result.outputVolume = Math.max(0, Math.min(100, Math.round(raw.outputVolume)));
  if (typeof raw.talkOverlayOpacity === 'number' && Number.isFinite(raw.talkOverlayOpacity))
    result.talkOverlayOpacity = Math.max(20, Math.min(100, Math.round(raw.talkOverlayOpacity)));
  for (const key of ['talkOverlayX', 'talkOverlayY'] as const)
    if (typeof raw[key] === 'number' && Number.isFinite(raw[key]))
      result[key] = Math.max(0, Math.min(100, Math.round(raw[key])));
  if (typeof raw.soundboardVolume === 'number' && Number.isFinite(raw.soundboardVolume))
    result.soundboardVolume = Math.max(0, Math.min(100, Math.round(raw.soundboardVolume)));
  if (raw.cameraQuality === '720p' || raw.cameraQuality === '1080p') result.cameraQuality = raw.cameraQuality;
  if (typeof raw.screenPreset === 'string' && Object.hasOwn(SCREEN_PRESETS, raw.screenPreset))
    result.screenPreset = raw.screenPreset as ScreenPreset;
  return result;
}

export function readMediaPreferences(userId: string): MediaPreferences {
  if (!userId)
    return { ...DEFAULT_MEDIA_PREFERENCES, userVolumes: {}, mutedUsers: [], soundboardMutedUsers: [] };
  try {
    return normalize(JSON.parse(localStorage.getItem(keyFor(userId)) ?? '{}'));
  } catch {
    return { ...DEFAULT_MEDIA_PREFERENCES, userVolumes: {}, mutedUsers: [], soundboardMutedUsers: [] };
  }
}

export function saveMediaPreferences(userId: string, value: MediaPreferences) {
  if (!userId) throw new Error('Sign in before saving call settings.');
  const safe = normalize(value);
  try {
    localStorage.setItem(keyFor(userId), JSON.stringify(safe));
  } catch {
    throw new Error('This device could not save call settings.');
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: userId }));
}

export function useMediaPreferences(userId: string) {
  const [preferences, setPreferences] = useState(() => readMediaPreferences(userId));
  useEffect(() => {
    setPreferences(readMediaPreferences(userId));
    const refresh = (event: Event) => {
      if (event instanceof StorageEvent && event.key !== keyFor(userId) && event.key !== null) return;
      if (event instanceof CustomEvent && event.detail !== userId) return;
      setPreferences(readMediaPreferences(userId));
    };
    window.addEventListener(CHANGE_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(CHANGE_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [userId]);
  return preferences;
}

export function microphoneConstraints(preferences: MediaPreferences) {
  return {
    ...(preferences.microphoneId ? { deviceId: { exact: preferences.microphoneId } } : {}),
    echoCancellation: preferences.echoCancellation,
    noiseSuppression: preferences.noiseSuppression,
    autoGainControl: preferences.autoGainControl,
  };
}
export function cameraConstraints(preferences: MediaPreferences): MediaTrackConstraints {
  return {
    ...(preferences.cameraId ? { deviceId: { exact: preferences.cameraId } } : {}),
    width: { ideal: preferences.cameraQuality === '1080p' ? 1920 : 1280 },
    height: { ideal: preferences.cameraQuality === '1080p' ? 1080 : 720 },
    frameRate: { ideal: 30, max: 30 },
  };
}
/**
 * Constraints for shared PC sound. Voice processing would chop music and game audio.
 * restrictOwnAudio asks Chromium to leave out this app's own playback (call voices), where supported.
 */
export function screenAudioConstraints(): MediaTrackConstraints {
  return {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    restrictOwnAudio: true,
  } as MediaTrackConstraints;
}
export function displayConstraints(preferences: MediaPreferences): DisplayMediaStreamOptions {
  const preset = SCREEN_PRESETS[preferences.screenPreset];
  return {
    video: {
      width: { ideal: preset.width, max: preset.width },
      height: { ideal: preset.height, max: preset.height },
      frameRate: { ideal: preset.frameRate, max: preset.frameRate },
    },
    audio: preferences.systemAudio ? screenAudioConstraints() : false,
  };
}

/**
 * Apply a per-peer upload limit after the browser has initialized sender encodings.
 * 0.58.2: `active` false stops the screen video toward that peer (they haven't pressed Watch); nothing is encoded or
 * sent for them, and turning it back on needs no renegotiation.
 */
const senderParameterJobs = new WeakMap<RTCPeerConnection, Promise<void>>();
export async function limitScreenSenders(
  pc: RTCPeerConnection,
  stream: MediaStream,
  preset: ScreenPreset,
  active = true,
) {
  const previous = senderParameterJobs.get(pc) ?? Promise.resolve();
  const job = previous.catch(() => {}).then(() => applyScreenSenderLimits(pc, stream, preset, active));
  senderParameterJobs.set(pc, job);
  try {
    await job;
  } finally {
    if (senderParameterJobs.get(pc) === job) senderParameterJobs.delete(pc);
  }
}
async function applyScreenSenderLimits(
  pc: RTCPeerConnection,
  stream: MediaStream,
  preset: ScreenPreset,
  active: boolean,
) {
  const limits = SCREEN_PRESETS[preset];
  for (const sender of pc.getSenders()) {
    if (
      !sender.track ||
      sender.track.readyState === 'ended' ||
      sender.track.kind !== 'video' ||
      !stream.getTracks().includes(sender.track)
    )
      continue;
    if (typeof sender.getParameters !== 'function' || typeof sender.setParameters !== 'function') continue;
    const parameters = sender.getParameters();
    if (!parameters.encodings?.length) continue;
    parameters.encodings = parameters.encodings.map((encoding) => ({
      ...encoding,
      maxBitrate: limits.maxBitrate,
      maxFramerate: limits.frameRate,
      active,
    }));
    parameters.degradationPreference = limits.degradationPreference;
    await sender.setParameters(parameters);
  }
}

export async function routeAudio(element: HTMLMediaElement, speakerId: string) {
  if (typeof element.setSinkId !== 'function') {
    if (speakerId)
      throw new Error('Speaker selection is unavailable in this browser. Use the system default.');
    return;
  }
  await element.setSinkId(speakerId);
}

/** Serialize output changes so an older device request cannot override a newer choice. */
export function useMediaOutput(
  element: RefObject<HTMLMediaElement | null>,
  speakerId: string,
  volume: number,
) {
  const [error, setError] = useState('');
  const work = useRef<{ element: HTMLMediaElement; desired: string; busy: boolean; active: boolean } | null>(
    null,
  );
  useEffect(() => {
    const target = element.current;
    if (!target) return;
    target.volume = Math.max(0, Math.min(1, volume / 100));
    if (work.current?.element !== target) {
      if (work.current) work.current.active = false;
      work.current = { element: target, desired: speakerId, busy: false, active: true };
    }
    const task = work.current;
    task.active = true;
    task.desired = speakerId;
    if (task.busy) return;
    task.busy = true;
    void (async () => {
      try {
        while (task.active) {
          const requested = task.desired;
          try {
            await routeAudio(target, requested);
            if (task.active && task.desired === requested) setError('');
          } catch {
            if (task.active && task.desired === requested) {
              if (requested) await routeAudio(target, '').catch(() => undefined);
              if (task.active && task.desired === requested)
                setError(
                  requested
                    ? 'Selected speakers unavailable. Using the system default.'
                    : 'Call audio could not use the system speakers.',
                );
            }
          }
          if (task.desired === requested) break;
        }
      } finally {
        task.busy = false;
      }
    })();
  }, [element, speakerId, volume]);
  useEffect(
    () => () => {
      if (work.current) work.current.active = false;
    },
    [],
  );
  return error;
}

export function mediaError(error: unknown): string {
  if (error instanceof Error && ['OverconstrainedError', 'NotFoundError'].includes(error.name))
    return 'The selected microphone or camera is unavailable. Choose another device in Settings → Calls.';
  if (error instanceof Error && ['NotAllowedError', 'SecurityError'].includes(error.name))
    return 'Media access was denied. Allow this app to use the device, then try again.';
  // 0.59 bugs (#7): errors that say what happened, not just "call disconnected".
  if (error instanceof Error && ['NotReadableError', 'TrackStartError'].includes(error.name))
    return `Your microphone or camera is busy in another app (or ${systemName()} blocked it). Close that app and try again.`;
  if (error instanceof Error && error.name === 'ConnectionError') {
    if (isOffline()) return OFFLINE_CALL_ERROR;
    const reason = (error as Error & { reason?: number }).reason;
    // LiveKit's ConnectionErrorReason: 0 not allowed, 1 unreachable, 5 timeout, 6 websocket.
    if (reason === 0) return 'The call server refused you. You may no longer have access to this call.';
    if (reason === 5) return 'The call server took too long to answer. Check your internet and try again.';
    return 'Couldn’t reach the call server. Check your internet (or VPN / firewall) and try again.';
  }
  return error instanceof Error ? error.message : 'Media could not start.';
}

const isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
const OFFLINE_CALL_ERROR =
  'Your internet connection dropped, so you left the call. Join again once you’re back online.';
/** 0.59 bugs (#7): why a LiveKit call ended (its DisconnectReason number), in words. */
export function callEndedError(reason: number | undefined): string {
  if (isOffline()) return OFFLINE_CALL_ERROR;
  switch (reason) {
    case 2: // DUPLICATE_IDENTITY
      return 'You joined this call from another window or device, so you left it here.';
    case 3: // SERVER_SHUTDOWN
      return 'The call server restarted. Join again in a moment.';
    case 4: // PARTICIPANT_REMOVED
      return 'You were removed from the call.';
    case 5: // ROOM_DELETED
    case 10: // ROOM_CLOSED
      return 'The call was ended.';
    case 7: // JOIN_FAILURE
      return 'Couldn’t join the call. Check your internet and try again.';
    case 9: // SIGNAL_CLOSE
      return 'Lost the connection to the call server. Check your internet and join again.';
    case 14: // CONNECTION_TIMEOUT
      return 'The call server stopped answering (the connection timed out). Join again.';
    case 15: // MEDIA_FAILURE
      return 'Your call’s sound and video couldn’t get through (a VPN or firewall may block calls). Join again.';
    case 6: // STATE_MISMATCH
    case 8: // MIGRATION
      return 'The call server lost track of you. Join again.';
    default:
      return 'The call disconnected for an unknown reason. Join again.';
  }
}
/** 0.59 bugs (#7): a direct call whose connection to Orbit's server didn't come back in time. */
export const directCallLostError = () =>
  isOffline()
    ? OFFLINE_CALL_ERROR
    : 'Lost the connection to the Orbit server and couldn’t get it back in time, so you left the call. Join again.';

/** A short, quiet local WAV for the explicit speaker test. */
export function speakerTestTone(): Blob {
  const rate = 24_000,
    samples = rate * 0.6;
  const bytes = new ArrayBuffer(44 + samples * 2),
    view = new DataView(bytes);
  const text = (offset: number, value: string) =>
    [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++) {
    const envelope = Math.min(1, index / (rate * 0.03), (samples - index) / (rate * 0.08));
    view.setInt16(44 + index * 2, Math.sin((index * 2 * Math.PI * 440) / rate) * 3500 * envelope, true);
  }
  return new Blob([bytes], { type: 'audio/wav' });
}
