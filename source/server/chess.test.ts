import { expect, test } from 'vitest';
import {
  applyMove,
  legalMoves,
  outcome,
  parseFen,
  perft,
  squareIndex,
  START_FEN,
  toFen,
} from '../shared/chess';

// Known move counts (chessprogramming.org "Perft Results") check castling, en passant, promotion and pins.
test('0.59 #8: chess moves match the standard counts', () => {
  expect(perft(parseFen(START_FEN), 1)).toBe(20);
  expect(perft(parseFen(START_FEN), 2)).toBe(400);
  expect(perft(parseFen(START_FEN), 3)).toBe(8902);
  const kiwipete = parseFen('r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1');
  expect(perft(kiwipete, 1)).toBe(48);
  expect(perft(kiwipete, 2)).toBe(2039);
  const position3 = parseFen('8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1');
  expect(perft(position3, 1)).toBe(14);
  expect(perft(position3, 2)).toBe(191);
  expect(perft(position3, 3)).toBe(2812);
  const position4 = parseFen('r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1');
  expect(perft(position4, 1)).toBe(6);
  expect(perft(position4, 2)).toBe(264);
  expect(perft(position4, 3)).toBe(9467);
  const position5 = parseFen('rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8');
  expect(perft(position5, 1)).toBe(44);
  expect(perft(position5, 2)).toBe(1486);
});

test("0.59 #8: fool's mate, stalemate, FEN round trip", () => {
  let state = parseFen(START_FEN);
  for (const [from, to] of [
    ['f2', 'f3'],
    ['e7', 'e5'],
    ['g2', 'g4'],
    ['d8', 'h4'],
  ]) {
    const move = legalMoves(state).find(
      (entry) => entry.from === squareIndex(from) && entry.to === squareIndex(to),
    );
    expect(move).toBeDefined();
    state = applyMove(state, move!);
  }
  expect(outcome(state)).toBe('checkmate');
  expect(outcome(parseFen('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1'))).toBe('stalemate');
  expect(outcome(parseFen('8/8/4k3/8/8/4K3/5N2/8 w - - 0 1'))).toBe('draw');
  expect(toFen(parseFen(START_FEN))).toBe(START_FEN);
});
