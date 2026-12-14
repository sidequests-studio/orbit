// 0.71.3 (the browser check-up): a browser keeps the sound player paused until the page's first click; the sounds asked
// for meanwhile must not all play at once when it starts.
import { afterEach, expect, test, vi } from 'vitest';

const param = () => ({
  setValueAtTime: vi.fn(),
  linearRampToValueAtTime: vi.fn(),
  exponentialRampToValueAtTime: vi.fn(),
});
let allowSound: () => void = () => {};
const played: number[] = [];
class PausedContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  destination = {};
  // One wait for everyone, like a browser's: it ends at the page's first click.
  paused = new Promise<void>((resolve) => {
    allowSound = () => {
      this.state = 'running';
      resolve();
    };
  });
  resume = () => this.paused;
  close = async () => undefined;
  createGain = () => ({ gain: param(), connect: vi.fn(), disconnect: vi.fn() });
  createOscillator = () => {
    const frequency = param();
    return {
      type: 'sine',
      frequency,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: () => played.push(frequency.setValueAtTime.mock.calls[0]?.[0] as number),
      stop: vi.fn(),
      onended: null,
    };
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test('sounds asked for while the browser kept sound paused are dropped, not played all at once', async () => {
  vi.stubGlobal('window', { AudioContext: PausedContext });
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const { playCallSound, playNotes } = await import('./callSounds');

  playCallSound('join', { speakerId: '', volume: 100 });
  playNotes([{ at: 0, from: 523, length: 0.2 }], { speakerId: '', volume: 100, peak: 0.1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  now = 30_000; // The first click, half a minute later.
  allowSound();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(played).toEqual([]);

  // Once sound runs, a new one plays.
  playNotes([{ at: 0, from: 523, length: 0.2 }], { speakerId: '', volume: 100, peak: 0.1 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(played).toEqual([523]);
});
