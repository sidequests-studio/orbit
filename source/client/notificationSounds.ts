// Notification sounds and the incoming-call ringtone, chosen in Settings → Notifications.
// Built-in sounds are synthesized (no files); you can also pick your own audio file, which is
// kept on this device only. Everything is per account and fails silently without audio.
import { useSyncExternalStore } from 'react';
import { playNotes, type Note } from './callSounds';

export type NotificationSoundId = 'chime' | 'pop' | 'bell' | 'soft' | 'custom' | 'none';
export type RingtoneId = 'classic' | 'soft' | 'none';
export type NotificationSoundPreferences = {
  sound: NotificationSoundId;
  /** data: URL of your own sound (kept in this device's storage). */
  customSound: string | null;
  customName: string;
  /** 0–100 */
  volume: number;
  ringtone: RingtoneId;
  /** 0.57 (#19): a different message sound for direct messages from these friends (user id -> sound). */
  friendSounds?: Record<string, FriendSound>;
};
export type FriendSound = { sound: NotificationSoundId; customSound: string | null; customName: string };

export const MAX_CUSTOM_SOUND_BYTES = 1024 * 1024;
export const NOTIFICATION_SOUNDS: { id: NotificationSoundId; label: string }[] = [
  { id: 'chime', label: 'Chime' },
  { id: 'pop', label: 'Pop' },
  { id: 'bell', label: 'Bell' },
  { id: 'soft', label: 'Soft' },
  { id: 'custom', label: 'Your own sound' },
  { id: 'none', label: 'No sound' },
];
export const RINGTONES: { id: RingtoneId; label: string }[] = [
  { id: 'classic', label: 'Classic ring' },
  { id: 'soft', label: 'Soft ring' },
  { id: 'none', label: 'No ringing' },
];

const TONES: Record<Exclude<NotificationSoundId, 'custom' | 'none'>, Note[]> = {
  chime: [
    { at: 0, from: 880, length: 0.14 },
    { at: 0.1, from: 1318.5, length: 0.26 },
  ],
  pop: [{ at: 0, from: 520, to: 980, length: 0.09, wave: 'triangle', level: 1.2 }],
  bell: [
    { at: 0, from: 1046.5, length: 0.5, level: 0.9 },
    { at: 0, from: 2093, length: 0.3, level: 0.25 },
  ],
  soft: [
    { at: 0, from: 659.25, length: 0.18, wave: 'triangle' },
    { at: 0.12, from: 783.99, length: 0.24, wave: 'triangle' },
  ],
};
const RING_PATTERNS: Record<Exclude<RingtoneId, 'none'>, { notes: Note[]; every: number }> = {
  classic: {
    every: 2600,
    notes: [
      { at: 0, from: 784, length: 0.18 },
      { at: 0.2, from: 988, length: 0.18 },
      { at: 0.4, from: 784, length: 0.18 },
      { at: 0.6, from: 988, length: 0.28 },
    ],
  },
  soft: {
    every: 3200,
    notes: [
      { at: 0, from: 523.25, length: 0.3, wave: 'triangle' },
      { at: 0.32, from: 659.25, length: 0.4, wave: 'triangle' },
    ],
  },
};
// 0.40: about 3.5× louder than before (people missed them); the volume slider now goes to 200%.
const PEAK = 0.32;
export const MAX_NOTIFICATION_VOLUME = 200;

const DEFAULTS: NotificationSoundPreferences = {
  sound: 'chime',
  customSound: null,
  customName: '',
  volume: 70,
  ringtone: 'classic',
};
const key = (userId: string) => `nexus-notification-sounds:${userId}`;
const listeners = new Set<() => void>();
const cache = new Map<string, NotificationSoundPreferences>();

function readFriendSounds(raw: unknown): Record<string, FriendSound> {
  const out: Record<string, FriendSound> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, value] of Object.entries(raw as Record<string, Partial<FriendSound>>).slice(0, 100)) {
    if (!value || !NOTIFICATION_SOUNDS.some((entry) => entry.id === value.sound)) continue;
    const file =
      typeof value.customSound === 'string' && value.customSound.startsWith('data:audio/')
        ? value.customSound
        : null;
    if (value.sound === 'custom' && !file) continue;
    out[id] = {
      sound: value.sound!,
      customSound: file,
      customName: typeof value.customName === 'string' ? value.customName.slice(0, 80) : '',
    };
  }
  return out;
}

export function readNotificationSounds(userId: string): NotificationSoundPreferences {
  const cached = cache.get(userId);
  if (cached) return cached;
  let value = DEFAULTS;
  try {
    const raw = JSON.parse(
      localStorage.getItem(key(userId)) ?? 'null',
    ) as Partial<NotificationSoundPreferences> | null;
    if (raw && typeof raw === 'object')
      value = {
        sound: NOTIFICATION_SOUNDS.some((entry) => entry.id === raw.sound) ? raw.sound! : DEFAULTS.sound,
        customSound:
          typeof raw.customSound === 'string' && raw.customSound.startsWith('data:audio/')
            ? raw.customSound
            : null,
        customName: typeof raw.customName === 'string' ? raw.customName.slice(0, 80) : '',
        volume:
          typeof raw.volume === 'number' && Number.isFinite(raw.volume)
            ? Math.max(0, Math.min(MAX_NOTIFICATION_VOLUME, raw.volume))
            : DEFAULTS.volume,
        ringtone: RINGTONES.some((entry) => entry.id === raw.ringtone) ? raw.ringtone! : DEFAULTS.ringtone,
        friendSounds: readFriendSounds(raw.friendSounds),
      };
  } catch {
    // Storage unavailable: defaults.
  }
  cache.set(userId, value);
  return value;
}

export function saveNotificationSounds(userId: string, value: NotificationSoundPreferences) {
  cache.set(userId, value);
  try {
    localStorage.setItem(key(userId), JSON.stringify(value));
  } catch {
    throw new Error('This device could not save your sound settings (a custom sound may be too big).');
  } finally {
    for (const listener of listeners) listener();
  }
}

export function useNotificationSounds(userId: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => readNotificationSounds(userId),
  );
}

function playFile(src: string, volume: number, speakerId: string) {
  try {
    const audio = new Audio(src) as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (volume > 100 && typeof AudioContext === 'function') {
      // Above 100% a gain stage boosts your own sound file.
      const context = new AudioContext() as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      const gain = context.createGain();
      gain.gain.value = Math.min(MAX_NOTIFICATION_VOLUME, volume) / 100;
      context.createMediaElementSource(audio).connect(gain).connect(context.destination);
      audio.addEventListener('ended', () => void context.close().catch(() => {}), { once: true });
      const go = () => void audio.play().catch(() => void context.close().catch(() => {}));
      if (speakerId && typeof context.setSinkId === 'function')
        void context.setSinkId(speakerId).then(go, go);
      else go();
      return;
    }
    audio.volume = Math.max(0, Math.min(1, volume / 100));
    const start = () => void audio.play().catch(() => {});
    if (speakerId && typeof audio.setSinkId === 'function')
      void audio.setSinkId(speakerId).then(start, start);
    else start();
  } catch {
    // Unsupported or blocked audio: the visual notification still shows.
  }
}

/** One notification sound with your current choice. */
export function playNotificationSound(
  userId: string,
  speakerId: string,
  override?: NotificationSoundId,
  /** 0.53: Settings tests unsaved choices. */
  draft?: NotificationSoundPreferences,
  /** 0.57 (#19): a direct message from this person plays their own sound, if you gave them one. */
  fromUserId?: string,
) {
  const prefs = draft ?? readNotificationSounds(userId);
  const friend = fromUserId && !override ? prefs.friendSounds?.[fromUserId] : undefined;
  const sound = override ?? friend?.sound ?? prefs.sound;
  const customSound = friend ? friend.customSound : prefs.customSound;
  if (sound === 'none' || prefs.volume <= 0) return;
  if (sound === 'custom') {
    if (customSound) playFile(customSound, prefs.volume, speakerId);
    else playNotes(TONES.chime, { speakerId, volume: prefs.volume, peak: PEAK });
    return;
  }
  playNotes(TONES[sound], { speakerId, volume: prefs.volume, peak: PEAK });
}

/** Rings until stopped or `durationMs` passes. Returns the stop function. */
export function startRingtone(
  userId: string,
  speakerId: string,
  durationMs: number,
  override?: RingtoneId,
  draft?: NotificationSoundPreferences,
): () => void {
  const prefs = draft ?? readNotificationSounds(userId);
  const ringtone = override ?? prefs.ringtone;
  if (ringtone === 'none' || prefs.volume <= 0 || !(durationMs > 0)) return () => {};
  const pattern = RING_PATTERNS[ringtone];
  const ring = () => playNotes(pattern.notes, { speakerId, volume: prefs.volume, peak: PEAK });
  ring();
  const timer = setInterval(ring, pattern.every);
  const deadline = setTimeout(() => clearInterval(timer), Math.min(durationMs, 60_000));
  return () => {
    clearInterval(timer);
    clearTimeout(deadline);
  };
}
