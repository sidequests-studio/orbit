import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Server as SocketServer, Socket } from 'socket.io';
import { z } from 'zod';
import type { ChatGame, Message } from '../shared/types.js';
import {
  applyMove,
  inCheck,
  legalMoves,
  moveName,
  outcome,
  parseFen,
  START_FEN,
  toFen,
  type ChessState,
} from '../shared/chess.js';
import type { NexusDatabase } from './db.js';
import {
  C4_COLUMNS,
  chainProblem,
  chainWord,
  connectFourLine,
  dropCell,
  TRIVIA,
  TRIVIA_ROUND_MS,
  TRIVIA_ROUNDS,
  triviaPoints,
  type TriviaQuestion,
} from '../shared/moreGames.js';

/**
 * 0.59 (#8): games in a chat — tic-tac-toe, chess and drawing guess. A game is a message (so it sits in the chat
 * and older apps see a line about it) plus its state here. The host checks every move. Drawing guess keeps its
 * secret word and the drawing in memory only (a restart ends a running round).
 */
type ScopeType = 'channel' | 'conversation';
type Kind = ChatGame['kind'];
type TicTacToe = Extract<ChatGame, { kind: 'tictactoe' }>;
type Chess = Extract<ChatGame, { kind: 'chess' }>;
type DrawGame = Extract<ChatGame, { kind: 'draw' }>;
type Connect4 = Extract<ChatGame, { kind: 'connect4' }>;
type WordChain = Extract<ChatGame, { kind: 'wordchain' }>;
type Trivia = Extract<ChatGame, { kind: 'trivia' }>;
/** Games with one player's turn at a time (and a clock for it). */
type Turned = TicTacToe | Chess | Connect4 | WordChain;
/** Games anyone in the chat joins (up to 8) and their starter starts. */
const GROUP_GAMES = ['draw', 'wordchain', 'trivia'] as const;
const fail = (statusCode: number, message: string): never => {
  throw Object.assign(new Error(message), { statusCode });
};
const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];
export function ticTacToeWinner(board: string[]) {
  for (const line of LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) return line;
  }
  return null;
}
export const DRAW_ROUND_MS = 80_000;
/** 0.60 bugs (#4): each turn has a countdown; when it runs out, that player loses the turn. */
export const TURN_MS = { tictactoe: 30_000, chess: 120_000, connect4: 30_000, wordchain: 20_000 } as const;
/** Turns missed in a row (nobody is playing any more) that end the game. */
export const MAX_MISSED = 4;
/** A finished game stays at the bottom of its chat this long (its result), then only in the chat. */
const RECENT_FINISH_MS = 10 * 60_000;
/** A game waiting for players stays at the bottom this long. */
const WAITING_DOCK_MS = 60 * 60_000;

/** The turn ran out: the other player's turn. In chess there's no passing while in check, so that loses. */
export function turnTimedOut(state: Turned, now: number): ChatGame {
  // 0.62 (#6): in word chain, whoever runs out of time is out; the last one in wins.
  if (state.kind === 'wordchain') {
    const late = state.alive[state.turn];
    const alive = state.alive.filter((id) => id !== late);
    if (alive.length <= 1)
      return { ...state, alive, status: 'finished', winner: alive[0] ?? null, turnEndsAt: null, timedOut: late };
    return { ...state, alive, turn: state.turn % alive.length, turnEndsAt: now + TURN_MS.wordchain, timedOut: late };
  }
  const missed = (state.missed ?? 0) + 1;
  if (state.kind === 'tictactoe' || state.kind === 'connect4') {
    const late = state.players[state.turn];
    if (missed >= MAX_MISSED) return { ...state, status: 'ended', turnEndsAt: null, missed, timedOut: late };
    return {
      ...state,
      turn: state.turn === 0 ? 1 : 0,
      turnEndsAt: now + TURN_MS[state.kind],
      missed,
      timedOut: late,
    };
  }
  const position = parseFen(state.fen);
  const late = position.turn === 'w' ? state.players[0] : state.players[1];
  const other = position.turn === 'w' ? state.players[1] : state.players[0];
  if (inCheck(position))
    return {
      ...state,
      status: 'resigned',
      winner: other,
      turnEndsAt: null,
      missed,
      timedOut: late,
      drawOffer: null,
    };
  if (missed >= MAX_MISSED)
    return { ...state, status: 'ended', turnEndsAt: null, missed, timedOut: late, drawOffer: null };
  const passed: ChessState = {
    ...position,
    turn: position.turn === 'w' ? ('b' as const) : ('w' as const),
    ep: null,
    halfmove: position.halfmove + 1,
    fullmove: position.turn === 'b' ? position.fullmove + 1 : position.fullmove,
  };
  const result = outcome(passed);
  return {
    ...state,
    fen: toFen(passed),
    check: inCheck(passed),
    status: result === 'playing' ? 'playing' : result,
    winner: null,
    turnEndsAt: result === 'playing' ? now + TURN_MS.chess : null,
    missed,
    timedOut: late,
    drawOffer: null,
  };
}
const MAX_DRAW_PLAYERS = 8;
const GAME_NAMES: Record<Kind, string> = {
  tictactoe: 'Tic-tac-toe',
  chess: 'Chess',
  draw: 'Drawing guess',
  connect4: 'Connect Four',
  wordchain: 'Word chain',
  trivia: 'Trivia',
};
export const WORDS = [
  'apple',
  'banana',
  'pizza',
  'guitar',
  'rocket',
  'castle',
  'dragon',
  'rainbow',
  'bicycle',
  'umbrella',
  'snowman',
  'volcano',
  'penguin',
  'giraffe',
  'octopus',
  'cactus',
  'lighthouse',
  'pyramid',
  'tornado',
  'robot',
  'ghost',
  'pirate',
  'mermaid',
  'unicorn',
  'dinosaur',
  'butterfly',
  'spider',
  'elephant',
  'kangaroo',
  'shark',
  'camera',
  'laptop',
  'headphones',
  'keyboard',
  'telescope',
  'microscope',
  'magnet',
  'battery',
  'lightbulb',
  'clock',
  'sandwich',
  'hamburger',
  'cupcake',
  'donut',
  'popcorn',
  'ice cream',
  'cookie',
  'cheese',
  'carrot',
  'watermelon',
  'football',
  'basketball',
  'skateboard',
  'trophy',
  'medal',
  'tent',
  'campfire',
  'mountain',
  'island',
  'bridge',
  'train',
  'airplane',
  'helicopter',
  'submarine',
  'sailboat',
  'tractor',
  'ambulance',
  'motorcycle',
  'traffic light',
  'anchor',
  'crown',
  'sword',
  'shield',
  'wizard',
  'witch',
  'vampire',
  'zombie',
  'alien',
  'astronaut',
  'planet',
  'moon',
  'sun',
  'star',
  'cloud',
  'lightning',
  'snowflake',
  'tree',
  'flower',
  'mushroom',
  'leaf',
  'house',
  'door',
  'window',
  'ladder',
  'chair',
  'bed',
  'lamp',
  'mirror',
  'toothbrush',
  'scissors',
  'glasses',
  'hat',
  'shoe',
  'sock',
  'backpack',
  'balloon',
  'kite',
  'gift',
  'candle',
  'key',
  'fish',
  'cat',
  'dog',
  'rabbit',
  'turtle',
  'snail',
  'frog',
  'owl',
  'bee',
  'whale',
];
const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/** Edit distance up to 2 (for "so close!"). */
function close(a: string, b: string) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
export const hintOf = (word: string) => word.replace(/[a-z]/gi, '_');

type Stroke = { id: string; color: string; size: number; points: [number, number][] };
type Live = {
  host: string;
  /** The chat's room, for the per-chat cap. */
  chat: string;
  word: string;
  strokes: Stroke[];
  points: number;
  timer: ReturnType<typeof setTimeout> | null;
};
// Limits that keep drawing rounds from filling the host's memory.
const MAX_LIVE_ROUNDS = 40;
// 0.81.1 (security): no more than this many quizzes, or drawing games, at once in one chat.
const MAX_LIVE_ROUNDS_PER_CHAT = 3;
const MAX_ROUND_POINTS = 20_000;

export function registerChatGames(
  app: FastifyInstance,
  database: NexusDatabase,
  io: SocketServer,
  options: {
    user: (request: FastifyRequest) => string;
    access: (userId: string, type: ScopeType, id: string) => boolean;
    /** May take part (post in the channel, not blocked in a one-to-one chat) — seeing it isn't enough. */
    mayPlay: (userId: string, type: ScopeType, id: string) => boolean;
    /** Posts the game's message the normal way (permissions, blocks …); returns its id. */
    postMessage: (userId: string, type: ScopeType, id: string, body: string) => string;
    messageChanged: (messageId: string) => void;
    name: (userId: string) => string;
    room: (type: ScopeType, id: string) => string;
    /** A message as `viewerId` sees it. */
    message: (messageId: string, viewerId: string) => Message;
  },
) {
  const sql = database.sqlite;
  const readRow = sql.prepare(
    `SELECT g.kind, g.state, m.scope_type, m.scope_id, m.deleted_at FROM chat_games g JOIN messages m ON m.id=g.message_id
     WHERE g.message_id=?`,
  );
  const insertRow = sql.prepare(
    'INSERT INTO chat_games (message_id, kind, state, updated_at) VALUES (?, ?, ?, ?)',
  );
  const updateRow = sql.prepare('UPDATE chat_games SET state=?, updated_at=? WHERE message_id=?');
  // Rounds that were running when the host stopped can't go on (their word and drawing are gone).
  for (const row of sql.prepare("SELECT message_id, state FROM chat_games WHERE kind IN ('draw', 'trivia')").all() as {
    message_id: string;
    state: string;
  }[]) {
    const state = JSON.parse(row.state) as DrawGame | Trivia;
    if (state.status === 'playing') {
      updateRow.run(
        JSON.stringify(
          state.kind === 'draw'
            ? { ...state, status: 'ended', roundEndsAt: null, drawer: null }
            : { ...state, status: 'ended', roundEndsAt: null, question: null },
        ),
        Date.now(),
        row.message_id,
      );
    }
  }
  const live = new Map<string, Live>();
  const recentGuesses = new Map<string, number[]>();
  type Row = {
    kind: Kind;
    state: string;
    scope_type: ScopeType;
    scope_id: string;
    deleted_at: number | null;
  };
  const load = (messageId: string, userId: string, acting = true) => {
    const row = readRow.get(messageId) as Row | undefined;
    if (!row || row.deleted_at !== null) fail(404, 'That game is gone.');
    if (!options.access(userId, row!.scope_type, row!.scope_id)) fail(403, 'You cannot see this chat');
    if (acting && !options.mayPlay(userId, row!.scope_type, row!.scope_id))
      fail(403, 'You cannot play in this chat.');
    return { row: row!, state: JSON.parse(row!.state) as ChatGame };
  };
  // 0.60 bugs (#4): the timer of the turn being played, per game (in memory; set again when the host starts).
  const turnTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const timeTurn = (messageId: string, state: ChatGame) => {
    clearTimeout(turnTimers.get(messageId));
    turnTimers.delete(messageId);
    if (state.kind === 'draw' || state.kind === 'trivia' || state.status !== 'playing' || !state.turnEndsAt) return;
    const timer = setTimeout(
      () => {
        turnTimers.delete(messageId);
        // A timer must never take the host down (it runs outside any request).
        try {
          const row = readRow.get(messageId) as Row | undefined;
          if (!row || row.deleted_at !== null) return;
          const now = JSON.parse(row.state) as ChatGame;
          if (now.kind === 'draw' || now.kind === 'trivia' || now.status !== 'playing' || !now.turnEndsAt) return;
          // A move came in meanwhile: wait for the new turn's end.
          if (now.turnEndsAt > Date.now() + 50) return timeTurn(messageId, now);
          save(messageId, turnTimedOut(now, Date.now()));
        } catch (error) {
          app.log.warn({ err: error, messageId }, 'chat game turn timer failed');
        }
      },
      // At most one turn ahead (a clock set back far would overflow the timer).
      Math.min(TURN_MS.chess, Math.max(0, state.turnEndsAt - Date.now())),
    );
    timer.unref?.();
    turnTimers.set(messageId, timer);
  };
  const save = (messageId: string, state: ChatGame) => {
    updateRow.run(JSON.stringify(state), Date.now(), messageId);
    timeTurn(messageId, state);
    options.messageChanged(messageId);
    return state;
  };
  // Games being played when the host stopped get a fresh turn now: the time it was off isn't anyone's turn.
  for (const row of sql
    .prepare(
      `SELECT message_id, state FROM chat_games
       WHERE kind IN ('tictactoe', 'chess', 'connect4', 'wordchain') AND json_extract(state, '$.status')='playing'`,
    )
    .all() as { message_id: string; state: string }[]) {
    const state = JSON.parse(row.state) as Turned;
    if (!state.turnEndsAt) continue;
    const fresh = { ...state, turnEndsAt: Math.max(state.turnEndsAt, Date.now() + TURN_MS[state.kind]) };
    if (fresh.turnEndsAt !== state.turnEndsAt) updateRow.run(JSON.stringify(fresh), Date.now(), row.message_id);
    timeTurn(row.message_id, fresh);
  }
  // CROSS JOIN: start from the (small) games table, not the chat's whole message history.
  const recentGames = sql.prepare(
    `SELECT g.message_id, g.state, g.updated_at FROM chat_games g CROSS JOIN messages m ON m.id=g.message_id
     WHERE m.scope_type=? AND m.scope_id=? AND m.deleted_at IS NULL AND m.thread_root_id IS NULL
     ORDER BY m.created_at DESC LIMIT 20`,
  );
  // 0.60 bugs (#4): the game shown at the bottom of a chat (so talking doesn't push it away): the newest one being
  // played or waiting for players, else one that finished in the last few minutes (its result).
  app.get('/api/games/active', async (request) => {
    const userId = options.user(request);
    const { scopeType, scopeId } = z
      .object({ scopeType: z.enum(['channel', 'conversation']), scopeId: z.string().uuid() })
      .parse(request.query);
    if (!options.access(userId, scopeType, scopeId)) fail(403, 'You cannot see this chat');
    const rows = (
      recentGames.all(scopeType, scopeId) as { message_id: string; state: string; updated_at: number }[]
    ).map((row) => ({ ...row, game: JSON.parse(row.state) as ChatGame }));
    // A game nobody joined for an hour isn't held at the bottom of the chat any more.
    const found =
      rows.find(
        (row) =>
          row.game.status === 'playing' ||
          (row.game.status === 'waiting' && row.updated_at > Date.now() - WAITING_DOCK_MS),
      ) ?? rows.find((row) => row.updated_at > Date.now() - RECENT_FINISH_MS && row.game.status !== 'ended');
    return { message: found ? options.message(found.message_id, userId) : null };
  });
  const idParams = z.object({ messageId: z.string().uuid() });

  app.post('/api/games', async (request) => {
    const userId = options.user(request);
    const body = z
      .object({
        scopeType: z.enum(['channel', 'conversation']),
        scopeId: z.string().uuid(),
        kind: z.enum(['tictactoe', 'chess', 'draw', 'connect4', 'wordchain', 'trivia']),
        opponentId: z.string().uuid().nullable().optional(),
      })
      .strict()
      .parse(request.body);
    if (body.opponentId === userId) fail(400, 'Pick someone else to play with.');
    if (body.opponentId && !options.access(body.opponentId, body.scopeType, body.scopeId))
      fail(400, 'They are not in this chat.');
    const title = GAME_NAMES[body.kind];
    const messageId = options.postMessage(
      userId,
      body.scopeType,
      body.scopeId,
      `🎮 **${title}** — ${options.name(userId).replace(/[\\`*_~|[\]<>#@]/g, '\\$&')} started a game. Open Orbit 0.59 or newer to play.`,
    );
    const opponent = (GROUP_GAMES as readonly string[]).includes(body.kind) ? null : (body.opponentId ?? null);
    const state: ChatGame =
      body.kind === 'connect4'
        ? {
            kind: 'connect4',
            players: [userId, opponent],
            board: Array(42).fill(''),
            turn: 0,
            status: opponent ? 'playing' : 'waiting',
            winner: null,
            line: null,
            turnEndsAt: opponent ? Date.now() + TURN_MS.connect4 : null,
          }
        : body.kind === 'wordchain'
          ? {
              kind: 'wordchain',
              players: [userId],
              host: userId,
              status: 'waiting',
              alive: [],
              turn: 0,
              words: [],
              turnEndsAt: null,
              winner: null,
            }
          : body.kind === 'trivia'
            ? {
                kind: 'trivia',
                players: [userId],
                host: userId,
                status: 'waiting',
                round: 0,
                rounds: 0,
                question: null,
                answered: [],
                scores: { [userId]: 0 },
                roundEndsAt: null,
                last: null,
              }
            : body.kind === 'tictactoe'
        ? {
            kind: 'tictactoe',
            players: [userId, opponent],
            board: Array(9).fill(''),
            turn: 0,
            status: opponent ? 'playing' : 'waiting',
            winner: null,
            line: null,
            turnEndsAt: opponent ? Date.now() + TURN_MS.tictactoe : null,
          }
        : body.kind === 'chess'
          ? {
              kind: 'chess',
              players: [userId, opponent],
              fen: START_FEN,
              moves: [],
              status: opponent ? 'playing' : 'waiting',
              winner: null,
              check: false,
              lastMove: null,
              turnEndsAt: opponent ? Date.now() + TURN_MS.chess : null,
            }
          : {
              kind: 'draw',
              players: [userId],
              host: userId,
              status: 'waiting',
              round: 0,
              rounds: 0,
              drawer: null,
              hint: '',
              scores: { [userId]: 0 },
              guessed: [],
              roundEndsAt: null,
              lastWord: null,
            };
    insertRow.run(messageId, body.kind, JSON.stringify(state), Date.now());
    timeTurn(messageId, state);
    options.messageChanged(messageId);
    return { messageId, game: state };
  });

  app.post('/api/games/:messageId/join', async (request) => {
    const userId = options.user(request);
    const { messageId } = idParams.parse(request.params);
    const { state } = load(messageId, userId);
    if (state.status !== 'waiting') fail(409, 'This game already started.');
    if (state.kind === 'draw' || state.kind === 'wordchain' || state.kind === 'trivia') {
      if (state.players.includes(userId)) return state;
      if (state.players.length >= MAX_DRAW_PLAYERS)
        fail(409, `${GAME_NAMES[state.kind]} takes ${MAX_DRAW_PLAYERS} players.`);
      return save(messageId, {
        ...state,
        players: [...state.players, userId],
        ...(state.kind === 'wordchain' ? {} : { scores: { ...state.scores, [userId]: 0 } }),
      } as ChatGame);
    }
    if (state.players[0] === userId) fail(400, 'You started this game — wait for someone to join.');
    if (state.players[1] && state.players[1] !== userId) fail(409, 'Someone else is playing.');
    return save(messageId, {
      ...state,
      players: [state.players[0], userId],
      status: 'playing',
      turnEndsAt: Date.now() + TURN_MS[state.kind],
    } as ChatGame);
  });

  app.post('/api/games/:messageId/move', async (request) => {
    const userId = options.user(request);
    const { messageId } = idParams.parse(request.params);
    const { state } = load(messageId, userId);
    if (state.status !== 'playing') fail(409, 'This game isn’t being played.');
    if (state.kind === 'tictactoe') {
      const { cell } = z
        .object({ cell: z.number().int().min(0).max(8) })
        .strict()
        .parse(request.body);
      if (state.players[state.turn] !== userId) fail(409, 'It’s not your turn.');
      if (state.board[cell]) fail(409, 'That square is taken.');
      const board = [...state.board];
      board[cell] = state.turn === 0 ? 'X' : 'O';
      const line = ticTacToeWinner(board);
      const next: TicTacToe = {
        ...state,
        board,
        turn: state.turn === 0 ? 1 : 0,
        line,
        winner: line ? userId : null,
        status: line ? 'won' : board.every(Boolean) ? 'draw' : 'playing',
        turnEndsAt: line || board.every(Boolean) ? null : Date.now() + TURN_MS.tictactoe,
        missed: 0,
        timedOut: null,
      };
      return save(messageId, next);
    }
    if (state.kind === 'chess') {
      const move = z
        .object({
          from: z.number().int().min(0).max(63),
          to: z.number().int().min(0).max(63),
          promotion: z.enum(['q', 'r', 'b', 'n']).optional(),
        })
        .strict()
        .parse(request.body);
      const position = parseFen(state.fen);
      const mover = position.turn === 'w' ? state.players[0] : state.players[1];
      if (mover !== userId) fail(409, 'It’s not your turn.');
      const legal = legalMoves(position).filter((entry) => entry.from === move.from && entry.to === move.to);
      const chosen =
        legal.find((entry) => (entry.promotion ?? null) === (move.promotion ?? null)) ??
        (legal.length && !move.promotion ? legal.find((entry) => entry.promotion === 'q') : undefined);
      if (!chosen) fail(409, 'That move isn’t allowed.');
      const after = applyMove(position, chosen!);
      const result = outcome(after);
      const next: Chess = {
        ...(state as Chess),
        fen: toFen(after),
        moves: [...state.moves, moveName(chosen!)],
        lastMove: [chosen!.from, chosen!.to],
        check: inCheck(after),
        status: result === 'playing' ? 'playing' : result,
        winner: result === 'checkmate' ? userId : null,
        drawOffer: null,
        turnEndsAt: result === 'playing' ? Date.now() + TURN_MS.chess : null,
        missed: 0,
        timedOut: null,
      };
      return save(messageId, next);
    }
    if (state.kind === 'connect4') {
      const { column } = z
        .object({ column: z.number().int().min(0).max(C4_COLUMNS - 1) })
        .strict()
        .parse(request.body);
      if (state.players[state.turn] !== userId) fail(409, 'It’s not your turn.');
      const cell = dropCell(state.board, column);
      if (cell < 0) fail(409, 'That column is full.');
      const board = [...state.board];
      board[cell] = state.turn === 0 ? 'R' : 'Y';
      const line = connectFourLine(board, cell);
      const full = board.every(Boolean);
      return save(messageId, {
        ...state,
        board,
        turn: state.turn === 0 ? 1 : 0,
        line,
        winner: line ? userId : null,
        status: line ? 'won' : full ? 'draw' : 'playing',
        turnEndsAt: line || full ? null : Date.now() + TURN_MS.connect4,
        missed: 0,
        timedOut: null,
      });
    }
    if (state.kind === 'wordchain') {
      const { word } = z.object({ word: z.string().max(60) }).strict().parse(request.body);
      if (state.alive[state.turn] !== userId) fail(409, 'It’s not your turn.');
      const used = state.words.map((entry) => entry.word);
      const problem = chainProblem(used, word);
      if (problem) fail(409, problem);
      return save(messageId, {
        ...state,
        words: [...state.words, { userId, word: chainWord(word) }].slice(-200),
        turn: (state.turn + 1) % state.alive.length,
        turnEndsAt: Date.now() + TURN_MS.wordchain,
        timedOut: null,
      });
    }
    if (state.kind === 'trivia') {
      const { choice } = z.object({ choice: z.number().int().min(0).max(3) }).strict().parse(request.body);
      const entry = quizzes.get(messageId);
      if (!entry || !state.players.includes(userId)) fail(409, 'You’re not playing this one.');
      if (entry!.answers.has(userId)) fail(409, 'You already answered.');
      entry!.answers.set(userId, { choice, at: Date.now() });
      const next = save(messageId, { ...state, answered: [...state.answered, userId] }) as Trivia;
      // Everyone answered: no need to wait for the clock.
      return next.answered.length >= next.players.length ? endQuestion(messageId, next) : next;
    }
    return fail(400, 'Drawing guess is played by drawing and guessing.');
  });

  app.post('/api/games/:messageId/resign', async (request) => {
    const userId = options.user(request);
    const { messageId } = idParams.parse(request.params);
    // Giving up is always allowed, so a block or a mute never leaves a game stuck.
    const { state } = load(messageId, userId, false);
    if (state.kind === 'draw' || state.kind === 'wordchain' || state.kind === 'trivia') {
      if (state.host !== userId) fail(403, 'Only whoever started it can end it.');
      if (state.status === 'finished' || state.status === 'ended') return state;
      if (state.kind === 'draw') return endDraw(messageId, state, 'ended');
      if (state.kind === 'trivia') return endQuiz(messageId, state, 'ended');
      return save(messageId, { ...state, status: 'ended', turnEndsAt: null });
    }
    if (!state.players.includes(userId)) fail(403, 'You’re not playing.');
    if (state.status === 'waiting') return save(messageId, { ...state, status: 'ended' } as ChatGame);
    if (state.status !== 'playing') fail(409, 'This game is over.');
    const winner = state.players[0] === userId ? state.players[1] : state.players[0];
    if (state.kind === 'chess')
      return save(messageId, {
        ...state,
        status: 'resigned',
        winner,
        drawOffer: null,
        turnEndsAt: null,
        timedOut: null,
      } as Chess);
    return save(messageId, { ...state, status: 'won', winner, line: null, turnEndsAt: null, timedOut: null });
  });

  app.post('/api/games/:messageId/draw-offer', async (request) => {
    const userId = options.user(request);
    const { messageId } = idParams.parse(request.params);
    const { action } = z
      .object({ action: z.enum(['offer', 'accept', 'decline']) })
      .strict()
      .parse(request.body);
    const { state } = load(messageId, userId);
    if (state.kind !== 'chess') fail(400, 'Only chess has draw offers.');
    const chess = state as Chess;
    if (!chess.players.includes(userId) || chess.status !== 'playing') fail(409, 'You can’t do that now.');
    if (action === 'offer') return save(messageId, { ...chess, drawOffer: userId });
    if (!chess.drawOffer || chess.drawOffer === userId)
      fail(409, 'There’s no draw offer from the other player.');
    if (action === 'decline') return save(messageId, { ...chess, drawOffer: null });
    return save(messageId, { ...chess, status: 'draw', drawOffer: null, turnEndsAt: null });
  });

  // Drawing guess: the host starts; everyone draws once, in turn.
  const room = (row: Row) => options.room(row.scope_type, row.scope_id);
  const startRound = (messageId: string, state: DrawGame, round: number): DrawGame => {
    const drawer = state.players[round - 1];
    const word = WORDS[randomInt(WORDS.length)];
    const current = live.get(messageId);
    if (current?.timer) clearTimeout(current.timer);
    const entry: Live = {
      host: state.host,
      chat: room(readRow.get(messageId) as Row),
      word,
      strokes: [],
      points: 0,
      timer: null,
    };
    live.set(messageId, entry);
    entry.timer = setTimeout(() => {
      const row = readRow.get(messageId) as Row | undefined;
      if (!row || row.deleted_at !== null) return live.delete(messageId);
      endRound(messageId, JSON.parse(row.state) as DrawGame);
    }, DRAW_ROUND_MS);
    entry.timer.unref?.();
    const next: DrawGame = {
      ...state,
      status: 'playing',
      round,
      drawer,
      hint: hintOf(word),
      guessed: [],
      roundEndsAt: Date.now() + DRAW_ROUND_MS,
    };
    save(messageId, next);
    const row = readRow.get(messageId) as Row;
    io.to(room(row)).emit('game:clear', { messageId });
    io.to(`user:${drawer}`).emit('game:word', { messageId, word });
    return next;
  };
  const endDraw = (messageId: string, state: DrawGame, status: 'finished' | 'ended') => {
    const entry = live.get(messageId);
    if (entry?.timer) clearTimeout(entry.timer);
    live.delete(messageId);
    return save(messageId, {
      ...state,
      status,
      drawer: null,
      roundEndsAt: null,
      hint: '',
      lastWord: entry?.word ?? state.lastWord,
    });
  };
  const endRound = (messageId: string, state: DrawGame) => {
    if (state.status !== 'playing') return state;
    const word = live.get(messageId)?.word ?? null;
    if (state.round >= state.rounds) return endDraw(messageId, { ...state, lastWord: word }, 'finished');
    return startRound(messageId, { ...state, lastWord: word }, state.round + 1);
  };
  // 0.62 (#6): trivia — each question for 15 s (or until everyone answered); answers stay here until it ends.
  const quizzes = new Map<
    string,
    {
      host: string;
      chat: string;
      questions: TriviaQuestion[];
      answers: Map<string, { choice: number; at: number }>;
      timer: ReturnType<typeof setTimeout> | null;
    }
  >();
  const askQuestion = (messageId: string, state: Trivia, round: number): Trivia => {
    const entry = quizzes.get(messageId);
    if (!entry) return state;
    if (entry.timer) clearTimeout(entry.timer);
    entry.answers = new Map();
    const question = entry.questions[round - 1];
    entry.timer = setTimeout(() => {
      try {
        const row = readRow.get(messageId) as Row | undefined;
        if (!row || row.deleted_at !== null) return quizzes.delete(messageId);
        endQuestion(messageId, JSON.parse(row.state) as Trivia);
      } catch (error) {
        app.log.warn({ err: error, messageId }, 'trivia timer failed');
      }
    }, TRIVIA_ROUND_MS);
    entry.timer.unref?.();
    return save(messageId, {
      ...state,
      status: 'playing',
      round,
      question: { text: question.text, choices: [...question.choices] },
      answered: [],
      roundEndsAt: Date.now() + TRIVIA_ROUND_MS,
    }) as Trivia;
  };
  const endQuiz = (messageId: string, state: Trivia, status: 'finished' | 'ended') => {
    const entry = quizzes.get(messageId);
    if (entry?.timer) clearTimeout(entry.timer);
    quizzes.delete(messageId);
    return save(messageId, { ...state, status, question: null, answered: [], roundEndsAt: null });
  };
  const endQuestion = (messageId: string, state: Trivia) => {
    const entry = quizzes.get(messageId);
    if (state.status !== 'playing' || !entry) return state;
    const question = entry.questions[state.round - 1];
    const scores = { ...state.scores };
    const right: string[] = [];
    for (const [userId, { choice, at }] of entry.answers)
      if (choice === question.answer) {
        right.push(userId);
        scores[userId] = (scores[userId] ?? 0) + triviaPoints((state.roundEndsAt ?? at) - at);
      }
    const after: Trivia = {
      ...state,
      scores,
      last: { text: question.text, answer: question.choices[question.answer], right },
    };
    if (state.round >= state.rounds) return endQuiz(messageId, after, 'finished');
    return askQuestion(messageId, after, state.round + 1);
  };
  // 0.81.1 (security): one running quiz (or drawing game) per host and a few per chat, before the shared cap, so one
  // or two accounts can't take every place on the server and lock everyone else out.
  const ensurePlace = (
    running: Iterable<{ host: string; chat: string }>,
    userId: string,
    chat: string,
    one: string,
    many: string,
  ) => {
    const entries = [...running];
    if (entries.some((entry) => entry.host === userId)) fail(409, `You already have a ${one} running.`);
    if (entries.filter((entry) => entry.chat === chat).length >= MAX_LIVE_ROUNDS_PER_CHAT)
      fail(429, `This chat already has ${MAX_LIVE_ROUNDS_PER_CHAT} ${many} running — wait for one to end.`);
    if (entries.length >= MAX_LIVE_ROUNDS) fail(429, `Too many ${many} are running — try again in a minute.`);
  };
  app.post('/api/games/:messageId/start', async (request) => {
    const userId = options.user(request);
    const { messageId } = idParams.parse(request.params);
    const { row, state } = load(messageId, userId);
    if (state.kind !== 'draw' && state.kind !== 'wordchain' && state.kind !== 'trivia')
      fail(400, 'This game starts when someone joins.');
    const group = state as DrawGame | WordChain | Trivia;
    if (group.host !== userId) fail(403, 'Only whoever started it can start the game.');
    if (group.status !== 'waiting') fail(409, 'It already started.');
    if (group.players.length < 2) fail(409, 'Wait for at least one more player.');
    if (group.kind === 'wordchain')
      return save(messageId, {
        ...group,
        status: 'playing',
        alive: [...group.players],
        turn: 0,
        turnEndsAt: Date.now() + TURN_MS.wordchain,
      });
    if (group.kind === 'trivia') {
      ensurePlace(quizzes.values(), userId, room(row), 'quiz', 'quizzes');
      const pool = [...TRIVIA];
      const questions = Array.from({ length: TRIVIA_ROUNDS }, () => pool.splice(randomInt(pool.length), 1)[0]);
      quizzes.set(messageId, { host: group.host, chat: room(row), questions, answers: new Map(), timer: null });
      return askQuestion(messageId, { ...group, rounds: questions.length }, 1);
    }
    const game = group;
    ensurePlace(live.values(), userId, room(row), 'drawing game', 'drawing games');
    return startRound(messageId, { ...game, rounds: game.players.length }, 1);
  });

  return {
    /** The game in a message, for everyone who can see it. */
    state(messageId: string): ChatGame | undefined {
      const row = readRow.get(messageId) as Row | undefined;
      if (!row) return undefined;
      return JSON.parse(row.state) as ChatGame;
    },
    attach(socket: Socket, userId: string) {
      const drawable = (raw: unknown, acting = true) => {
        const parsed = z.object({ messageId: z.string().uuid() }).passthrough().safeParse(raw);
        if (!parsed.success) return null;
        const row = readRow.get(parsed.data.messageId) as Row | undefined;
        if (!row || row.deleted_at !== null || row.kind !== 'draw') return null;
        if (!options.access(userId, row.scope_type, row.scope_id)) return null;
        if (acting && !options.mayPlay(userId, row.scope_type, row.scope_id)) return null;
        return { row, state: JSON.parse(row.state) as DrawGame, messageId: parsed.data.messageId };
      };
      socket.on('game:stroke', (raw: unknown) => {
        const found = drawable(raw);
        if (!found || found.state.status !== 'playing' || found.state.drawer !== userId) return;
        const parsed = z
          .object({
            messageId: z.string(),
            stroke: z
              .object({
                id: z.string().regex(/^[A-Za-z0-9_-]{4,40}$/),
                color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
                size: z.number().min(1).max(30),
                points: z
                  .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
                  .min(1)
                  .max(200),
              })
              .strict(),
          })
          .strict()
          .safeParse(raw);
        const entry = live.get(found.messageId);
        if (!parsed.success || !entry || entry.points > MAX_ROUND_POINTS || entry.strokes.length > 4000)
          return;
        const existing = entry.strokes.find((stroke) => stroke.id === parsed.data.stroke.id);
        if (existing) existing.points.push(...parsed.data.stroke.points);
        else entry.strokes.push({ ...parsed.data.stroke, points: [...parsed.data.stroke.points] });
        entry.points += parsed.data.stroke.points.length;
        socket
          .to(room(found.row))
          .emit('game:stroke', { messageId: found.messageId, stroke: parsed.data.stroke });
      });
      socket.on('game:clear-drawing', (raw: unknown) => {
        const found = drawable(raw);
        if (!found || found.state.drawer !== userId) return;
        const entry = live.get(found.messageId);
        if (entry) entry.strokes = [];
        io.to(room(found.row)).emit('game:clear', { messageId: found.messageId });
      });
      // Opening the game (or coming back): the drawing so far, and the word if you're drawing.
      socket.on('game:sync', (raw: unknown, ack?: (value: unknown) => void) => {
        const found = drawable(raw, false);
        const entry = found && live.get(found.messageId);
        if (typeof ack !== 'function') return;
        if (!found || !entry) return ack({ strokes: [] });
        ack({
          strokes: entry.strokes,
          ...(found.state.drawer === userId && found.state.status === 'playing' ? { word: entry.word } : {}),
        });
      });
      socket.on('game:guess', (raw: unknown, ack?: (value: unknown) => void) => {
        const reply = (value: unknown) => typeof ack === 'function' && ack(value);
        const found = drawable(raw);
        const text = z
          .object({ messageId: z.string(), text: z.string().trim().min(1).max(60) })
          .safeParse(raw);
        if (!found || !text.success) return reply({ ok: false });
        const { state, messageId, row } = found;
        const entry = live.get(messageId);
        if (state.status !== 'playing' || !entry) return reply({ ok: false, error: 'No round is running.' });
        if (!state.players.includes(userId)) return reply({ ok: false, error: 'Only players guess.' });
        if (state.drawer === userId) return reply({ ok: false, error: 'You’re drawing!' });
        if (state.guessed.includes(userId)) return reply({ ok: false, error: 'You already got it.' });
        // Up to 4 guesses in 2 seconds each (everyone sees them).
        const now = Date.now();
        const recent = (recentGuesses.get(userId) ?? []).filter((at) => now - at < 2000);
        if (recent.length >= 4) return reply({ ok: false, error: 'Not so fast!' });
        recentGuesses.set(userId, [...recent, now]);
        if (recentGuesses.size > 10_000) recentGuesses.delete(recentGuesses.keys().next().value!);
        const guess = normalize(text.data.text);
        const word = normalize(entry.word);
        if (guess === word) {
          const place = state.guessed.length;
          const scores = { ...state.scores };
          scores[userId] = (scores[userId] ?? 0) + Math.max(20, 100 - place * 20);
          if (state.drawer) scores[state.drawer] = (scores[state.drawer] ?? 0) + 25;
          const next = save(messageId, { ...state, guessed: [...state.guessed, userId], scores }) as DrawGame;
          io.to(room(row)).emit('game:guessed', { messageId, userId });
          if (next.guessed.length >= next.players.length - 1) endRound(messageId, next);
          return reply({ ok: true, correct: true });
        }
        // A near miss is only for you; other guesses everyone sees (as long as they don't give the word away).
        if (close(guess, word)) return reply({ ok: true, close: true });
        io.to(room(row)).emit('game:chat', { messageId, userId, text: text.data.text.slice(0, 60) });
        return reply({ ok: true });
      });
    },
    close() {
      for (const entry of live.values()) if (entry.timer) clearTimeout(entry.timer);
      live.clear();
      for (const timer of turnTimers.values()) clearTimeout(timer);
      turnTimers.clear();
    },
  };
}
