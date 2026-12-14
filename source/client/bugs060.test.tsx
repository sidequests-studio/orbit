// The 0.60.0 bug list. Item numbers are the reports' numbers.
import { describe, expect, it } from 'vitest';
import type { ChatGame } from '../shared/types';
import { START_FEN } from '../shared/chess';
import { encodeWav, soundVolume } from './CallExtras';
import { gameSound } from './ChatGames';
import { DEFAULT_MEDIA_PREFERENCES } from './mediaPreferences';
import { isoDay, monthGrid } from './pickers';

describe('#4 game sounds', () => {
  const ttt = (
    board: string[],
    turn: 0 | 1,
    status: 'playing' | 'won' | 'draw' | 'ended' = 'playing',
    winner: string | null = null,
  ) => ({ kind: 'tictactoe', players: ['me', 'you'], board, turn, status, winner, line: null }) as ChatGame;
  const empty = Array(9).fill('');
  it('a move, your turn, the result — and nothing for an unchanged game or a game called off', () => {
    const mine = ttt(empty, 0);
    const moved = ttt(['X', ...empty.slice(1)], 1);
    expect(gameSound(mine, moved, 'me')).toBe('move');
    const back = ttt(['X', 'O', ...empty.slice(2)], 0);
    expect(gameSound(moved, back, 'me')).toBe('turn');
    expect(gameSound(back, { ...back }, 'me')).toBeNull();
    expect(gameSound(back, ttt(back.kind === 'tictactoe' ? back.board : [], 0, 'won', 'me'), 'me')).toBe(
      'win',
    );
    expect(gameSound(back, ttt(empty, 0, 'won', 'you'), 'me')).toBe('lose');
    expect(gameSound(back, ttt(empty, 0, 'won', 'you'), 'watcher')).toBe('move');
    expect(gameSound(back, ttt(empty, 0, 'draw'), 'me')).toBe('draw');
    expect(gameSound(back, ttt(empty, 0, 'ended'), 'me')).toBeNull();
    // A turn passed because the other player ran out of time is your turn too.
    expect(gameSound(ttt(empty, 1), ttt(empty, 0), 'me')).toBe('turn');
  });
  it('someone joining starts the game with its own sound', () => {
    const waiting = {
      kind: 'chess',
      players: ['me', null],
      fen: START_FEN,
      moves: [],
      status: 'waiting',
      winner: null,
      check: false,
      lastMove: null,
    } as ChatGame;
    expect(
      gameSound(waiting, { ...waiting, players: ['me', 'you'], status: 'playing' } as ChatGame, 'me'),
    ).toBe('join');
  });
});

describe('#8 soundboard', () => {
  it('a 16-bit WAV of the given channels, interleaved', () => {
    const left = new Float32Array([0, 1, -1]);
    const right = new Float32Array([0.5, -0.5, 2]);
    const view = new DataView(encodeWav([left, right], 44_100));
    const text = (at: number) => String.fromCharCode(...new Uint8Array(view.buffer, at, 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44_100);
    expect(view.getUint32(40, true)).toBe(3 * 2 * 2);
    expect(view.byteLength).toBe(44 + 12);
    const samples = Array.from({ length: 6 }, (_, index) => view.getInt16(44 + index * 2, true));
    expect(samples).toEqual([0, 16383, 32767, -16384, -32768, 32767]);
  });
  it('the soundboard’s mute, muting someone and the volume all decide what you hear', () => {
    const prefs = { ...DEFAULT_MEDIA_PREFERENCES, soundboardVolume: 50, userVolumes: { loud: 200 } };
    expect(soundVolume(prefs, 'anyone')).toBe(0.5);
    expect(soundVolume(prefs, 'loud')).toBe(1);
    expect(soundVolume({ ...prefs, soundboardMuted: true }, 'anyone')).toBe(0);
    expect(soundVolume({ ...prefs, soundboardMutedUsers: ['anyone'] }, 'anyone')).toBe(0);
    expect(soundVolume({ ...prefs, soundboardVolume: 0 }, 'anyone')).toBe(0);
  });
});

describe('#7 Orbit pickers', () => {
  it('a month is six full weeks from the chosen first weekday', () => {
    const october = monthGrid(new Date(2026, 9, 1), 1);
    expect(october).toHaveLength(42);
    expect(isoDay(october[0]!)).toBe('2026-09-28');
    expect(october[0]!.getDay()).toBe(1);
    expect(october.map(isoDay)).toContain('2026-10-31');
    const sundays = monthGrid(new Date(2026, 9, 1), 0);
    expect(isoDay(sundays[0]!)).toBe('2026-09-27');
    // A month starting on the first weekday starts on its own first day.
    expect(isoDay(monthGrid(new Date(2026, 5, 1), 1)[0]!)).toBe('2026-06-01');
  });
});
