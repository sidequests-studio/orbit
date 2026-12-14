// 0.59 (#8): chess rules, shared by the app (to show legal moves) and the host (which checks every move).
// Squares are 0–63 in FEN order: 0 = a8, 7 = h8, 56 = a1, 63 = h1. Pieces are FEN letters (white upper case).

export type Color = 'w' | 'b';
export type ChessState = {
  board: string[];
  turn: Color;
  /** Castling rights, a subset of "KQkq". */
  castling: string;
  /** The square a pawn may be taken en passant on, or null. */
  ep: number | null;
  halfmove: number;
  fullmove: number;
};
export type ChessMove = { from: number; to: number; promotion?: 'q' | 'r' | 'b' | 'n' };
export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const FILES = 'abcdefgh';
export const squareName = (square: number) => `${FILES[square % 8]}${8 - Math.floor(square / 8)}`;
export function squareIndex(name: string) {
  const file = FILES.indexOf(name[0]);
  const rank = Number(name[1]);
  return file < 0 || !(rank >= 1 && rank <= 8) ? -1 : (8 - rank) * 8 + file;
}
const colorOf = (piece: string): Color | null => (!piece ? null : piece === piece.toUpperCase() ? 'w' : 'b');
const other = (color: Color): Color => (color === 'w' ? 'b' : 'w');
const fileOf = (square: number) => square % 8;
const rankOf = (square: number) => Math.floor(square / 8);
const onBoard = (file: number, rank: number) => file >= 0 && file < 8 && rank >= 0 && rank < 8;

export function parseFen(fen: string): ChessState {
  const [placement, turn, castling, ep, halfmove, fullmove] = fen.trim().split(/\s+/);
  const board: string[] = [];
  for (const row of placement.split('/')) {
    for (const char of row) {
      if (/\d/.test(char)) for (let index = 0; index < Number(char); index++) board.push('');
      else if (/[prnbqkPRNBQK]/.test(char)) board.push(char);
      else throw new Error('Bad FEN');
    }
  }
  if (board.length !== 64 || (turn !== 'w' && turn !== 'b')) throw new Error('Bad FEN');
  return {
    board,
    turn,
    castling: castling === '-' ? '' : castling,
    ep: ep && ep !== '-' ? squareIndex(ep) : null,
    halfmove: Number(halfmove) || 0,
    fullmove: Number(fullmove) || 1,
  };
}
export function toFen(state: ChessState) {
  const rows: string[] = [];
  for (let rank = 0; rank < 8; rank++) {
    let row = '';
    let empty = 0;
    for (let file = 0; file < 8; file++) {
      const piece = state.board[rank * 8 + file];
      if (!piece) empty++;
      else {
        if (empty) row += empty;
        empty = 0;
        row += piece;
      }
    }
    rows.push(row + (empty ? empty : ''));
  }
  return `${rows.join('/')} ${state.turn} ${state.castling || '-'} ${state.ep === null ? '-' : squareName(state.ep)} ${state.halfmove} ${state.fullmove}`;
}

const KNIGHT = [
  [1, 2],
  [2, 1],
  [2, -1],
  [1, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
];
const KING = [
  [1, 0],
  [1, 1],
  [0, 1],
  [-1, 1],
  [-1, 0],
  [-1, -1],
  [0, -1],
  [1, -1],
];
const ROOK_DIRS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
const BISHOP_DIRS = [
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

/** Is this square attacked by the given side? */
export function attacked(board: string[], square: number, by: Color) {
  const file = fileOf(square);
  const rank = rankOf(square);
  // (An empty square is '', which every string "includes" — so it's checked first.)
  const is = (f: number, r: number, pieces: string) =>
    onBoard(f, r) && !!board[r * 8 + f] && pieces.includes(board[r * 8 + f]);
  const own = (letter: string) => (by === 'w' ? letter.toUpperCase() : letter);
  // Pawns attack diagonally forward (white moves up, towards rank index 0).
  const pawnRank = by === 'w' ? rank + 1 : rank - 1;
  if (is(file - 1, pawnRank, own('p')) || is(file + 1, pawnRank, own('p'))) return true;
  if (KNIGHT.some(([df, dr]) => is(file + df, rank + dr, own('n')))) return true;
  if (KING.some(([df, dr]) => is(file + df, rank + dr, own('k')))) return true;
  const ray = (dirs: number[][], pieces: string) =>
    dirs.some(([df, dr]) => {
      for (let f = file + df, r = rank + dr; onBoard(f, r); f += df, r += dr) {
        const piece = board[r * 8 + f];
        if (piece) return pieces.includes(piece);
      }
      return false;
    });
  return ray(ROOK_DIRS, own('r') + own('q')) || ray(BISHOP_DIRS, own('b') + own('q'));
}
const kingSquare = (board: string[], color: Color) => board.indexOf(color === 'w' ? 'K' : 'k');
export const inCheck = (state: ChessState, color: Color = state.turn) => {
  const king = kingSquare(state.board, color);
  return king >= 0 && attacked(state.board, king, other(color));
};

function pseudoMoves(state: ChessState): ChessMove[] {
  const moves: ChessMove[] = [];
  const { board, turn } = state;
  const add = (from: number, to: number) => {
    const piece = board[from].toLowerCase();
    const lastRank = turn === 'w' ? 0 : 7;
    if (piece === 'p' && rankOf(to) === lastRank)
      for (const promotion of ['q', 'r', 'b', 'n'] as const) moves.push({ from, to, promotion });
    else moves.push({ from, to });
  };
  for (let from = 0; from < 64; from++) {
    const piece = board[from];
    if (colorOf(piece) !== turn) continue;
    const file = fileOf(from);
    const rank = rankOf(from);
    const kind = piece.toLowerCase();
    const target = (f: number, r: number) => (onBoard(f, r) ? r * 8 + f : -1);
    if (kind === 'p') {
      const step = turn === 'w' ? -1 : 1;
      const one = target(file, rank + step);
      if (one >= 0 && !board[one]) {
        add(from, one);
        const startRank = turn === 'w' ? 6 : 1;
        const two = target(file, rank + 2 * step);
        if (rank === startRank && !board[two]) add(from, two);
      }
      for (const df of [-1, 1]) {
        const to = target(file + df, rank + step);
        if (to < 0) continue;
        if ((board[to] && colorOf(board[to]) !== turn) || to === state.ep) add(from, to);
      }
    } else if (kind === 'n' || kind === 'k') {
      for (const [df, dr] of kind === 'n' ? KNIGHT : KING) {
        const to = target(file + df, rank + dr);
        if (to >= 0 && colorOf(board[to]) !== turn) add(from, to);
      }
      if (kind === 'k') {
        // Castling: rights, empty squares between, and the king not in or passing through check.
        const home = turn === 'w' ? 60 : 4;
        if (from === home && !attacked(board, home, other(turn))) {
          const [kingSide, queenSide] = turn === 'w' ? ['K', 'Q'] : ['k', 'q'];
          const rook = turn === 'w' ? 'R' : 'r';
          if (
            state.castling.includes(kingSide) &&
            board[home + 3] === rook &&
            !board[home + 1] &&
            !board[home + 2] &&
            !attacked(board, home + 1, other(turn)) &&
            !attacked(board, home + 2, other(turn))
          )
            moves.push({ from, to: home + 2 });
          if (
            state.castling.includes(queenSide) &&
            board[home - 4] === rook &&
            !board[home - 1] &&
            !board[home - 2] &&
            !board[home - 3] &&
            !attacked(board, home - 1, other(turn)) &&
            !attacked(board, home - 2, other(turn))
          )
            moves.push({ from, to: home - 2 });
        }
      }
    } else {
      const dirs = kind === 'r' ? ROOK_DIRS : kind === 'b' ? BISHOP_DIRS : [...ROOK_DIRS, ...BISHOP_DIRS];
      for (const [df, dr] of dirs) {
        for (let f = file + df, r = rank + dr; onBoard(f, r); f += df, r += dr) {
          const to = r * 8 + f;
          if (!board[to]) moves.push({ from, to });
          else {
            if (colorOf(board[to]) !== turn) moves.push({ from, to });
            break;
          }
        }
      }
    }
  }
  return moves;
}

/** The position after a move (no legality check — use legalMoves for that). */
export function applyMove(state: ChessState, move: ChessMove): ChessState {
  const board = [...state.board];
  const piece = board[move.from];
  const kind = piece.toLowerCase();
  const captured = board[move.to];
  board[move.to] = move.promotion
    ? state.turn === 'w'
      ? move.promotion.toUpperCase()
      : move.promotion
    : piece;
  board[move.from] = '';
  // En passant: the taken pawn is beside the target square.
  if (kind === 'p' && move.to === state.ep && !captured) board[move.to + (state.turn === 'w' ? 8 : -8)] = '';
  // Castling moves the rook too.
  if (kind === 'k' && Math.abs(move.to - move.from) === 2) {
    if (move.to > move.from) {
      board[move.from + 1] = board[move.from + 3];
      board[move.from + 3] = '';
    } else {
      board[move.from - 1] = board[move.from - 4];
      board[move.from - 4] = '';
    }
  }
  let castling = state.castling;
  const lose = (rights: string) =>
    (castling = [...castling].filter((right) => !rights.includes(right)).join(''));
  if (piece === 'K') lose('KQ');
  if (piece === 'k') lose('kq');
  for (const square of [move.from, move.to]) {
    if (square === 63) lose('K');
    if (square === 56) lose('Q');
    if (square === 7) lose('k');
    if (square === 0) lose('q');
  }
  return {
    board,
    turn: other(state.turn),
    castling,
    ep: kind === 'p' && Math.abs(move.to - move.from) === 16 ? (move.from + move.to) / 2 : null,
    halfmove: kind === 'p' || captured ? 0 : state.halfmove + 1,
    fullmove: state.fullmove + (state.turn === 'b' ? 1 : 0),
  };
}

export function legalMoves(state: ChessState): ChessMove[] {
  return pseudoMoves(state).filter((move) => !inCheck(applyMove(state, move), state.turn));
}

/** Not enough pieces left for anyone to mate (kings alone, or with one bishop or knight). */
function insufficient(board: string[]) {
  const pieces = board.filter((piece) => piece && piece.toLowerCase() !== 'k');
  return pieces.length === 0 || (pieces.length === 1 && /[bn]/i.test(pieces[0]));
}
export type ChessOutcome = 'playing' | 'checkmate' | 'stalemate' | 'draw';
export function outcome(state: ChessState): ChessOutcome {
  if (!legalMoves(state).length) return inCheck(state) ? 'checkmate' : 'stalemate';
  if (state.halfmove >= 100 || insufficient(state.board)) return 'draw';
  return 'playing';
}
export const moveName = (move: ChessMove) =>
  `${squareName(move.from)}${squareName(move.to)}${move.promotion ?? ''}`;
/** Counts move sequences to a depth — the standard way to check a move generator. */
export function perft(state: ChessState, depth: number): number {
  if (depth === 0) return 1;
  let total = 0;
  for (const move of legalMoves(state)) total += perft(applyMove(state, move), depth - 1);
  return total;
}
export const PIECE_SYMBOLS: Record<string, string> = {
  K: '♔',
  Q: '♕',
  R: '♖',
  B: '♗',
  N: '♘',
  P: '♙',
  k: '♚',
  q: '♛',
  r: '♜',
  b: '♝',
  n: '♞',
  p: '♟',
};
