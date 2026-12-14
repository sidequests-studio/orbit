// Fast "who is talking" detection, shared by both call engines. Levels are read locally:
// remote voices from the audio level carried in every incoming RTP packet, your own voice from
// the microphone. The ring lights up on the first loud packet and fades after a short hold.
import { noiseContext } from './noiseRemoval';

/** How often levels are read. */
export const SPEAKING_POLL_MS = 50;
/** How long someone stays "speaking" after their last loud moment (covers gaps between words). */
export const SPEAKING_HOLD_MS = 300;
/** RTP audio level (0–1, ~-42 dBov): quiet speech counts, suppressed background noise doesn't. */
export const REMOTE_SPEAKING_LEVEL = 0.008;
/** Microphone RMS (0–1) for your own voice. */
export const LOCAL_SPEAKING_LEVEL = 0.01;
// getSynchronizationSources keeps the last packet's level; ignore sources that went quiet.
const SOURCE_MAX_AGE_MS = 1_000;

const fresh = (timestamp: unknown) =>
  typeof timestamp !== 'number' ||
  // Browsers disagree on the clock behind this timestamp; accept either.
  Math.min(Math.abs(performance.now() - timestamp), Math.abs(Date.now() - timestamp)) <= SOURCE_MAX_AGE_MS;

/** The loudest recent packet level among these receivers (optionally only for these tracks). */
export function receiverLevel(receivers: Iterable<RTCRtpReceiver>, trackIds?: ReadonlySet<string>) {
  let level = 0;
  for (const receiver of receivers) {
    if (receiver.track?.kind !== 'audio') continue;
    if (trackIds && !trackIds.has(receiver.track.id)) continue;
    if (typeof receiver.getSynchronizationSources !== 'function') continue;
    for (const source of receiver.getSynchronizationSources())
      if (fresh(source.timestamp)) level = Math.max(level, source.audioLevel ?? 0);
  }
  return level;
}

/** Measures a microphone track without playing it anywhere. */
export function createMicMeter(track: MediaStreamTrack) {
  if (typeof AudioContext !== 'function' || typeof MediaStream !== 'function') return null;
  try {
    // 0.71: the call's one shared audio engine — a phone ran four at once, and its calls went choppy.
    const context = noiseContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    const source = context.createMediaStreamSource(new MediaStream([track]));
    source.connect(analyser);
    if (context.state === 'suspended') void context.resume().catch(() => undefined);
    const samples = new Float32Array(analyser.fftSize);
    return {
      level() {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        return Math.sqrt(sum / samples.length);
      },
      close() {
        source.disconnect();
      },
    };
  } catch {
    return null;
  }
}

/**
 * 0.53: measures received voices on this PC, sharing one AudioContext. LiveKit doesn't pass on the
 * per-packet level, and its own "is speaking" comes from the server a moment late, so the ring lagged.
 * Remote audio reaches Web Audio because CallRuntime also plays it through an <audio> element.
 */
export function createTrackMeters() {
  if (typeof AudioContext !== 'function' || typeof MediaStream !== 'function') return null;
  type Meter = {
    track: MediaStreamTrack;
    source: MediaStreamAudioSourceNode;
    analyser: AnalyserNode;
    samples: Float32Array<ArrayBuffer>;
  };
  let context: AudioContext | null = null;
  const meters = new Map<string, Meter>();
  const drop = (meter: Meter) => {
    try {
      meter.source.disconnect();
    } catch {
      // Already disconnected.
    }
  };
  return {
    /** RMS level (0–1) of this track right now; 0 when it can't be measured. */
    level(track: MediaStreamTrack) {
      try {
        context ??= noiseContext();
        if (context.state === 'suspended') void context.resume().catch(() => undefined);
        let meter = meters.get(track.id);
        if (!meter || meter.track !== track) {
          if (meter) drop(meter);
          const analyser = context.createAnalyser();
          analyser.fftSize = 512;
          const source = context.createMediaStreamSource(new MediaStream([track]));
          source.connect(analyser);
          meter = { track, source, analyser, samples: new Float32Array(analyser.fftSize) };
          meters.set(track.id, meter);
        }
        meter.analyser.getFloatTimeDomainData(meter.samples);
        let sum = 0;
        for (const sample of meter.samples) sum += sample * sample;
        return Math.sqrt(sum / meter.samples.length);
      } catch {
        return 0;
      }
    },
    /** Forget the tracks that are gone. */
    keep(trackIds: ReadonlySet<string>) {
      for (const [id, meter] of meters)
        if (!trackIds.has(id)) {
          drop(meter);
          meters.delete(id);
        }
    },
    close() {
      for (const meter of meters.values()) drop(meter);
      meters.clear();
      context = null; // the shared engine stays for the next call
    },
  };
}

/** Remembers when each person was last loud and turns that into the current speaking set. */
export class SpeakingTracker {
  private loud = new Map<string, number>();
  mark(key: string, level: number, threshold: number, now = performance.now()) {
    if (level > threshold) this.loud.set(key, now);
  }
  clear(key: string) {
    this.loud.delete(key);
  }
  current(alive: (key: string) => boolean, now = performance.now()) {
    const speaking = new Set<string>();
    for (const [key, at] of this.loud) {
      if (now - at > SPEAKING_HOLD_MS || !alive(key)) this.loud.delete(key);
      else speaking.add(key);
    }
    return speaking;
  }
}
