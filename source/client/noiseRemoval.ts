// 0.58 (session 2 #13): background noise removal that runs on your own microphone before it's sent — the
// browser's built-in filter can't take out traffic, a neighbourhood or a fan. "Strong" is GTCRN (a small speech
// model), "Light" is RNNoise; both run in an AudioWorklet (@sapphi-red/web-noise-suppressor, MIT).
import type { AudioProcessorOptions, Track, TrackProcessor } from 'livekit-client';
import gtcrnWorklet from '@sapphi-red/web-noise-suppressor/gtcrnWorklet.js?url';
import gtcrnWasm from '@sapphi-red/web-noise-suppressor/gtcrn.wasm?url';
import rnnoiseWorklet from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url';
import rnnoiseWasm from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url';
import rnnoiseSimdWasm from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url';
import { logProblem } from './problemLog';

export type NoiseRemoval = 'strong' | 'light' | 'off';

/**
 * 1.0.1 (feedback from the iPhone app: "when i leave the app still in a call they cant hear me anymore"): iPhones and
 * iPads pause Web Audio when Orbit leaves the screen, and the cleaned microphone is made by Web Audio, so it went
 * silent while the others kept playing. There the microphone is sent as it is (iOS filters it during calls).
 */
export const NOISE_REMOVAL_PAUSES =
  typeof navigator !== 'undefined' &&
  (/\b(iPhone|iPad|iPod)\b|\bOrbitIOS\//.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
/** The noise removal that really runs on this device. */
export const noiseRemovalHere = (mode: NoiseRemoval): NoiseRemoval => (NOISE_REMOVAL_PAUSES ? 'off' : mode);

let shared: AudioContext | null = null;
/** One audio context for every cleaned microphone (both models need 48 kHz). */
export function noiseContext() {
  if (!shared || shared.state === 'closed') shared = new AudioContext({ sampleRate: 48_000, latencyHint: 'interactive' });
  return shared;
}
const binaries = new Map<NoiseRemoval, Promise<ArrayBuffer>>();
const modules = new WeakMap<AudioContext, Map<string, Promise<void>>>();
const once = <T>(map: Map<string, Promise<T>>, key: string, make: () => Promise<T>) => {
  let value = map.get(key);
  if (!value) {
    value = make();
    // A failed download can be tried again next time.
    value.catch(() => map.delete(key));
    map.set(key, value);
  }
  return value;
};

/** Wires `raw` through the model; `stop()` takes the chain apart (it never stops `raw` itself). */
async function chain(raw: MediaStreamTrack, mode: Exclude<NoiseRemoval, 'off'>, context: AudioContext) {
  const strong = mode === 'strong';
  // Loaded on first use: it defines AudioWorkletNode classes as it loads, and isn't needed until a call.
  const { GtcrnWorkletNode, loadGtcrn, loadRnnoise, RnnoiseWorkletNode } = await import('@sapphi-red/web-noise-suppressor');
  const wasm = await once(binaries as Map<string, Promise<ArrayBuffer>>, mode, () =>
    strong ? loadGtcrn({ url: gtcrnWasm }) : loadRnnoise({ url: rnnoiseWasm, simdUrl: rnnoiseSimdWasm }),
  );
  let loaded = modules.get(context);
  if (!loaded) modules.set(context, (loaded = new Map()));
  await once(loaded, mode, () => context.audioWorklet.addModule(strong ? gtcrnWorklet : rnnoiseWorklet));
  if (context.state === 'suspended') await context.resume().catch(() => undefined);
  const source = context.createMediaStreamSource(new MediaStream([raw]));
  // The models clean one channel: stereo microphones are mixed down first.
  const mono = new GainNode(context, { channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
  const node = strong
    ? new GtcrnWorkletNode(context, { maxChannels: 1, wasmBinary: wasm })
    : new RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary: wasm });
  const destination = context.createMediaStreamDestination();
  source.connect(mono).connect(node).connect(destination);
  const track = destination.stream.getAudioTracks()[0];
  const stop = () => {
    source.disconnect();
    mono.disconnect();
    node.disconnect();
    node.destroy();
  };
  return { track, stop };
}

/**
 * Direct calls: a cleaned copy of the microphone track. Stopping it (as the call does when you leave or switch
 * microphone) also stops the real microphone; if the microphone ends, so does the copy. Falls back to `raw` if
 * the model can't start.
 */
export async function cleanMicrophone(raw: MediaStreamTrack, mode: NoiseRemoval): Promise<MediaStreamTrack> {
  const here = noiseRemovalHere(mode);
  if (here === 'off' || typeof AudioWorkletNode === 'undefined') return raw;
  try {
    const cleaned = await chain(raw, here, noiseContext());
    const stopCopy = cleaned.track.stop.bind(cleaned.track);
    cleaned.track.enabled = raw.enabled;
    cleaned.track.stop = () => {
      stopCopy();
      cleaned.stop();
      raw.stop();
    };
    raw.addEventListener('ended', () => {
      cleaned.track.stop();
      cleaned.track.dispatchEvent(new Event('ended'));
    });
    return cleaned.track;
  } catch (error) {
    logProblem('noise', 'Noise removal could not start; using the microphone as it is', error);
    return raw;
  }
}

export const noiseProcessorName = (mode: NoiseRemoval) => `orbit-noise-${mode}`;

/** LiveKit calls: a track processor (LiveKit keeps the real microphone and sends `processedTrack`). */
export function noiseProcessor(
  mode: Exclude<NoiseRemoval, 'off'>,
): TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> {
  let running: Awaited<ReturnType<typeof chain>> | null = null;
  const processor: TrackProcessor<Track.Kind.Audio, AudioProcessorOptions> = {
    name: noiseProcessorName(mode),
    async init(options) {
      // 0.59 bugs (#2.1): LiveKit restarts the processor (new microphone, echo/noise/gain switches) without an audio
      // context. That threw, so the call kept sending the stopped copy: nobody heard you until you rejoined.
      running = await chain(options.track, mode, options.audioContext ?? noiseContext());
      processor.processedTrack = running.track;
    },
    async restart(options) {
      await processor.destroy();
      await processor.init(options);
    },
    async destroy() {
      running?.stop();
      running?.track.stop();
      running = null;
      processor.processedTrack = undefined;
    },
  };
  return processor;
}
