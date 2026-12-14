// 0.81 (release): QR codes, so an authenticator app can scan the two-step sign-in key instead of it being typed.
// ISO/IEC 18004, byte mode, error correction level M, versions 1–10 (up to 213 bytes; an otpauth link is ~100).
// shortcut: no versions above 10 and no other levels or modes — enough for sign-in links; extend VERSIONS if a
// longer text ever needs a code.

/** Error correction per block, and the blocks' data sizes: [how many blocks, data codewords each]. */
interface Version {
  readonly ecPerBlock: number;
  readonly groups: readonly (readonly [number, number])[];
  readonly align: readonly number[];
}

/** Level M, versions 1–10 (ISO/IEC 18004 tables 9 and E.1). */
const VERSIONS: readonly Version[] = [
  { ecPerBlock: 10, groups: [[1, 16]], align: [] },
  { ecPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
  { ecPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
  { ecPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
  { ecPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
  { ecPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
  { ecPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
  {
    ecPerBlock: 22,
    groups: [
      [2, 38],
      [2, 39],
    ],
    align: [6, 24, 42],
  },
  {
    ecPerBlock: 22,
    groups: [
      [3, 36],
      [2, 37],
    ],
    align: [6, 26, 46],
  },
  {
    ecPerBlock: 26,
    groups: [
      [4, 43],
      [1, 44],
    ],
    align: [6, 28, 50],
  },
];

export const QR_MAX_BYTES = 213;

/** A finished code: `modules[y][x]` is true for a dark module. No quiet zone. */
export interface QrCode {
  readonly size: number;
  readonly modules: readonly (readonly boolean[])[];
}

// GF(256) with the QR polynomial x^8 + x^4 + x^3 + x^2 + 1.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const multiply = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Reed–Solomon error correction codewords for one block. */
export function reedSolomon(data: readonly number[], degree: number): number[] {
  let generator = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(generator.length + 1).fill(0);
    generator.forEach((coefficient, j) => {
      next[j] ^= coefficient;
      next[j + 1] ^= multiply(coefficient, EXP[i]);
    });
    generator = next;
  }
  const remainder = new Array<number>(degree).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.shift();
    remainder.push(0);
    for (let i = 0; i < degree; i++) remainder[i] ^= multiply(generator[i + 1], factor);
  }
  return remainder;
}

/** The 15 format bits for level M and a mask (BCH(15,5), then the fixed XOR). */
export function formatBits(mask: number): number {
  const data = mask; // level M is 00
  let remainder = data;
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

/** The 18 version bits (BCH(18,6)), used from version 7 up. */
export function versionBits(version: number): number {
  let remainder = version;
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  return (version << 12) | remainder;
}

const bit = (value: number, index: number) => ((value >>> index) & 1) !== 0;

function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const { groups } = VERSIONS[version - 1];
  const capacity = groups.reduce((sum, [count, size]) => sum + count * size, 0);
  const bits: boolean[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push(bit(value, i));
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(false);
  const codewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8)
    codewords.push(bits.slice(i, i + 8).reduce((byte, on) => (byte << 1) | (on ? 1 : 0), 0));
  for (let pad = 0xec; codewords.length < capacity; pad ^= 0xec ^ 0x11) codewords.push(pad);
  return codewords;
}

/** Splits into blocks, adds each block's error correction, then interleaves as the standard lays them out. */
function interleaved(data: readonly number[], version: number): number[] {
  const { groups, ecPerBlock } = VERSIONS[version - 1];
  const blocks: number[][] = [];
  let at = 0;
  for (const [count, size] of groups)
    for (let i = 0; i < count; i++) {
      blocks.push(data.slice(at, at + size));
      at += size;
    }
  const corrections = blocks.map((block) => reedSolomon(block, ecPerBlock));
  const out: number[] = [];
  const longest = Math.max(...blocks.map((block) => block.length));
  for (let i = 0; i < longest; i++) for (const block of blocks) if (i < block.length) out.push(block[i]);
  for (let i = 0; i < ecPerBlock; i++) for (const correction of corrections) out.push(correction[i]);
  return out;
}

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

class Grid {
  readonly dark: boolean[][];
  readonly fixed: boolean[][];
  constructor(readonly size: number) {
    this.dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }
  set(x: number, y: number, dark: boolean) {
    this.dark[y][x] = dark;
    this.fixed[y][x] = true;
  }
}

function drawFunctionPatterns(grid: Grid, version: number) {
  const { size } = grid;
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ])
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const ring = Math.max(Math.abs(dx), Math.abs(dy));
        grid.set(x, y, ring !== 2 && ring !== 4);
      }
  for (let i = 8; i < size - 8; i++) {
    grid.set(i, 6, i % 2 === 0);
    grid.set(6, i, i % 2 === 0);
  }
  const align = VERSIONS[version - 1].align;
  const last = align.length - 1;
  align.forEach((cy, i) =>
    align.forEach((cx, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++)
          grid.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }),
  );
  drawFormat(grid, 0); // reserves the format areas (and the dark module); the real bits come after masking
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      grid.set(a, b, bit(bits, i));
      grid.set(b, a, bit(bits, i));
    }
  }
}

function drawFormat(grid: Grid, mask: number) {
  const { size } = grid;
  const bits = formatBits(mask);
  for (let i = 0; i <= 5; i++) grid.set(8, i, bit(bits, i));
  grid.set(8, 7, bit(bits, 6));
  grid.set(8, 8, bit(bits, 7));
  grid.set(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) grid.set(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) grid.set(size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) grid.set(8, size - 15 + i, bit(bits, i));
  grid.set(8, size - 8, true);
}

/** Two columns at a time from the right, snaking up then down, skipping the vertical timing column. */
function placeData(grid: Grid, codewords: readonly number[]) {
  const { size } = grid;
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? size - 1 - step : step;
        if (grid.fixed[y][x]) continue;
        grid.dark[y][x] = index < codewords.length * 8 && bit(codewords[index >>> 3], 7 - (index & 7));
        index++;
      }
  }
}

function applyMask(grid: Grid, mask: number) {
  const test = MASKS[mask];
  for (let y = 0; y < grid.size; y++)
    for (let x = 0; x < grid.size; x++)
      if (!grid.fixed[y][x] && test(x, y)) grid.dark[y][x] = !grid.dark[y][x];
}

/** The standard's penalty score: lower scans more easily. */
function penalty(dark: readonly (readonly boolean[])[]): number {
  const size = dark.length;
  let score = 0;
  const lines = [
    ...dark,
    ...Array.from({ length: size }, (_, x) => Array.from({ length: size }, (_unused, y) => dark[y][x])),
  ];
  const finderLike = [true, false, true, true, true, false, true, false, false, false, false];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + run - 5;
        run = 1;
      }
    }
    for (let i = 0; i + 11 <= size; i++) {
      const forward = finderLike.every((on, k) => line[i + k] === on);
      const backward = finderLike.every((on, k) => line[i + 10 - k] === on);
      if (forward) score += 40;
      if (backward) score += 40;
    }
  }
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++) {
      const c = dark[y][x];
      if (dark[y][x + 1] === c && dark[y + 1][x] === c && dark[y + 1][x + 1] === c) score += 3;
    }
  const total = size * size;
  const darkCount = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  score += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
  return score;
}

/** A QR code for `text` (UTF-8). Throws when it's longer than a version-10 code holds. */
export function qrCode(text: string): QrCode {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > QR_MAX_BYTES) throw new Error('Too long for a QR code');
  const version =
    VERSIONS.findIndex(({ groups }, i) => {
      const capacity = groups.reduce((sum, [count, size]) => sum + count * size, 0) * 8;
      return 4 + (i + 1 < 10 ? 8 : 16) + bytes.length * 8 <= capacity;
    }) + 1;
  const codewords = interleaved(dataCodewords(bytes, version), version);
  let best: { score: number; dark: boolean[][] } | null = null;
  for (let mask = 0; mask < 8; mask++) {
    const grid = new Grid(17 + version * 4);
    drawFunctionPatterns(grid, version);
    placeData(grid, codewords);
    applyMask(grid, mask);
    drawFormat(grid, mask);
    const score = penalty(grid.dark);
    if (!best || score < best.score) best = { score, dark: grid.dark };
  }
  return { size: 17 + version * 4, modules: best!.dark };
}
