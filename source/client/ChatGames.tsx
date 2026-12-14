// 0.59 (#8): games in a chat — tic-tac-toe, chess and drawing guess. Each is a message with a live card; the host
// checks every move.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import {
  Brain,
  Brush,
  ChevronDown,
  CircleDot,
  Link2,
  ChevronUp,
  Crown,
  Eraser,
  Flag,
  Gamepad2,
  Grid3x3,
  Handshake,
  Maximize2,
  Minimize2,
  Palette,
  Swords,
  Timer,
  Users,
  X,
} from 'lucide-react';
import type { ChatGame, Message, User } from '../shared/types';
import { legalMoves, parseFen, PIECE_SYMBOLS, squareName, type ChessMove } from '../shared/chess';
import { C4_COLUMNS, dropCell } from '../shared/moreGames';
import { api, post } from './api';
import { playNotes, type Note } from './callSounds';
import { useLiveSocket } from './liveSocket';
import { readMediaPreferences } from './mediaPreferences';
import { readNotificationSounds } from './notificationSounds';
import { Avatar } from './ui/Avatar';
import { Button } from './ui/button';
import { IconButton } from './ui/IconButton';
import { Modal } from './ui/Modal';
import { Select } from './pickers';

const notify = (text: string) => window.dispatchEvent(new CustomEvent('nexus:notify', { detail: text }));
type Scope = { type: 'channel' | 'conversation'; id: string };
const nameOf = (users: User[], id: string | null | undefined) =>
  (id && users.find((user) => user.id === id)?.displayName) || 'Someone';

/** Games anyone in the chat joins; whoever made it starts it. */
const groupGame = (kind: ChatGame['kind']) => kind === 'draw' || kind === 'wordchain' || kind === 'trivia';

/** + → Play a game: which game, and against whom. */
export function NewGameDialog({
  scope,
  me,
  people,
  directOpponent,
  open,
  onClose,
}: {
  scope: Scope;
  me: User;
  /** Who you can pick (the chat's members). */
  people: User[];
  /** In a one-to-one chat: the other person, always the opponent. */
  directOpponent: User | null;
  open: boolean;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<ChatGame['kind']>('tictactoe');
  const [opponent, setOpponent] = useState<string>('');
  const [busy, setBusy] = useState(false);
  async function start() {
    setBusy(true);
    try {
      await post('/games', {
        scopeType: scope.type,
        scopeId: scope.id,
        kind,
        opponentId: groupGame(kind) ? null : (directOpponent?.id ?? (opponent || null)),
      });
      onClose();
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not start the game');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Play a game"
      className="new-game-dialog"
    >
      <div className="modal-form">
        <div className="game-choices">
          {(
            [
              ['tictactoe', Grid3x3, 'Tic-tac-toe', 'Two players, three in a row.'],
              ['chess', Swords, 'Chess', 'Two players, full rules — the server checks every move.'],
              [
                'draw',
                Brush,
                'Drawing guess',
                'Up to 8 players take turns drawing a word; the others guess.',
              ],
              ['connect4', CircleDot, 'Connect Four', 'Two players, four in a row.'],
              ['wordchain', Link2, 'Word chain', 'Up to 8: each word starts with the last letter of the one before.'],
              ['trivia', Brain, 'Trivia', 'Up to 8: eight questions, quick right answers score most.'],
            ] as const
          ).map(([value, Icon, label, help]) => (
            <button
              key={value}
              type="button"
              className="game-choice"
              data-active={kind === value || undefined}
              onClick={() => setKind(value)}
            >
              <Icon size={20} aria-hidden="true" />
              <span>
                <strong>{label}</strong>
                <small>{help}</small>
              </span>
            </button>
          ))}
        </div>
        {!groupGame(kind) &&
          (directOpponent ? (
            <p className="settings-help">You’ll play against {directOpponent.displayName}.</p>
          ) : (
            <label className="field">
              <span>OPPONENT</span>
              <Select value={opponent} onChange={(event) => setOpponent(event.target.value)}>
                <option value="">Anyone here (first to join plays)</option>
                {people
                  .filter((person) => person.id !== me.id)
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.displayName}
                    </option>
                  ))}
              </Select>
            </label>
          ))}
        <Button className="primary-button" disabled={busy} onClick={() => void start()}>
          <Gamepad2 size={16} /> {busy ? 'Starting…' : 'Start'}
        </Button>
      </div>
    </Modal>
  );
}

/** Calls a game action; the card shows the host's answer at once (the live update follows). */
function useGameAction(message: Message) {
  const [shown, setShown] = useState<ChatGame | null>(null);
  const key = JSON.stringify(message.game ?? null);
  useEffect(() => setShown(null), [key]);
  const act = async (path: string, body: object = {}) => {
    try {
      const result = await post<ChatGame | { game: ChatGame }>(`/games/${message.id}/${path}`, body);
      setShown('kind' in result ? result : result.game);
      return true;
    } catch (error) {
      notify(error instanceof Error ? error.message : 'That didn’t work');
      return false;
    }
  };
  return { game: shown ?? message.game!, act };
}

// ── 0.60 bugs (#4): every game sits at the bottom of its chat (talking doesn't push it away), with a clock for
// the turn, sounds, a little motion and a full-screen button. ──

/** The game shown at the bottom of the chat: its card in the chat is then one short line. */
const useDockedGame = create<{ id: string | null }>(() => ({ id: null }));
const GAME_TITLES: Record<ChatGame['kind'], string> = {
  tictactoe: 'Tic-tac-toe',
  chess: 'Chess',
  draw: 'Drawing guess',
  connect4: 'Connect Four',
  wordchain: 'Word chain',
  trivia: 'Trivia',
};
const reducedMotion = () =>
  !!document.querySelector('.app-shell.reduce-motion') ||
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export type GameSound = 'move' | 'turn' | 'join' | 'win' | 'lose' | 'draw' | 'tick';
const GAME_SOUNDS: Record<GameSound, Note[]> = {
  move: [{ at: 0, from: 540, to: 420, length: 0.07, wave: 'triangle' }],
  turn: [
    { at: 0, from: 660, length: 0.09 },
    { at: 0.1, from: 880, length: 0.13 },
  ],
  join: [
    { at: 0, from: 440, length: 0.08, wave: 'triangle' },
    { at: 0.09, from: 660, length: 0.11, wave: 'triangle' },
  ],
  win: [
    { at: 0, from: 523.25, length: 0.12, wave: 'triangle' },
    { at: 0.11, from: 659.25, length: 0.12, wave: 'triangle' },
    { at: 0.22, from: 783.99, length: 0.12, wave: 'triangle' },
    { at: 0.33, from: 1046.5, length: 0.32, wave: 'triangle' },
  ],
  lose: [
    { at: 0, from: 440, to: 349.23, length: 0.22, wave: 'triangle' },
    { at: 0.22, from: 349.23, to: 261.63, length: 0.34, wave: 'triangle', level: 0.8 },
  ],
  draw: [
    { at: 0, from: 587.33, length: 0.14 },
    { at: 0.16, from: 587.33, length: 0.18 },
  ],
  tick: [{ at: 0, from: 1100, length: 0.035, wave: 'square', level: 0.3 }],
};
/** Game sounds follow your notification volume (0 = none) and play on your chosen speakers. */
function playGameSound(userId: string, sound: GameSound) {
  playNotes(GAME_SOUNDS[sound], {
    speakerId: readMediaPreferences(userId).speakerId,
    volume: readNotificationSounds(userId).volume,
    peak: 0.24,
  });
}
const whoseTurn = (game: ChatGame) =>
  game.kind === 'tictactoe' || game.kind === 'connect4'
    ? game.players[game.turn]
    : game.kind === 'chess'
      ? parseFen(game.fen).turn === 'w'
        ? game.players[0]
        : game.players[1]
      : game.kind === 'wordchain'
        ? (game.alive[game.turn] ?? null)
        : game.kind === 'draw'
          ? game.drawer
          : null;
const isLive = (game: ChatGame) => game.status === 'waiting' || game.status === 'playing';
/** Who won (scored games: the one top scorer, none on a tie). */
const winnerOf = (game: ChatGame) =>
  game.kind === 'draw' || game.kind === 'trivia' ? topScorer(game) : game.winner;
/** Drawing guess and trivia: the one top scorer (none on a tie). */
function topScorer(game: Extract<ChatGame, { kind: 'draw' | 'trivia' }>) {
  const ranked = [...game.players].sort((a, b) => (game.scores[b] ?? 0) - (game.scores[a] ?? 0));
  const [first, second] = ranked;
  return first && (game.scores[first] ?? 0) > (second ? (game.scores[second] ?? 0) : -1) ? first : null;
}
/** The sound for a change in a game, as `meId` sees it (null: nothing worth a sound). */
export function gameSound(before: ChatGame, after: ChatGame, meId: string): GameSound | null {
  if (before.kind !== after.kind) return null;
  if (isLive(before) && !isLive(after)) {
    if (after.status === 'ended') return null;
    const winner = winnerOf(after);
    if (!winner) return 'draw';
    if (winner === meId) return 'win';
    return (after.players as (string | null)[]).includes(meId) ? 'lose' : 'move';
  }
  if (before.status === 'waiting' && after.status === 'playing') return 'join';
  if (after.status !== 'playing') return null;
  const changed =
    after.kind === 'tictactoe' || after.kind === 'connect4'
      ? (before.kind === 'tictactoe' || before.kind === 'connect4') &&
        (after.board.join() !== before.board.join() || after.turn !== before.turn)
      : after.kind === 'chess'
        ? before.kind === 'chess' && after.fen !== before.fen
        : after.kind === 'wordchain'
          ? before.kind === 'wordchain' && (after.words.length !== before.words.length || after.turn !== before.turn)
          : after.kind === 'trivia'
            ? before.kind === 'trivia' && after.round !== before.round
            : before.kind === 'draw' &&
              (after.round !== before.round || after.guessed.length !== before.guessed.length);
  if (!changed) return null;
  return whoseTurn(after) === meId && whoseTurn(before) !== meId ? 'turn' : 'move';
}
function useGameSounds(game: ChatGame | undefined, meId: string, enabled: boolean) {
  const before = useRef(game);
  useEffect(() => {
    const previous = before.current;
    before.current = game;
    if (!enabled || !previous || !game || previous === game) return;
    const sound = gameSound(previous, game, meId);
    if (sound) playGameSound(meId, sound);
  }, [game, meId, enabled]);
}

/** The time left of a turn (or a drawing round), ticking in its last five seconds when it's yours. */
function TurnClock({
  endsAt,
  mine,
  meId,
  sounds,
}: {
  endsAt?: number | null;
  mine: boolean;
  meId: string;
  sounds: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!endsAt) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [endsAt]);
  const left = endsAt ? Math.max(0, Math.ceil((endsAt - now) / 1000)) : null;
  const ticked = useRef<number | null>(null);
  useEffect(() => {
    if (!sounds || !mine || left === null || left <= 0 || left > 5 || ticked.current === left) return;
    ticked.current = left;
    playGameSound(meId, 'tick');
  }, [sounds, mine, left, meId]);
  if (left === null) return null;
  return (
    <span
      className="game-clock"
      role="timer"
      data-mine={mine || undefined}
      data-low={left <= 10 || undefined}
      aria-label={`${left} seconds left${mine ? ' for your turn' : ''}`}
    >
      <Timer size={13} aria-hidden="true" />
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
    </span>
  );
}
/** "Bob ran out of time — your turn". */
const turnLine = (
  users: User[],
  myTurn: boolean,
  turnId: string | null | undefined,
  timedOut?: string | null,
) =>
  timedOut
    ? `${nameOf(users, timedOut)} ran out of time — ${myTurn ? 'your turn' : `${nameOf(users, turnId)}’s turn`}`
    : myTurn
      ? 'Your turn'
      : `${nameOf(users, turnId)}’s turn`;
const resultOf = (game: ChatGame, meId: string) => {
  if (isLive(game) || game.status === 'ended') return undefined;
  const winner = winnerOf(game);
  return winner === meId
    ? 'win'
    : winner && (game.players as (string | null)[]).includes(meId)
      ? 'lose'
      : 'over';
};

export function GameCard({
  message,
  me,
  users,
  inDock = false,
  compact = false,
  tools,
}: {
  message: Message;
  me: User;
  users: User[];
  /** The card at the bottom of the chat. */
  inDock?: boolean;
  /** Made small: no board, just who, what and the buttons. */
  compact?: boolean;
  tools?: ReactNode;
}) {
  const { game, act } = useGameAction(message);
  const docked = useDockedGame((state) => state.id === message.id);
  // One card plays the sounds: the one at the bottom when there is one.
  useGameSounds(game, me.id, inDock || !docked);
  if (!game) return null;
  if (docked && !inDock)
    return (
      <section className="game-card game-card-docked" aria-label={GAME_TITLES[game.kind]}>
        <Gamepad2 size={15} aria-hidden="true" /> <strong>{GAME_TITLES[game.kind]}</strong>
        <span>is at the bottom of the chat</span>
      </section>
    );
  const card = { me, users, act, compact, tools, sounds: inDock || !docked };
  if (game.kind === 'tictactoe') return <TicTacToeCard game={game} {...card} />;
  if (game.kind === 'chess') return <ChessCard game={game} {...card} />;
  if (game.kind === 'connect4') return <ConnectFourCard game={game} {...card} />;
  if (game.kind === 'wordchain') return <WordChainCard game={game} {...card} />;
  if (game.kind === 'trivia') return <TriviaCard game={game} {...card} />;
  return <DrawGuessCard game={game} message={message} {...card} />;
}
type Act = (path: string, body?: object) => Promise<boolean>;
type CardProps<K extends ChatGame['kind']> = {
  game: Extract<ChatGame, { kind: K }>;
  me: User;
  users: User[];
  act: Act;
  compact: boolean;
  tools?: ReactNode;
  sounds: boolean;
};

/** The game being played (or just finished) in this chat, at the bottom above the message box. */
export function GameDock({
  scope,
  me,
  users,
  enabled,
}: {
  scope: Scope;
  me: User;
  users: User[];
  enabled: boolean;
}) {
  const query = useQuery({
    queryKey: ['active-game', scope.type, scope.id],
    queryFn: () =>
      api<{ message: Message | null }>(
        `/games/active?scopeType=${scope.type}&scopeId=${encodeURIComponent(scope.id)}`,
      ),
    enabled,
    retry: false,
  });
  // A finished game you closed stays closed; "small" hides the board.
  const [closed, setClosed] = useState<string | null>(null);
  const [small, setSmall] = useState(false);
  const [full, setFull] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const message = enabled ? query.data?.message : null;
  const shown = message?.game && message.id !== closed ? message : null;
  useEffect(() => {
    useDockedGame.setState({ id: shown?.id ?? null });
  }, [shown?.id]);
  useEffect(() => () => useDockedGame.setState({ id: null }), []);
  useEffect(() => {
    const change = () => setFull(!!box.current && document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  if (!shown?.game) return null;
  const tools = (
    <span className="game-tools">
      <IconButton
        title={full ? 'Leave full screen' : 'Full screen'}
        onClick={() =>
          full
            ? void document.exitFullscreen().catch(() => undefined)
            : void box.current?.requestFullscreen().catch(() => undefined)
        }
      >
        {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
      </IconButton>
      {!full && (
        <IconButton title={small ? 'Show the game' : 'Make it small'} onClick={() => setSmall(!small)}>
          {small ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </IconButton>
      )}
      {!full && !isLive(shown.game) && (
        <IconButton title="Close" onClick={() => setClosed(shown.id)}>
          <X size={15} />
        </IconButton>
      )}
    </span>
  );
  return (
    <div ref={box} className="game-dock" data-full={full || undefined}>
      <GameCard message={shown} me={me} users={users} inDock compact={small && !full} tools={tools} />
    </div>
  );
}

/**
 * The drawing-guess game open in a window. It lives with the chat, not in the game's message: the message list
 * drops rows that scroll far away, and the window must stay open while new messages arrive.
 */
const useOpenDrawGame = create<{ id: string | null; setId: (id: string | null) => void }>((set) => ({
  id: null,
  setId: (id) => set({ id }),
}));
export function OpenDrawGame({ messages, me, users }: { messages: Message[]; me: User; users: User[] }) {
  const { id, setId } = useOpenDrawGame();
  const message = id ? messages.find((entry) => entry.id === id) : undefined;
  const game = message?.game;
  const showing = !!message && game?.kind === 'draw' && game.status === 'playing';
  // Another chat, or the round is over: nothing stays open for later.
  useEffect(() => {
    if (id && !showing) setId(null);
  }, [id, showing, setId]);
  if (!showing || game?.kind !== 'draw') return null;
  return (
    <DrawGuessRoom game={game} messageId={message.id} me={me} users={users} onClose={() => setId(null)} />
  );
}

function Players({ ids, users, labels }: { ids: (string | null)[]; users: User[]; labels: string[] }) {
  return (
    <span className="game-players">
      {ids.map((id, index) => {
        const user = users.find((entry) => entry.id === id);
        return (
          <span key={index} className="game-player">
            {user ? <Avatar user={user} size="small" /> : <span className="game-player-empty" />}
            {user?.displayName ?? 'Waiting…'} <small>{labels[index]}</small>
          </span>
        );
      })}
    </span>
  );
}

function TicTacToeCard({ game, me, users, act, compact, tools, sounds }: CardProps<'tictactoe'>) {
  const myTurn = game.status === 'playing' && game.players[game.turn] === me.id;
  const playing = game.players.includes(me.id);
  // The newest mark pops in. It stays marked until the board changes again (the refresh that follows a move
  // mustn't cut its animation short).
  const boards = useRef({ shown: game.board.join(), before: game.board });
  if (boards.current.shown !== game.board.join())
    boards.current = { shown: game.board.join(), before: boards.current.shown.split(',') };
  const status =
    game.status === 'waiting'
      ? 'Waiting for someone to join'
      : game.status === 'won'
        ? `${nameOf(users, game.winner)} won${game.line ? '' : ' (the other player gave up)'}`
        : game.status === 'draw'
          ? 'A draw'
          : game.status === 'ended'
            ? (game.missed ?? 0) >= 4
              ? 'Ended — nobody played'
              : 'Called off'
            : turnLine(users, myTurn, game.players[game.turn], game.timedOut);
  return (
    <section className="game-card" aria-label="Tic-tac-toe" data-result={resultOf(game, me.id)}>
      <header>
        <Grid3x3 size={16} aria-hidden="true" /> <strong>Tic-tac-toe</strong>
        <Players ids={game.players} users={users} labels={['X', 'O']} />
        {tools}
      </header>
      {!compact && (
        <div className="ttt-board" role="grid" aria-label="Board">
          {game.board.map((cell, index) => (
            <button
              key={index}
              type="button"
              role="gridcell"
              className="ttt-cell"
              data-mark={cell || undefined}
              data-new={(cell && !boards.current.before[index]) || undefined}
              data-line={game.line?.includes(index) || undefined}
              disabled={!myTurn || !!cell}
              aria-label={cell ? `${cell} in square ${index + 1}` : `Square ${index + 1}`}
              onClick={() => void act('move', { cell: index })}
            >
              {cell && <span className="ttt-mark">{cell}</span>}
            </button>
          ))}
        </div>
      )}
      <footer>
        <span className="game-status" data-turn={myTurn || undefined}>
          {status}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.turnEndsAt} mine={myTurn} meId={me.id} sounds={sounds} />
        )}
        {game.status === 'waiting' && !playing && (
          <Button className="primary-button" onClick={() => void act('join')}>
            Join
          </Button>
        )}
        {playing && (game.status === 'playing' || game.status === 'waiting') && (
          <Button className="text-button" onClick={() => void act('resign')}>
            <Flag size={13} /> {game.status === 'waiting' ? 'Call off' : 'Give up'}
          </Button>
        )}
      </footer>
    </section>
  );
}

function ChessCard({ game, me, users, act, compact, tools, sounds }: CardProps<'chess'>) {
  const position = useMemo(() => parseFen(game.fen), [game.fen]);
  // A new move slides its piece from where it was.
  const board = useRef<HTMLDivElement>(null);
  const shownMoves = useRef(game.moves.length);
  useLayoutEffect(() => {
    if (shownMoves.current === game.moves.length) return;
    shownMoves.current = game.moves.length;
    const move = game.lastMove;
    const root = board.current;
    if (!move || !root || reducedMotion()) return;
    const from = root.querySelector<HTMLElement>(`[data-square="${move[0]}"]`);
    const to = root.querySelector<HTMLElement>(`[data-square="${move[1]}"]`);
    const piece = to?.querySelector<HTMLElement>('.chess-piece');
    if (!from || !to || !piece) return;
    const a = from.getBoundingClientRect();
    const b = to.getBoundingClientRect();
    piece.animate(
      [{ transform: `translate(${a.left - b.left}px, ${a.top - b.top}px)` }, { transform: 'none' }],
      { duration: 260, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  }, [game.moves.length, game.lastMove]);
  const [selected, setSelected] = useState<number | null>(null);
  const [promotion, setPromotion] = useState<ChessMove[] | null>(null);
  useEffect(() => {
    setSelected(null);
    setPromotion(null);
  }, [game.fen]);
  const myColor = game.players[0] === me.id ? 'w' : game.players[1] === me.id ? 'b' : null;
  const myTurn = game.status === 'playing' && myColor === position.turn;
  const moves = useMemo(() => (myTurn ? legalMoves(position) : []), [myTurn, position]);
  const targets = selected === null ? [] : moves.filter((move) => move.from === selected);
  const flipped = myColor === 'b';
  const order = Array.from({ length: 64 }, (_, index) => (flipped ? 63 - index : index));
  const status =
    game.status === 'waiting'
      ? 'Waiting for someone to join (they play black)'
      : game.status === 'checkmate'
        ? `Checkmate — ${nameOf(users, game.winner)} won`
        : game.status === 'resigned'
          ? `${nameOf(users, game.winner)} won (${game.timedOut ? `${nameOf(users, game.timedOut)} ran out of time in check` : 'the other player resigned'})`
          : game.status === 'stalemate'
            ? 'Stalemate — a draw'
            : game.status === 'draw'
              ? 'A draw'
              : game.status === 'ended'
                ? (game.missed ?? 0) >= 4
                  ? 'Ended — nobody played'
                  : 'Called off'
                : `${turnLine(users, myTurn, position.turn === 'w' ? game.players[0] : game.players[1], game.timedOut)}${game.check ? ' — check!' : ''}`;
  function click(square: number) {
    if (!myTurn) return;
    const piece = position.board[square];
    if (selected !== null) {
      const chosen = targets.filter((move) => move.to === square);
      if (chosen.length > 1) return setPromotion(chosen);
      if (chosen.length === 1) return void act('move', { from: chosen[0].from, to: chosen[0].to });
    }
    const mine = piece && (piece === piece.toUpperCase() ? 'w' : 'b') === myColor;
    setSelected(mine && selected !== square ? square : null);
  }
  return (
    <section className="game-card chess-card" aria-label="Chess" data-result={resultOf(game, me.id)}>
      <header>
        <Swords size={16} aria-hidden="true" /> <strong>Chess</strong>
        <Players ids={game.players} users={users} labels={['white', 'black']} />
        {tools}
      </header>
      {!compact && (
        <div ref={board} className="chess-board" role="grid" aria-label="Chess board">
          {order.map((square) => {
            const piece = position.board[square];
            const dark = (Math.floor(square / 8) + (square % 8)) % 2 === 1;
            const target = targets.some((move) => move.to === square);
            return (
              <button
                key={square}
                type="button"
                role="gridcell"
                className="chess-square"
                data-square={square}
                data-dark={dark || undefined}
                data-selected={selected === square || undefined}
                data-target={target || undefined}
                data-last={game.lastMove?.includes(square) || undefined}
                data-check={(game.check && piece === (position.turn === 'w' ? 'K' : 'k')) || undefined}
                aria-label={`${squareName(square)}${piece ? ` ${piece}` : ''}`}
                disabled={!myTurn}
                onClick={() => click(square)}
              >
                {piece && (
                  <span className="chess-piece" data-white={piece === piece.toUpperCase() || undefined}>
                    {PIECE_SYMBOLS[piece]}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
      {promotion && !compact && (
        <div className="chess-promotion" role="group" aria-label="Promote to">
          {promotion.map((move) => (
            <button
              key={move.promotion}
              type="button"
              onClick={() => void act('move', { from: move.from, to: move.to, promotion: move.promotion })}
            >
              {PIECE_SYMBOLS[myColor === 'w' ? move.promotion!.toUpperCase() : move.promotion!]}
            </button>
          ))}
        </div>
      )}
      <footer>
        <span className="game-status" data-turn={myTurn || undefined}>
          {status}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.turnEndsAt} mine={myTurn} meId={me.id} sounds={sounds} />
        )}
        <small className="chess-moves">
          {game.moves.length
            ? `${game.moves.length} move${game.moves.length === 1 ? '' : 's'} · last ${game.moves[game.moves.length - 1]}`
            : ''}
        </small>
        {game.status === 'waiting' && !myColor && (
          <Button className="primary-button" onClick={() => void act('join')}>
            Join as black
          </Button>
        )}
        {myColor && game.status === 'playing' && (
          <>
            {game.drawOffer && game.drawOffer !== me.id ? (
              <>
                <Button
                  className="secondary-button"
                  onClick={() => void act('draw-offer', { action: 'accept' })}
                >
                  <Handshake size={13} /> Accept draw
                </Button>
                <Button className="text-button" onClick={() => void act('draw-offer', { action: 'decline' })}>
                  Decline
                </Button>
              </>
            ) : (
              <Button
                className="text-button"
                disabled={game.drawOffer === me.id}
                onClick={() => void act('draw-offer', { action: 'offer' })}
              >
                <Handshake size={13} /> {game.drawOffer === me.id ? 'Draw offered' : 'Offer a draw'}
              </Button>
            )}
            <Button className="text-button" onClick={() => void act('resign')}>
              <Flag size={13} /> Resign
            </Button>
          </>
        )}
        {myColor && game.status === 'waiting' && (
          <Button className="text-button" onClick={() => void act('resign')}>
            Call off
          </Button>
        )}
      </footer>
    </section>
  );
}

// ── 0.62 (#6): Connect Four, word chain and trivia ──
function ConnectFourCard({ game, me, users, act, compact, tools, sounds }: CardProps<'connect4'>) {
  const myTurn = game.status === 'playing' && game.players[game.turn] === me.id;
  const playing = game.players.includes(me.id);
  const status =
    game.status === 'waiting'
      ? 'Waiting for someone to join'
      : game.status === 'won'
        ? `${nameOf(users, game.winner)} won${game.line ? '' : ' (the other player gave up)'}`
        : game.status === 'draw'
          ? 'A draw — the board is full'
          : game.status === 'ended'
            ? 'Ended'
            : turnLine(users, myTurn, game.players[game.turn], game.timedOut);
  return (
    <section className="game-card" aria-label="Connect Four" data-result={resultOf(game, me.id)}>
      <header>
        <CircleDot size={16} aria-hidden="true" /> <strong>Connect Four</strong>
        <Players ids={game.players} users={users} labels={['Red', 'Yellow']} />
        {tools}
      </header>
      {!compact && (
        <div className="c4-board" role="grid" aria-label="Board">
          {Array.from({ length: C4_COLUMNS }, (_, column) => (
            <button
              key={column}
              type="button"
              className="c4-column"
              disabled={!myTurn || dropCell(game.board, column) < 0}
              aria-label={`Drop in column ${column + 1}`}
              onClick={() => void act('move', { column })}
            >
              {game.board
                .filter((_, cell) => cell % C4_COLUMNS === column)
                .map((disc, row) => (
                  <span
                    key={row}
                    className="c4-cell"
                    data-disc={disc || undefined}
                    data-line={game.line?.includes(row * C4_COLUMNS + column) || undefined}
                  />
                ))}
            </button>
          ))}
        </div>
      )}
      <footer>
        <span className="game-status" data-turn={myTurn || undefined}>
          {status}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.turnEndsAt} mine={myTurn} meId={me.id} sounds={sounds} />
        )}
        {game.status === 'waiting' && !playing && (
          <Button className="primary-button" onClick={() => void act('join')}>
            Join
          </Button>
        )}
        {playing && (game.status === 'playing' || game.status === 'waiting') && (
          <Button className="text-button" onClick={() => void act('resign')}>
            <Flag size={13} /> {game.status === 'waiting' ? 'Call off' : 'Give up'}
          </Button>
        )}
      </footer>
    </section>
  );
}

/** Join / Start / End for the games anyone joins. */
function GroupButtons({ game, me, act }: { game: Extract<ChatGame, { kind: 'wordchain' | 'trivia' }>; me: User; act: Act }) {
  return (
    <>
      {game.status === 'waiting' && !game.players.includes(me.id) && (
        <Button className="primary-button" onClick={() => void act('join')}>
          Join
        </Button>
      )}
      {game.status === 'waiting' && game.host === me.id && (
        <Button className="primary-button" disabled={game.players.length < 2} onClick={() => void act('start')}>
          Start
        </Button>
      )}
      {(game.status === 'waiting' || game.status === 'playing') && game.host === me.id && (
        <Button className="text-button" onClick={() => void act('resign')}>
          End
        </Button>
      )}
    </>
  );
}

function WordChainCard({ game, me, users, act, compact, tools, sounds }: CardProps<'wordchain'>) {
  const [word, setWord] = useState('');
  const turnId = game.alive[game.turn];
  const myTurn = game.status === 'playing' && turnId === me.id;
  const last = game.words.at(-1)?.word;
  const status =
    game.status === 'waiting'
      ? `Waiting — ${nameOf(users, game.host)} starts when everyone’s in`
      : game.status === 'finished'
        ? game.winner
          ? `${nameOf(users, game.winner)} won`
          : 'Nobody left'
        : game.status === 'ended'
          ? 'Ended'
          : game.timedOut
            ? `${nameOf(users, game.timedOut)} is out — ${myTurn ? 'your turn' : `${nameOf(users, turnId)}’s turn`}`
            : myTurn
              ? last
                ? `Your turn: a word starting with “${[...last].at(-1)!.toLocaleUpperCase()}”`
                : 'Your turn: any word'
              : `${nameOf(users, turnId)}’s turn`;
  return (
    <section className="game-card" aria-label="Word chain" data-result={resultOf(game, me.id)}>
      <header>
        <Link2 size={16} aria-hidden="true" /> <strong>Word chain</strong>
        <span className="game-meta">
          <Users size={13} aria-hidden="true" /> {game.status === 'playing' ? `${game.alive.length} left` : `${game.players.length}/8`}
        </span>
        {tools}
      </header>
      {!compact && !!game.words.length && (
        <ol className="chain-words" aria-label="Words so far">
          {game.words.slice(-12).map((entry, index) => (
            <li key={index} title={nameOf(users, entry.userId)}>
              {entry.word}
            </li>
          ))}
        </ol>
      )}
      {myTurn && !compact && (
        <form
          className="chain-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!word.trim()) return;
            void act('move', { word: word.trim() }).then((ok) => ok && setWord(''));
          }}
        >
          <input
            value={word}
            maxLength={24}
            autoFocus
            aria-label="Your word"
            placeholder={last ? `Starts with ${[...last].at(-1)!.toLocaleUpperCase()}…` : 'Any word'}
            onChange={(event) => setWord(event.target.value)}
          />
          <Button className="primary-button" type="submit" disabled={!word.trim()}>
            Play
          </Button>
        </form>
      )}
      <footer>
        <span className="game-status" data-turn={myTurn || undefined}>
          {status}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.turnEndsAt} mine={myTurn} meId={me.id} sounds={sounds} />
        )}
        <GroupButtons game={game} me={me} act={act} />
      </footer>
    </section>
  );
}

function TriviaCard({ game, me, users, act, compact, tools, sounds }: CardProps<'trivia'>) {
  const answered = game.answered.includes(me.id);
  const playing = game.players.includes(me.id);
  const ranking = [...game.players].sort((a, b) => (game.scores[b] ?? 0) - (game.scores[a] ?? 0));
  return (
    <section className="game-card" aria-label="Trivia" data-result={resultOf(game, me.id)}>
      <header>
        <Brain size={16} aria-hidden="true" /> <strong>Trivia</strong>
        <span className="game-meta">
          <Users size={13} aria-hidden="true" /> {game.players.length}/8
          {game.status === 'playing' && ` · question ${game.round} of ${game.rounds}`}
        </span>
        {tools}
      </header>
      {!compact && game.last && (
        <p className="trivia-last">
          {game.last.text} <strong>{game.last.answer}</strong>
          {game.last.right.length ? ` · right: ${game.last.right.map((id) => nameOf(users, id)).join(', ')}` : ' · nobody got it'}
        </p>
      )}
      {!compact && game.status === 'playing' && game.question && (
        <div className="trivia-question">
          <strong>{game.question.text}</strong>
          <div className="trivia-choices">
            {game.question.choices.map((choice, index) => (
              <Button
                key={index}
                disabled={!playing || answered}
                onClick={() => void act('move', { choice: index })}
              >
                {'ABCD'[index]}. {choice}
              </Button>
            ))}
          </div>
        </div>
      )}
      {!compact && game.status !== 'waiting' && (
        <ol className="draw-scores">
          {ranking.map((id, index) => (
            <li key={id}>
              {game.status === 'finished' && index === 0 && <Crown size={13} aria-label="Winner" />}
              {nameOf(users, id)} <strong>{game.scores[id] ?? 0}</strong>
            </li>
          ))}
        </ol>
      )}
      <footer>
        <span className="game-status">
          {game.status === 'waiting'
            ? `Waiting — ${nameOf(users, game.host)} starts when everyone’s in`
            : game.status === 'finished'
              ? `Finished — ${nameOf(users, topScorer(game))} won`
              : game.status === 'ended'
                ? 'Ended'
                : answered
                  ? `Answered · ${game.answered.length} of ${game.players.length}`
                  : 'Pick an answer'}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.roundEndsAt} mine={playing && !answered} meId={me.id} sounds={sounds} />
        )}
        <GroupButtons game={game} me={me} act={act} />
      </footer>
    </section>
  );
}

function DrawGuessCard({
  game,
  message,
  me,
  users,
  act,
  compact,
  tools,
  sounds,
}: CardProps<'draw'> & { message: Message }) {
  const openGame = useOpenDrawGame((state) => state.setId);
  const joined = game.players.includes(me.id);
  const ranking = [...game.players].sort((a, b) => (game.scores[b] ?? 0) - (game.scores[a] ?? 0));
  return (
    <section className="game-card" aria-label="Drawing guess" data-result={resultOf(game, me.id)}>
      <header>
        <Brush size={16} aria-hidden="true" /> <strong>Drawing guess</strong>
        <span className="game-meta">
          <Users size={13} aria-hidden="true" /> {game.players.length}/8
          {game.status === 'playing' &&
            ` · round ${game.round} of ${game.rounds} · ${nameOf(users, game.drawer)} is drawing`}
        </span>
        {tools}
      </header>
      {!compact && (
        <ol className="draw-scores">
          {ranking.map((id, index) => (
            <li key={id}>
              {game.status === 'finished' && index === 0 && <Crown size={13} aria-label="Winner" />}
              {nameOf(users, id)} <strong>{game.scores[id] ?? 0}</strong>
            </li>
          ))}
        </ol>
      )}
      <footer>
        <span className="game-status">
          {game.status === 'waiting'
            ? `Waiting — ${nameOf(users, game.host)} starts when everyone’s in`
            : game.status === 'finished'
              ? `Finished${game.lastWord ? ` · the last word was “${game.lastWord}”` : ''}`
              : game.status === 'ended'
                ? 'Ended'
                : 'Playing now'}
        </span>
        {game.status === 'playing' && (
          <TurnClock endsAt={game.roundEndsAt} mine={game.drawer === me.id} meId={me.id} sounds={sounds} />
        )}
        {game.status === 'waiting' && !joined && (
          <Button className="primary-button" onClick={() => void act('join')}>
            Join
          </Button>
        )}
        {game.status === 'waiting' && game.host === me.id && (
          <Button
            className="primary-button"
            disabled={game.players.length < 2}
            onClick={() => void act('start')}
          >
            Start
          </Button>
        )}
        {game.status === 'playing' && (
          <Button className="primary-button" onClick={() => openGame(message.id)}>
            <Palette size={14} /> {joined ? 'Open the game' : 'Watch'}
          </Button>
        )}
        {(game.status === 'waiting' || game.status === 'playing') && game.host === me.id && (
          <Button className="text-button" onClick={() => void act('resign')}>
            End
          </Button>
        )}
      </footer>
    </section>
  );
}

type Stroke = { id: string; color: string; size: number; points: [number, number][] };
const DRAW_COLORS = ['#111111', '#e63946', '#f4a261', '#2a9d8f', '#457b9d', '#9b5de5', '#ffffff'];

function DrawGuessRoom({
  game,
  messageId,
  me,
  users,
  onClose,
}: {
  game: Extract<ChatGame, { kind: 'draw' }>;
  messageId: string;
  me: User;
  users: User[];
  onClose: () => void;
}) {
  const socket = useLiveSocket();
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const [word, setWord] = useState<string | null>(null);
  const [feed, setFeed] = useState<{ id: number; text: string; good?: boolean }[]>([]);
  const [guess, setGuess] = useState('');
  const [color, setColor] = useState(DRAW_COLORS[0]);
  const [size, setSize] = useState(6);
  const [, tick] = useState(0);
  const drawing = game.drawer === me.id;
  const feedId = useRef(0);
  const say = (text: string, good?: boolean) =>
    setFeed((current) => [...current.slice(-40), { id: ++feedId.current, text, good }]);
  const paint = () => {
    const element = canvas.current;
    const context = element?.getContext('2d');
    if (!element || !context) return;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, element.width, element.height);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const stroke of strokes.current) {
      context.strokeStyle = stroke.color;
      context.lineWidth = stroke.size;
      context.beginPath();
      stroke.points.forEach(([x, y], index) =>
        index
          ? context.lineTo(x * element.width, y * element.height)
          : context.moveTo(x * element.width, y * element.height),
      );
      if (stroke.points.length === 1)
        context.lineTo(stroke.points[0][0] * element.width + 0.1, stroke.points[0][1] * element.height);
      context.stroke();
    }
  };
  // The round's timer, once a second (plain text).
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!socket) return;
    socket.emit('game:sync', { messageId }, (answer: { strokes: Stroke[]; word?: string }) => {
      strokes.current = answer.strokes ?? [];
      if (answer.word) setWord(answer.word);
      paint();
    });
    const onStroke = (event: { messageId: string; stroke: Stroke }) => {
      if (event.messageId !== messageId) return;
      const existing = strokes.current.find((stroke) => stroke.id === event.stroke.id);
      if (existing) existing.points.push(...event.stroke.points);
      else strokes.current.push({ ...event.stroke, points: [...event.stroke.points] });
      paint();
    };
    const onClear = (event: { messageId: string }) => {
      if (event.messageId !== messageId) return;
      strokes.current = [];
      paint();
    };
    const onWord = (event: { messageId: string; word: string }) =>
      event.messageId === messageId && setWord(event.word);
    const onGuessed = (event: { messageId: string; userId: string }) =>
      event.messageId === messageId && say(`${nameOf(users, event.userId)} guessed it!`, true);
    const onChat = (event: { messageId: string; userId: string; text: string }) =>
      event.messageId === messageId && say(`${nameOf(users, event.userId)}: ${event.text}`);
    socket.on('game:stroke', onStroke);
    socket.on('game:clear', onClear);
    socket.on('game:word', onWord);
    socket.on('game:guessed', onGuessed);
    socket.on('game:chat', onChat);
    return () => {
      socket.off('game:stroke', onStroke);
      socket.off('game:clear', onClear);
      socket.off('game:word', onWord);
      socket.off('game:guessed', onGuessed);
      socket.off('game:chat', onChat);
    };
    // The handlers only read refs and setters; they follow the game they belong to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket, messageId]);
  useEffect(() => {
    if (!drawing) setWord(null);
  }, [drawing, game.round]);
  const current = useRef<{ stroke: Stroke; pending: [number, number][]; timer: number } | null>(null);
  useEffect(
    () => () => {
      if (current.current) window.clearInterval(current.current.timer);
    },
    [],
  );
  const flush = () => {
    const live = current.current;
    if (!live?.pending.length) return;
    for (let start = 0; start < live.pending.length; start += 200)
      socket?.emit('game:stroke', {
        messageId,
        stroke: {
          id: live.stroke.id,
          color: live.stroke.color,
          size: live.stroke.size,
          points: live.pending.slice(start, start + 200),
        },
      });
    live.pending = [];
  };
  const at = (event: { clientX: number; clientY: number }): [number, number] | null => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect?.width) return null;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    return [Math.round(x * 10_000) / 10_000, Math.round(y * 10_000) / 10_000];
  };
  const left = game.roundEndsAt ? Math.max(0, Math.ceil((game.roundEndsAt - Date.now()) / 1000)) : 0;
  // 0.60 bugs (#4): the drawing room can fill the screen.
  const [full, setFull] = useState(false);
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement?.classList.contains('draw-room'));
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);
  return (
    <Modal open onOpenChange={(next) => !next && onClose()} title="Drawing guess" className="draw-room">
      <div className="modal-form">
        <div className="draw-room-head">
          <span>
            Round {game.round}/{game.rounds} ·{' '}
            {drawing ? 'You’re drawing' : `${nameOf(users, game.drawer)} is drawing`}
          </span>
          <span className="draw-word">{drawing ? (word ?? '…') : game.hint.split('').join(' ')}</span>
          <span className="draw-timer" data-low={left <= 10 || undefined}>
            <Timer size={14} aria-hidden="true" /> {left}s
          </span>
          <IconButton
            title={full ? 'Leave full screen' : 'Full screen'}
            onClick={() => {
              const room = document.querySelector<HTMLElement>('.draw-room');
              if (full) void document.exitFullscreen().catch(() => undefined);
              else void room?.requestFullscreen().catch(() => undefined);
            }}
          >
            {full ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </IconButton>
        </div>
        <canvas
          ref={canvas}
          width={800}
          height={600}
          className="draw-canvas"
          data-drawing={drawing || undefined}
          onPointerDown={(event) => {
            if (!drawing) return;
            const point = at(event);
            if (!point) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            const stroke: Stroke = {
              id: `s${Math.random().toString(36).slice(2, 12)}`,
              color,
              size,
              points: [point],
            };
            strokes.current.push(stroke);
            current.current = { stroke, pending: [point], timer: window.setInterval(flush, 80) };
            paint();
          }}
          onPointerMove={(event) => {
            const live = current.current;
            if (!live) return;
            const point = at(event);
            if (!point) return;
            live.stroke.points.push(point);
            live.pending.push(point);
            paint();
          }}
          onPointerUp={() => {
            if (!current.current) return;
            flush();
            window.clearInterval(current.current.timer);
            current.current = null;
          }}
          onPointerCancel={() => {
            if (!current.current) return;
            flush();
            window.clearInterval(current.current.timer);
            current.current = null;
          }}
        />
        {drawing && (
          <div className="draw-tools">
            {DRAW_COLORS.map((value) => (
              <button
                key={value}
                type="button"
                className="screen-draw-color"
                style={{ background: value }}
                aria-label={`Colour ${value}`}
                aria-pressed={color === value}
                onClick={() => setColor(value)}
              />
            ))}
            <input
              type="range"
              min={2}
              max={24}
              value={size}
              aria-label="Brush size"
              onChange={(event) => setSize(Number(event.target.value))}
            />
            <Button className="text-button" onClick={() => socket?.emit('game:clear-drawing', { messageId })}>
              <Eraser size={14} /> Clear
            </Button>
          </div>
        )}
        <div className="draw-feed" aria-live="polite">
          {feed.map((entry) => (
            <p key={entry.id} data-good={entry.good || undefined}>
              {entry.text}
            </p>
          ))}
        </div>
        {!drawing && game.players.includes(me.id) && (
          <form
            className="draw-guess"
            onSubmit={(event) => {
              event.preventDefault();
              const text = guess.trim();
              if (!text || !socket) return;
              setGuess('');
              socket.emit(
                'game:guess',
                { messageId, text },
                (answer: { ok: boolean; correct?: boolean; close?: boolean; error?: string }) => {
                  if (answer.correct) say('You got it! 🎉', true);
                  else if (answer.close) say(`“${text}” is so close!`);
                  else if (answer.error) say(answer.error);
                },
              );
            }}
          >
            <input
              value={guess}
              aria-label="Your guess"
              maxLength={60}
              placeholder={
                game.guessed.includes(me.id) ? 'You got it — wait for the others' : 'Type your guess'
              }
              disabled={game.guessed.includes(me.id)}
              onChange={(event) => setGuess(event.target.value)}
              autoFocus
            />
            <Button className="primary-button" type="submit" disabled={game.guessed.includes(me.id)}>
              Guess
            </Button>
          </form>
        )}
      </div>
    </Modal>
  );
}
