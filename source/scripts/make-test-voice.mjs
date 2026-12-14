// 0.82.2: tests/fixtures-voice.wav — a made-up "voice" for the talking-outline tests (tests/own-speaking*.spec.ts):
// a buzz at a speaking pitch that glides, shaped into vowels by three resonances, in syllables with pauses. A beep or
// a steady tone doesn't do: the browser's noise suppression takes those out as noise. Run: node scripts/make-test-voice.mjs
import { writeFileSync } from 'node:fs';

const RATE = 48_000;
const SECONDS = 8;
const VOWELS = [
  [730, 1090, 2440], // a
  [530, 1840, 2480], // e
  [270, 2290, 3010], // i
  [570, 840, 2410], // o
  [300, 870, 2240], // u
];
const samples = new Float64Array(RATE * SECONDS);
let phase = 0;
// Two-pole resonators, one per formant.
const resonators = [0, 1, 2].map(() => ({ y1: 0, y2: 0 }));
for (let i = 0; i < samples.length; i++) {
  const t = i / RATE;
  const syllable = Math.floor(t / 0.22);
  const inSyllable = (t % 0.22) / 0.22;
  const pause = syllable % 7 === 6; // a short pause between "words"
  const envelope = pause ? 0 : Math.sin(Math.PI * inSyllable) ** 0.6;
  const pitch = 130 + 30 * Math.sin(2 * Math.PI * 0.7 * t) + 15 * Math.sin(2 * Math.PI * 3.1 * t);
  phase += pitch / RATE;
  const pulse = phase % 1 < 0.08 ? 1 : 0; // glottal pulses
  const vowel = VOWELS[syllable % VOWELS.length];
  let out = 0;
  vowel.forEach((frequency, index) => {
    const r = 0.985;
    const a1 = 2 * r * Math.cos((2 * Math.PI * frequency) / RATE);
    const a2 = -r * r;
    const state = resonators[index];
    const y = pulse + a1 * state.y1 + a2 * state.y2;
    state.y2 = state.y1;
    state.y1 = y;
    out += y / (index + 1);
  });
  samples[i] = out * envelope;
}
const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
const data = Buffer.alloc(samples.length * 2);
samples.forEach((value, index) => data.writeInt16LE(Math.round((value / peak) * 0.6 * 32767), index * 2));
const header = Buffer.alloc(44);
header.write('RIFF', 0);
header.writeUInt32LE(36 + data.length, 4);
header.write('WAVE', 8);
header.write('fmt ', 12);
header.writeUInt32LE(16, 16);
header.writeUInt16LE(1, 20);
header.writeUInt16LE(1, 22);
header.writeUInt32LE(RATE, 24);
header.writeUInt32LE(RATE * 2, 28);
header.writeUInt16LE(2, 32);
header.writeUInt16LE(16, 34);
header.write('data', 36);
header.writeUInt32LE(data.length, 40);
writeFileSync(new URL('../tests/fixtures-voice.wav', import.meta.url), Buffer.concat([header, data]));
console.log('tests/fixtures-voice.wav:', SECONDS, 's');
