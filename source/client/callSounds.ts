// Short call cues (join, leave, mute, deafen), synthesized with Web Audio so remote
// mode needs no sound files. Every failure is swallowed: a missing or blocked audio
// device must never affect call controls.

export type CallSound =
  | 'join'
  | 'leave'
  | 'self-join'
  | 'self-leave'
  | 'mute'
  | 'unmute'
  | 'deafen'
  | 'undeafen'
  | 'share-start'
  | 'share-stop'
  | 'clip';

export type Note = {
  /** Start offset in seconds. */
  at: number;
  /** Frequency at the start, and optionally at the end (a short glide). */
  from: number;
  to?: number;
  /** Length in seconds. */
  length: number;
  /** Relative loudness, 1 = the default peak. */
  level?: number;
  wave?: OscillatorType;
  /** Hold the level until just before the end (a tone), instead of fading all the way (a bell). */
  steady?: boolean;
};

// Rising cues mean "someone/something came on", falling cues mean "went away".
// Each cue stays well under 400 ms.
const CUES: Record<CallSound, Note[]> = {
  // 0.50: someone starts or stops sharing their screen: a bright double sweep up, or down.
  'share-start': [
    { at: 0, from: 587.33, to: 880, length: 0.14, wave: 'triangle' },
    { at: 0.13, from: 880, to: 1174.66, length: 0.16, wave: 'triangle', level: 0.8 },
  ],
  'share-stop': [
    { at: 0, from: 1174.66, to: 880, length: 0.14, wave: 'triangle', level: 0.8 },
    { at: 0.13, from: 880, to: 587.33, length: 0.16, wave: 'triangle' },
  ],
  join: [
    { at: 0, from: 659.25, length: 0.12 },
    { at: 0.09, from: 880, length: 0.16 },
  ],
  leave: [
    { at: 0, from: 880, length: 0.12 },
    { at: 0.09, from: 659.25, length: 0.16 },
  ],
  'self-join': [
    { at: 0, from: 523.25, length: 0.11 },
    { at: 0.08, from: 659.25, length: 0.11 },
    { at: 0.16, from: 783.99, length: 0.2 },
  ],
  'self-leave': [
    { at: 0, from: 783.99, length: 0.11 },
    { at: 0.08, from: 659.25, length: 0.11 },
    { at: 0.16, from: 523.25, length: 0.2 },
  ],
  mute: [{ at: 0, from: 520, to: 360, length: 0.13, wave: 'triangle', level: 0.9 }],
  unmute: [{ at: 0, from: 360, to: 520, length: 0.13, wave: 'triangle', level: 0.9 }],
  deafen: [
    { at: 0, from: 392, length: 0.1, wave: 'triangle' },
    { at: 0.08, from: 261.63, length: 0.16, wave: 'triangle' },
  ],
  undeafen: [
    { at: 0, from: 261.63, length: 0.1, wave: 'triangle' },
    { at: 0.08, from: 392, length: 0.16, wave: 'triangle' },
  ],
  // 0.62.3 (report 3): a clip of the last 30 s was made — a quick "click" and a bright note.
  clip: [
    { at: 0, from: 1567.98, length: 0.04, wave: 'square', level: 0.35 },
    { at: 0.06, from: 1046.5, to: 1567.98, length: 0.18, wave: 'triangle' },
  ],
};

/** Peak gain at 100% output volume. Kept low: these play next to people talking. */
const PEAK = 0.06;
/** Close the shared context after a quiet spell so it does not hold the audio device. */
const IDLE_CLOSE_MS = 15_000;

type SinkContext = AudioContext & { setSinkId?: (sinkId: string) => Promise<void> };
type Player = {
  context: SinkContext;
  sinkId: string;
  /** Resolves once the context is routed to `sinkId` (or fell back to the default device). */
  ready: Promise<void>;
  idle: ReturnType<typeof setTimeout> | undefined;
};
let player: Player | null = null;

function closePlayer() {
  const current = player;
  player = null;
  if (!current) return;
  clearTimeout(current.idle);
  try {
    void current.context.close().catch(() => {});
  } catch {
    // Already closed or the device vanished.
  }
}

function getPlayer(speakerId: string): Player | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;
  if (player && player.context.state === 'closed') player = null;
  if (!player) {
    let context: SinkContext;
    try {
      context = new window.AudioContext() as SinkContext;
    } catch {
      return null;
    }
    player = { context, sinkId: '', ready: Promise.resolve(), idle: undefined };
  }
  const current = player;
  if (current.sinkId !== speakerId) {
    current.sinkId = speakerId;
    // Route to the chosen speakers where the browser allows it; otherwise the default device plays.
    if (typeof current.context.setSinkId === 'function') {
      current.ready = current.ready
        .then(() => current.context.setSinkId!(speakerId))
        .catch(() => current.context.setSinkId!('').catch(() => {}));
    }
  }
  clearTimeout(current.idle);
  current.idle = setTimeout(() => {
    if (player === current) closePlayer();
  }, IDLE_CLOSE_MS);
  return current;
}

function schedule(context: AudioContext, notes: Note[], volume: number, peakLevel = PEAK) {
  const base = context.currentTime + 0.02;
  for (const note of notes) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const startAt = base + note.at;
    const endAt = startAt + note.length;
    const peak = peakLevel * volume * (note.level ?? 1);
    oscillator.type = note.wave ?? 'sine';
    oscillator.frequency.setValueAtTime(note.from, startAt);
    if (note.to) oscillator.frequency.exponentialRampToValueAtTime(note.to, endAt);
    gain.gain.setValueAtTime(0.0001, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + 0.012);
    if (note.steady) gain.gain.setValueAtTime(peak, Math.max(startAt + 0.012, endAt - 0.05));
    gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
    oscillator.start(startAt);
    oscillator.stop(endAt + 0.02);
  }
}

// 0.71.3 (the browser check-up): a browser keeps the sound player paused until the page gets its first click; every
// sound asked for meanwhile then played at once. A sound that couldn't play within this long is dropped instead.
const STALE_SOUND_MS = 2_000;

/**
 * Plays one short cue on the chosen speakers. `volume` is the call output volume (0-100).
 * Fire and forget: never throws, and does nothing where Web Audio is unavailable.
 */
export function playCallSound(sound: CallSound, options: { speakerId: string; volume: number }): void {
  const notes = CUES[sound];
  const volume = Math.max(0, Math.min(100, Number.isFinite(options.volume) ? options.volume : 100)) / 100;
  if (!notes || volume <= 0) return;
  try {
    const current = getPlayer(options.speakerId || '');
    if (!current) return;
    const { context } = current;
    const askedAt = performance.now();
    void current.ready
      .then(() => (context.state === 'suspended' ? context.resume() : undefined))
      .then(() => {
        if (context.state !== 'running' || performance.now() - askedAt > STALE_SOUND_MS) return;
        schedule(context, notes, volume);
      })
      .catch(() => {});
  } catch {
    // Audio is a nicety; the visible state already changed.
  }
}

// 0.71.1: what you hear while the people you're calling are being rung — a phone's "tuu… tuu" (440 + 480 Hz).
const RINGBACK: Note[] = [
  { at: 0, from: 440, length: 1.2, level: 0.5, steady: true },
  { at: 0, from: 480, length: 1.2, level: 0.5, steady: true },
];
const RINGBACK_EVERY_MS = 4_000;
const RINGBACK_PEAK = 0.12;

/** Rings back on the call's speakers until stopped. Returns the stop function. */
export function startRingback(options: { speakerId: string; volume: number }): () => void {
  const ring = () => playNotes(RINGBACK, { ...options, peak: RINGBACK_PEAK });
  ring();
  const timer = setInterval(ring, RINGBACK_EVERY_MS);
  return () => clearInterval(timer);
}

/**
 * Plays any short melody on the chosen speakers (notification sounds, the ringtone).
 * `volume` is 0-100; `peak` is the loudness at 100%.
 */
export function playNotes(notes: Note[], options: { speakerId: string; volume: number; peak: number }): void {
  // Notification sounds may go up to 200%.
  const volume = Math.max(0, Math.min(200, Number.isFinite(options.volume) ? options.volume : 100)) / 100;
  if (!notes.length || volume <= 0) return;
  try {
    const current = getPlayer(options.speakerId || '');
    if (!current) return;
    const { context } = current;
    const askedAt = performance.now();
    void current.ready
      .then(() => (context.state === 'suspended' ? context.resume() : undefined))
      .then(() => {
        if (context.state === 'running' && performance.now() - askedAt <= STALE_SOUND_MS)
          schedule(context, notes, volume, options.peak);
      })
      .catch(() => {});
  } catch {
    // Sound is a nicety.
  }
}

