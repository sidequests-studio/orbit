// @vitest-environment jsdom
// 0.63.2: the 0.63.0 bug list. Item numbers are the report numbers.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import type { CallChatLine, User } from '../shared/types';
vi.mock('idb', () => ({ openDB: async () => ({}) }));
const line = (id: string, body: string): CallChatLine => ({ id, authorId: 'u2', body, createdAt: 0 });
vi.mock('./api', () => ({
  api: vi.fn(async () => [line('a', 'first')]),
  post: vi.fn(async () => line('b', 'second')),
  remove: vi.fn(),
  // 0.81.1: the call chat seals lines in encrypted calls (client/e2ee.ts registers its opener here).
  setResponseOpener: vi.fn(),
}));
vi.mock('./liveSocket', () => ({ useLiveSocket: () => null }));
import { CallChat } from './CallTogether';
import { fragmentStart, joinMp4Clip } from './clips';
import { stretch } from './VoiceMessages';

const me = { id: 'me', username: 'me', displayName: 'Me' } as User;

test('report 2: sending in the call chat and closing it no longer crashes (scrollIntoView returns a Promise now)', async () => {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
    configurable: true,
    value: () => Promise.resolve(),
  });
  const view = render(<CallChat room={{ type: 'channel', id: 'c1' }} me={me} users={[]} onClose={vi.fn()} />);
  await screen.findByText('first');
  fireEvent.change(screen.getByLabelText('Message the call'), { target: { value: 'second' } });
  await act(async () => {
    fireEvent.submit(screen.getByLabelText('Message the call').closest('form')!);
  });
  await screen.findByText('second');
  view.unmount();
});

test('report 4: the voice preview stretches the recorded levels across the strip', () => {
  // Fewer levels than bars: in between two levels.
  expect(stretch([0, 1], 5)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  // More levels than bars: the loudest of each slice.
  expect(stretch([0.1, 0.9, 0.2, 0.3, 0.8, 0.4], 3)).toEqual([0.9, 0.3, 0.8]);
  expect(stretch([], 3)).toEqual([0, 0, 0]);
});

const u32 = (value: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value);
  return out;
};
const u64 = (value: bigint) => {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value);
  return out;
};
const join = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const box = (type: string, ...parts: Uint8Array[]) => {
  const body = join(...parts);
  return join(u32(8 + body.length), new TextEncoder().encode(type), body);
};
// A Chrome-style fragment: moof (mfhd, traf: tfhd with the track, tfdt version 1 with the start time) and mdat.
const fragment = (track: number, time: bigint) =>
  join(
    box('moof', box('mfhd', u32(0), u32(1)), box('traf', box('tfhd', u32(0x20000), u32(track)), box('tfdt', u32(0x01000000), u64(time)))),
    box('mdat', new Uint8Array([9, 9, 9])),
  );
const times = (bytes: Uint8Array) => {
  const found: number[] = [];
  for (let at = 0; at + 20 <= bytes.length; at++)
    if (new TextDecoder().decode(bytes.subarray(at + 4, at + 8)) === 'tfdt')
      found.push(Number(new DataView(bytes.buffer, bytes.byteOffset).getBigUint64(at + 12)));
  return found;
};

test('report 2: clips are MP4 — the last fragments after the header, starting at 0:00', () => {
  const header = join(box('ftyp', new TextEncoder().encode('isom')), box('moov', u32(0)));
  // The end of an earlier fragment, then two fragments per track, 90 000 and 48 000 ticks in.
  const kept = join(new Uint8Array([1, 2, 3, 4, 5]), fragment(1, 90_000n), fragment(2, 48_000n), fragment(1, 120_000n), fragment(2, 64_000n));
  expect(fragmentStart(kept)).toBe(5);
  const clip = joinMp4Clip(header, kept)!;
  expect([...clip.subarray(0, header.length)]).toEqual([...header]);
  expect(clip.length).toBe(header.length + kept.length - 5);
  expect(times(clip)).toEqual([0, 0, 30_000, 16_000]);
  expect(times(kept)).toEqual([90_000, 48_000, 120_000, 64_000]); // the recording itself is untouched
  expect(joinMp4Clip(header, new Uint8Array([1, 2, 3]))).toBeNull();
});
