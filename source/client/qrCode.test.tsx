import { describe, expect, it } from 'vitest';
import { formatBits, qrCode, reedSolomon, versionBits, type QrCode } from '../shared/qrCode';

// A small, separately written reader: it finds the format bits, unmasks, reads the codewords back in the zigzag order,
// undoes the interleaving, checks every block's Reed–Solomon syndromes are zero and parses the byte-mode text.
// If the generator put anything in the wrong place, this can't read the text back.

const ALIGN: Record<number, number[]> = {
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};
/** Level M: error correction codewords per block, and each block's data length. */
const BLOCKS: Record<number, { ec: number; data: number[] }> = {
  1: { ec: 10, data: [16] },
  2: { ec: 16, data: [28] },
  3: { ec: 26, data: [44] },
  4: { ec: 18, data: [32, 32] },
  5: { ec: 24, data: [43, 43] },
  6: { ec: 16, data: [27, 27, 27, 27] },
  7: { ec: 18, data: [31, 31, 31, 31] },
  8: { ec: 22, data: [38, 38, 39, 39] },
  9: { ec: 22, data: [36, 36, 36, 37, 37] },
  10: { ec: 26, data: [43, 43, 43, 43, 44] },
};

const gfExp: number[] = [];
for (let i = 0, value = 1; i < 255; i++) {
  gfExp.push(value);
  value = value & 0x80 ? ((value << 1) ^ 0x11d) & 0xff : value << 1;
}
const gfLog = new Map(gfExp.map((value, i) => [value, i]));
const gfTimes = (a: number, b: number) => (a && b ? gfExp[(gfLog.get(a)! + gfLog.get(b)!) % 255] : 0);

function syndromesAreZero(block: number[], ec: number): boolean {
  for (let i = 0; i < ec; i++) {
    let value = 0;
    for (const codeword of block) value = gfTimes(value, gfExp[i]) ^ codeword;
    if (value !== 0) return false;
  }
  return true;
}

function functionModules(size: number, version: number): boolean[][] {
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const mark = (rows: [number, number], cols: [number, number]) => {
    for (let y = rows[0]; y <= rows[1]; y++) for (let x = cols[0]; x <= cols[1]; x++) fixed[y][x] = true;
  };
  mark([0, 8], [0, 8]);
  mark([0, 8], [size - 8, size - 1]);
  mark([size - 8, size - 1], [0, 8]);
  mark([6, 6], [0, size - 1]);
  mark([0, size - 1], [6, 6]);
  const centres = ALIGN[version] ?? [];
  for (const y of centres)
    for (const x of centres) {
      const nearFinder = (y < 9 && x < 9) || (y < 9 && x > size - 9) || (y > size - 9 && x < 9);
      if (!nearFinder) mark([y - 2, y + 2], [x - 2, x + 2]);
    }
  if (version >= 7) {
    mark([0, 5], [size - 11, size - 9]);
    mark([size - 11, size - 9], [0, 5]);
  }
  return fixed;
}

function read(code: QrCode): string {
  const { size, modules } = code;
  const version = (size - 17) / 4;
  const at = (x: number, y: number) => (modules[y][x] ? 1 : 0);
  // Format bits, most significant first, both copies (ISO/IEC 18004 figure 25).
  const around: number[] = [];
  for (const x of [0, 1, 2, 3, 4, 5, 7, 8]) around.push(at(x, 8));
  for (const y of [7, 5, 4, 3, 2, 1, 0]) around.push(at(8, y));
  const split: number[] = [];
  for (let y = size - 1; y >= size - 7; y--) split.push(at(8, y));
  for (let x = size - 8; x < size; x++) split.push(at(x, 8));
  const first = around.reduce((value, b) => (value << 1) | b, 0);
  const second = split.reduce((value, b) => (value << 1) | b, 0);
  expect(first).toBe(second);
  const unmasked = first ^ 0x5412;
  expect(unmasked >> 13).toBe(0); // level M
  const mask = (unmasked >> 10) & 7;
  expect(formatBits(mask)).toBe(first);
  expect(at(8, size - 8)).toBe(1); // the dark module

  const flip = [
    (i: number, j: number) => (i + j) % 2 === 0,
    (i: number) => i % 2 === 0,
    (_i: number, j: number) => j % 3 === 0,
    (i: number, j: number) => (i + j) % 3 === 0,
    (i: number, j: number) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
    (i: number, j: number) => ((i * j) % 2) + ((i * j) % 3) === 0,
    (i: number, j: number) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
    (i: number, j: number) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
  ][mask];
  const fixed = functionModules(size, version);
  const bits: number[] = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let k = 0; k < size; k++) {
      const row = upward ? size - 1 - k : k;
      for (const col of [right, right - 1])
        if (!fixed[row][col]) bits.push(at(col, row) ^ (flip(row, col) ? 1 : 0));
    }
    upward = !upward;
  }
  const { ec, data } = BLOCKS[version];
  const total = data.reduce((sum, length) => sum + length + ec, 0);
  expect(bits.length - total * 8).toBeLessThan(8); // only the remainder bits are left over
  const codewords: number[] = [];
  for (let i = 0; i < total; i++) codewords.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));

  const blocks = data.map(() => [] as number[]);
  let next = 0;
  for (let i = 0; i < Math.max(...data); i++)
    data.forEach((length, b) => i < length && blocks[b].push(codewords[next++]));
  for (let i = 0; i < ec; i++) blocks.forEach((block) => block.push(codewords[next++]));
  for (const block of blocks) expect(syndromesAreZero(block, ec)).toBe(true);

  const stream = blocks
    .flatMap((block, b) => block.slice(0, data[b]))
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('');
  expect(stream.slice(0, 4)).toBe('0100');
  const countBits = version < 10 ? 8 : 16;
  const length = parseInt(stream.slice(4, 4 + countBits), 2);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const start = 4 + countBits + i * 8;
    bytes[i] = parseInt(stream.slice(start, start + 8), 2);
  }
  return new TextDecoder().decode(bytes);
}

describe('QR codes (0.81, two-step sign-in)', () => {
  it('matches the published Reed–Solomon example (HELLO WORLD, 1-M)', () => {
    const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
    expect(reedSolomon(data, 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('makes the standard format and version bits', () => {
    const levelM = [
      '101010000010010',
      '101000100100101',
      '101111001111100',
      '101101101001011',
      '100010111111001',
      '100000011001110',
      '100111110010111',
      '100101010100000',
    ];
    levelM.forEach((bits, mask) => expect(formatBits(mask).toString(2).padStart(15, '0')).toBe(bits));
    expect(versionBits(7).toString(2).padStart(18, '0')).toBe('000111110010010100');
    expect(versionBits(8).toString(2).padStart(18, '0')).toBe('001000010110111100');
    expect(versionBits(9).toString(2).padStart(18, '0')).toBe('001001101010011001');
    expect(versionBits(10).toString(2).padStart(18, '0')).toBe('001010010011010011');
  });

  it('draws the finder patterns, timing lines and quiet edges where scanners look for them', () => {
    const { size, modules } = qrCode('Orbit');
    expect(size).toBe(21);
    const finder = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
    for (const [x0, y0] of [
      [0, 0],
      [size - 7, 0],
      [0, size - 7],
    ])
      finder.forEach((row, dy) =>
        [...row].forEach((cell, dx) => expect(modules[y0 + dy][x0 + dx]).toBe(cell === '1')),
      );
    for (let i = 8; i < size - 8; i++) {
      expect(modules[6][i]).toBe(i % 2 === 0);
      expect(modules[i][6]).toBe(i % 2 === 0);
    }
  });

  it('reads back exactly, from the shortest code to the largest version', () => {
    const otpauth =
      'otpauth://totp/Orbit:visualowner?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Orbit&digits=6&period=30';
    for (const text of [
      'a',
      'Orbit',
      otpauth,
      'é ü 名前 🚀',
      ...[14, 26, 42, 62, 84, 106, 122, 152, 180, 213].map((length) => 'x'.repeat(length)),
    ])
      expect(read(qrCode(text))).toBe(text);
  });

  it('picks the smallest version that fits, and refuses text that is too long', () => {
    expect(qrCode('x'.repeat(14)).size).toBe(21);
    expect(qrCode('x'.repeat(15)).size).toBe(25);
    expect(qrCode('x'.repeat(213)).size).toBe(57);
    expect(() => qrCode('x'.repeat(214))).toThrow();
  });
});
