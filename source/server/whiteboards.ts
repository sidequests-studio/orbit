import type { Server as SocketServer, Socket } from 'socket.io';
import { z } from 'zod';

/**
 * 0.57 (#7): whiteboards — one shared board per chat or channel, kept in memory while the host runs (save it to
 * a file to keep it). Moderators (both people in a DM, a group's owner, a server's owners and admins) draw and
 * decide who else may; everyone else asks first.
 * 0.67.4 (design choice): everyone who can see the chat draws, nobody asks. Clearing and loading a file stay
 * with moderators. Apps from before 0.67.4 still look at `drawers`, so whoever joins is put on it.
 * 0.81.1 (security): drawing, clearing and loading follow the chat's posting rules (`mayDraw`); everyone who can see
 * the chat still watches. A board nobody has had open for IDLE_MS is dropped, and boards and points are capped.
 */
type Scope = { type: 'channel' | 'conversation'; id: string };
type Point = [number, number];
/** Session 1 (#27): `by` is who drew it — set here from the connection, never taken from the app. */
export type Stroke = {
  id: string;
  color: string;
  size: number;
  tool: 'pen' | 'eraser';
  points: Point[];
  by?: string;
};
type Board = { strokes: Map<string, Stroke>; points: number; drawers: Set<string>; emptySince?: number };

const MAX_STROKES = 3000;
const MAX_POINTS = 200_000;
const MAX_CHUNK = 400;
// 0.81.1 (security): boards live in the host's memory, so one member can't fill it: at most this many boards, this
// many points on all of them together (about 200 MB), and a board whose room has been empty this long is dropped.
const MAX_BOARDS = 500;
const MAX_TOTAL_POINTS = 2_000_000;
const IDLE_MS = 10 * 60_000;
const SWEEP_MS = 60_000;
const scopeSchema = z.object({ type: z.enum(['channel', 'conversation']), id: z.string().uuid() }).strict();
const pointSchema = z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]);
const strokeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{6,40}$/),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    size: z.number().min(1).max(40),
    tool: z.enum(['pen', 'eraser']),
    points: z.array(pointSchema).min(1).max(MAX_CHUNK),
  })
  .strict();

/** 0.68.5: a board's live room — left together with its chat's or channel's room when someone loses access. */
export const boardRoom = (scope: Scope) => `board:${scope.type}:${scope.id}`;

export function createWhiteboards(
  io: SocketServer,
  options: {
    access: (userId: string, scope: Scope) => boolean;
    moderator: (userId: string, scope: Scope) => boolean;
    /** 0.81.1 (security): may this person write here now (not timed out, rules accepted, may post, not blocked)? */
    mayDraw: (userId: string, scope: Scope) => boolean;
  },
) {
  // Keyed by the board's room, so the sweep can see who still has it open.
  const boards = new Map<string, Board>();
  let totalPoints = 0;
  const room = boardRoom;
  const board = (scope: Scope) => boards.get(room(scope));
  /** The board, made when first opened while fewer than MAX_BOARDS are kept. */
  const openBoard = (scope: Scope) => {
    let current = board(scope);
    if (!current && boards.size < MAX_BOARDS)
      boards.set(room(scope), (current = { strokes: new Map(), points: 0, drawers: new Set() }));
    return current;
  };
  /** Replaces a board's lines, keeping the count of points on all boards right. */
  const replaceStrokes = (current: Board, strokes: Map<string, Stroke>, points: number) => {
    totalPoints += points - current.points;
    current.strokes = strokes;
    current.points = points;
  };
  /** Who may draw and who asked, for apps from before 0.67.4 (each works out its own rights from it). */
  const people = (scope: Scope, current: Board) => ({
    ...scope,
    drawers: [...current.drawers],
    requests: [],
  });
  const publishPeople = (scope: Scope, current: Board) =>
    io.to(room(scope)).emit('board:people', people(scope, current));
  /** 0.81.1 (security): drops each board whose room has been empty for IDLE_MS (its chat or channel may be gone). */
  const sweep = (now = Date.now()) => {
    for (const [key, current] of boards) {
      if (io.sockets.adapter.rooms.get(key)?.size) current.emptySince = undefined;
      else if (current.emptySince === undefined) current.emptySince = now;
      else if (now - current.emptySince >= IDLE_MS) {
        totalPoints -= current.points;
        boards.delete(key);
      }
    }
  };
  const sweeper = setInterval(() => sweep(), SWEEP_MS);
  sweeper.unref();

  /** Wires one signed-in connection. Events from people who can't see the chat are ignored. */
  function attach(socket: Socket, userId: string) {
    const parsed = <T>(schema: z.ZodType<T>, raw: unknown) => {
      const result = schema.safeParse(raw);
      return result.success ? result.data : null;
    };
    const scoped = (raw: unknown) => {
      const scope = parsed(
        scopeSchema,
        raw && typeof raw === 'object' ? { type: (raw as Scope).type, id: (raw as Scope).id } : raw,
      );
      return scope && options.access(userId, scope) ? scope : null;
    };
    /** The board of a chat this person may draw in now, or null. */
    const drawable = (raw: unknown) => {
      const scope = scoped(raw);
      const current = scope && options.mayDraw(userId, scope) ? board(scope) : undefined;
      return scope && current ? { scope, current } : null;
    };
    socket.on('board:join', (raw: unknown, reply?: (value: unknown) => void) => {
      const scope = scoped(raw);
      if (!scope || typeof reply !== 'function') return;
      const current = openBoard(scope);
      // Too many boards kept: this one opens empty, to watch only.
      if (!current) return reply({ ...scope, drawers: [], requests: [], strokes: [], moderator: false, open: false });
      void socket.join(room(scope));
      current.emptySince = undefined;
      const mayDraw = options.mayDraw(userId, scope);
      if (mayDraw) current.drawers.add(userId);
      reply({
        ...people(scope, current),
        strokes: [...current.strokes.values()],
        moderator: mayDraw && options.moderator(userId, scope),
        open: mayDraw,
      });
    });
    socket.on('board:leave', (raw: unknown) => {
      const scope = scoped(raw);
      if (scope) void socket.leave(room(scope));
    });
    // Strokes arrive in chunks while someone draws, so everyone sees the line grow.
    socket.on('board:points', (raw: unknown) => {
      const target = drawable(raw);
      const stroke = parsed(strokeSchema, (raw as { stroke?: unknown } | null)?.stroke);
      if (!target || !stroke) return;
      const { scope, current } = target;
      const existing = current.strokes.get(stroke.id);
      // Nobody can add to someone else's line by reusing its id.
      if (existing && existing.by !== undefined && existing.by !== userId) return;
      if (!existing && current.strokes.size >= MAX_STROKES) return;
      if (current.points + stroke.points.length > MAX_POINTS) return;
      if (totalPoints + stroke.points.length > MAX_TOTAL_POINTS) return;
      const signed = { ...stroke, by: userId };
      if (existing) existing.points.push(...stroke.points);
      else current.strokes.set(stroke.id, signed);
      current.points += stroke.points.length;
      totalPoints += stroke.points.length;
      socket.to(room(scope)).emit('board:points', { ...scope, stroke: signed });
    });
    socket.on('board:clear', (raw: unknown) => {
      const target = drawable(raw);
      if (!target || !options.moderator(userId, target.scope)) return;
      replaceStrokes(target.current, new Map(), 0);
      io.to(room(target.scope)).emit('board:strokes', { ...target.scope, strokes: [] });
    });
    socket.on('board:load', (raw: unknown) => {
      const target = drawable(raw);
      const strokes = parsed(
        z
          .array(
            strokeSchema.extend({
              points: z.array(pointSchema).min(1).max(5000),
              // A saved board keeps who drew each line.
              by: z.string().uuid().optional(),
            }),
          )
          .max(MAX_STROKES),
        (raw as { strokes?: unknown } | null)?.strokes,
      );
      if (!target || !strokes || !options.moderator(userId, target.scope)) return;
      const total = strokes.reduce((sum, stroke) => sum + stroke.points.length, 0);
      if (total > MAX_POINTS || totalPoints - target.current.points + total > MAX_TOTAL_POINTS) return;
      replaceStrokes(target.current, new Map(strokes.map((stroke) => [stroke.id, stroke])), total);
      io.to(room(target.scope)).emit('board:strokes', { ...target.scope, strokes });
    });
    // An app from before 0.67.4 that still shows "Request to draw": the request is granted at once. (Nobody is
    // stopped any more, so "board:allow" is gone.)
    socket.on('board:request', (raw: unknown) => {
      const target = drawable(raw);
      if (!target) return;
      target.current.drawers.add(userId);
      publishPeople(target.scope, target.current);
    });
  }
  return { attach, sweep, close: () => clearInterval(sweeper) };
}
