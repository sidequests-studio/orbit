// 0.57 (#7): a shared whiteboard for a chat or channel. Lines show up for everyone while they're drawn; the host
// keeps the board while it runs (save it to a .orbitboard file to keep it). Moderators decide who else draws.
// 0.67.4: a host that says `open` lets everyone draw without asking; asking stays for older hosts.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Socket } from 'socket.io-client';
import { Download, Eraser, Hand, Pencil, Trash2, Upload } from 'lucide-react';
import type { User } from '../shared/types';
import { saveFile } from './overlays';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

type Scope = { type: 'channel' | 'conversation'; id: string };
type Point = [number, number];
/** `by`: who drew it (set by the host; missing on hosts before session 1). */
type Stroke = {
  id: string;
  color: string;
  size: number;
  tool: 'pen' | 'eraser';
  points: Point[];
  by?: string;
};
type People = { drawers: string[]; requests: string[] };

const WIDTH = 1600;
const HEIGHT = 900;
const PAPER = '#FBFBF8';
const COLORS = ['#16181D', '#2563EB', '#DC2626', '#16A34A', '#EA580C', '#9333EA'];
const sameScope = (value: Partial<Scope> | undefined, scope: Scope) =>
  value?.type === scope.type && value.id === scope.id;
const strokeId = () => Math.random().toString(36).slice(2, 12) + Date.now().toString(36);

const lineWidth = (stroke: Pick<Stroke, 'tool' | 'size'>) =>
  stroke.tool === 'eraser' ? stroke.size * 3 : stroke.size;

/** Session-1 fix (#27): who drew the line under a point — the topmost line there; an eraser on top means
 *  nothing is left to show. Works in board pixels (1600 x 900). */
export function authorAt(strokes: Iterable<Stroke>, point: Point, slack = 4): string | null {
  const x = point[0] * WIDTH;
  const y = point[1] * HEIGHT;
  const list = [...strokes];
  for (let index = list.length - 1; index >= 0; index--) {
    const stroke = list[index];
    const reach = (lineWidth(stroke) / 2 + slack) ** 2;
    const points = stroke.points;
    let near = false;
    for (let at = 0; at < points.length && !near; at++) {
      const ax = points[at][0] * WIDTH;
      const ay = points[at][1] * HEIGHT;
      const next = points[at + 1] ?? points[at];
      const bx = next[0] * WIDTH;
      const by = next[1] * HEIGHT;
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const along = length
        ? Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length))
        : 0;
      near = (x - (ax + along * (bx - ax))) ** 2 + (y - (ay + along * (by - ay))) ** 2 <= reach;
    }
    if (near) return stroke.tool === 'eraser' ? null : (stroke.by ?? null);
  }
  return null;
}

function drawSegment(context: CanvasRenderingContext2D, stroke: Stroke, from: number) {
  const points = stroke.points;
  if (!points.length) return;
  context.strokeStyle = stroke.tool === 'eraser' ? PAPER : stroke.color;
  context.lineWidth = lineWidth(stroke);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.beginPath();
  const start = points[Math.max(0, from - 1)];
  context.moveTo(start[0] * WIDTH, start[1] * HEIGHT);
  for (let index = Math.max(0, from); index < points.length; index++)
    context.lineTo(points[index][0] * WIDTH, points[index][1] * HEIGHT);
  // A single tap still leaves a dot.
  if (points.length === 1) context.lineTo(start[0] * WIDTH + 0.01, start[1] * HEIGHT);
  context.stroke();
}

export function Whiteboard({
  socket,
  scope,
  title,
  me,
  users,
  open,
  onOpenChange,
  notify,
}: {
  socket: Socket | null;
  scope: Scope;
  title: string;
  me: User;
  users: User[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  notify: (text: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef(new Map<string, Stroke>());
  const drawing = useRef<{ stroke: Stroke; sent: number } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [joined, setJoined] = useState(false);
  const [moderator, setModerator] = useState(false);
  const [openBoard, setOpenBoard] = useState(false);
  const [people, setPeople] = useState<People>({ drawers: [], requests: [] });
  const [tool, setTool] = useState<'pen' | 'eraser'>('pen');
  const [color, setColor] = useState(COLORS[0]);
  const [size, setSize] = useState(6);
  const canDraw = openBoard || moderator || people.drawers.includes(me.id);
  const nameOf = (id: string) => users.find((user) => user.id === id)?.displayName ?? 'Someone';
  // Session-1 fix (#27): a name tag follows each other person's pen while they draw, hovering a line says who
  // drew it, and your own pen (a dot) or eraser (a ring) shows at its real size under the pointer.
  const [pens, setPens] = useState<Record<string, { x: number; y: number; at: number }>>({});
  const [hover, setHover] = useState<{ x: number; y: number; name: string } | null>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const pointer = useRef<{ x: number; y: number; scale: number } | null>(null);
  const hoverFrame = useRef(0);
  const placeCursor = () => {
    const element = cursor.current;
    const at = pointer.current;
    if (!element) return;
    if (!at || !canDraw) {
      element.style.display = 'none';
      return;
    }
    const diameter = Math.max(4, lineWidth({ tool, size }) * at.scale);
    element.dataset.tool = tool;
    Object.assign(element.style, {
      display: 'block',
      width: `${diameter}px`,
      height: `${diameter}px`,
      transform: `translate(${at.x - diameter / 2}px, ${at.y - diameter / 2}px)`,
      background: tool === 'eraser' ? 'transparent' : color,
    });
  };
  // A new size, tool or colour shows on the cursor straight away, without moving the mouse.
  useEffect(placeCursor);
  useEffect(() => () => cancelAnimationFrame(hoverFrame.current), []);
  // A tag goes once that pen has been still for a moment.
  useEffect(() => {
    if (!Object.keys(pens).length) return;
    const timer = window.setTimeout(
      () =>
        setPens((current) =>
          Object.fromEntries(Object.entries(current).filter(([, pen]) => Date.now() - pen.at < 1500)),
        ),
      500,
    );
    return () => window.clearTimeout(timer);
  }, [pens]);

  const redraw = () => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    context.fillStyle = PAPER;
    context.fillRect(0, 0, WIDTH, HEIGHT);
    for (const stroke of strokes.current.values()) drawSegment(context, stroke, 0);
  };

  useEffect(() => {
    if (!open || !socket) return;
    let active = true;
    setJoined(false);
    socket.emit(
      'board:join',
      scope,
      (state: {
        strokes?: Stroke[];
        moderator?: boolean;
        open?: boolean;
        drawers?: string[];
        requests?: string[];
      }) => {
        if (!active) return;
        strokes.current = new Map((state.strokes ?? []).map((stroke) => [stroke.id, stroke]));
        setModerator(!!state.moderator);
        setOpenBoard(!!state.open);
        setPeople({ drawers: state.drawers ?? [], requests: state.requests ?? [] });
        setJoined(true);
        requestAnimationFrame(redraw);
      },
    );
    const onPoints = (value: Scope & { stroke: Stroke }) => {
      if (!sameScope(value, scope)) return;
      const existing = strokes.current.get(value.stroke.id);
      const from = existing?.points.length ?? 0;
      const stroke = existing
        ? { ...existing, points: [...existing.points, ...value.stroke.points] }
        : value.stroke;
      strokes.current.set(stroke.id, stroke);
      const context = canvas.current?.getContext('2d');
      if (context) drawSegment(context, stroke, from);
      const by = value.stroke.by;
      const last = value.stroke.points.at(-1);
      if (by && by !== me.id && last)
        setPens((current) => ({ ...current, [by]: { x: last[0], y: last[1], at: Date.now() } }));
    };
    const onStrokes = (value: Scope & { strokes: Stroke[] }) => {
      if (!sameScope(value, scope)) return;
      strokes.current = new Map(value.strokes.map((stroke) => [stroke.id, stroke]));
      redraw();
    };
    const onPeople = (value: Scope & People) => {
      if (sameScope(value, scope)) setPeople({ drawers: value.drawers, requests: value.requests });
    };
    socket.on('board:points', onPoints);
    socket.on('board:strokes', onStrokes);
    socket.on('board:people', onPeople);
    return () => {
      active = false;
      socket.off('board:points', onPoints);
      socket.off('board:strokes', onStrokes);
      socket.off('board:people', onPeople);
      socket.emit('board:leave', scope);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, socket, scope.type, scope.id]);

  /** Sends the points drawn since the last chunk (also the first point, so others see a tap). */
  const flush = () => {
    const current = drawing.current;
    if (!current || !socket || current.sent >= current.stroke.points.length) return;
    const points = current.stroke.points.slice(current.sent, current.sent + 400);
    current.sent += points.length;
    // `by` stays here: the host sets it from who's connected (and refuses a line that names someone).
    const { by: _by, ...stroke } = current.stroke;
    socket.emit('board:points', { ...scope, stroke: { ...stroke, points } });
  };
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(flush, 50);
    return () => window.clearInterval(timer);
  });

  const pointOf = (event: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    const clamp = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 10000) / 10000;
    return [clamp((event.clientX - box.left) / box.width), clamp((event.clientY - box.top) / box.height)];
  };
  const extend = (point: Point) => {
    const current = drawing.current;
    const context = canvas.current?.getContext('2d');
    if (!current || !context) return;
    current.stroke.points.push(point);
    drawSegment(context, current.stroke, current.stroke.points.length - 1);
  };

  const saveBoard = () => {
    const file = new Blob([JSON.stringify({ orbitBoard: 1, strokes: [...strokes.current.values()] })], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(file);
    saveFile(url, `${title.replace(/[^\w -]+/g, '').trim() || 'Whiteboard'}.orbitboard`);
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };
  const loadBoard = async (file: File | undefined) => {
    if (!file || !socket) return;
    try {
      const value = JSON.parse(await file.text()) as { orbitBoard?: number; strokes?: Stroke[] };
      if (value.orbitBoard !== 1 || !Array.isArray(value.strokes)) throw new Error('not a board');
      socket.emit('board:load', { ...scope, strokes: value.strokes });
      notify('Board loaded for everyone.');
    } catch {
      notify('That is not an Orbit whiteboard file.');
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Whiteboard · ${title}`}
      className="whiteboard-dialog"
    >
      {/* 0.68.5: a design choice — boards stay, and say plainly that they aren't end-to-end encrypted. */}
      <p className="settings-help whiteboard-note">
        Whiteboards aren’t end-to-end encrypted: the server sees the drawings.
      </p>
      <div className="whiteboard-tools" role="toolbar" aria-label="Whiteboard tools">
        {canDraw ? (
          <>
            <Button
              type="button"
              className={`secondary-button${tool === 'pen' ? ' active' : ''}`}
              aria-pressed={tool === 'pen'}
              onClick={() => setTool('pen')}
            >
              <Pencil size={16} /> Pen
            </Button>
            <Button
              type="button"
              className={`secondary-button${tool === 'eraser' ? ' active' : ''}`}
              aria-pressed={tool === 'eraser'}
              onClick={() => setTool('eraser')}
            >
              <Eraser size={16} /> Eraser
            </Button>
            {COLORS.map((value) => (
              <button
                key={value}
                type="button"
                className="whiteboard-swatch"
                style={{ background: value }}
                aria-label={`Colour ${value}`}
                aria-pressed={tool === 'pen' && color === value}
                onClick={() => {
                  setColor(value);
                  setTool('pen');
                }}
              />
            ))}
            <input
              type="color"
              aria-label="Another colour"
              value={color.toLowerCase()}
              onChange={(event) => {
                setColor(event.target.value.toUpperCase());
                setTool('pen');
              }}
            />
            <label className="whiteboard-size">
              Size
              <input
                type="range"
                min={1}
                max={30}
                value={size}
                onChange={(event) => setSize(Number(event.target.value))}
              />
            </label>
          </>
        ) : people.requests.includes(me.id) ? (
          <span className="settings-help">You asked to draw. A moderator can let you.</span>
        ) : (
          <Button
            type="button"
            className="primary-button"
            disabled={!joined}
            onClick={() => socket?.emit('board:request', scope)}
          >
            <Hand size={16} /> Request to draw
          </Button>
        )}
        <span className="header-spacer" />
        <Button type="button" className="secondary-button" disabled={!joined} onClick={saveBoard}>
          <Download size={16} /> Save to file
        </Button>
        {moderator && (
          <>
            <input
              ref={fileInput}
              type="file"
              accept=".orbitboard,application/json"
              hidden
              onChange={(event) => {
                void loadBoard(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
            <Button type="button" className="secondary-button" onClick={() => fileInput.current?.click()}>
              <Upload size={16} /> Load file
            </Button>
            <Button
              type="button"
              className="secondary-button"
              onClick={() => socket?.emit('board:clear', scope)}
            >
              <Trash2 size={16} /> Clear
            </Button>
          </>
        )}
      </div>
      <div className="whiteboard-stage">
        <canvas
          ref={canvas}
          className="whiteboard-canvas"
          width={WIDTH}
          height={HEIGHT}
          data-can-draw={canDraw || undefined}
          aria-label={canDraw ? 'Whiteboard — draw here' : 'Whiteboard'}
          onPointerDown={(event) => {
            setHover(null);
            if (!canDraw || !joined) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            drawing.current = {
              stroke: { id: strokeId(), color, size, tool, points: [], by: me.id },
              sent: 0,
            };
            extend(pointOf(event));
          }}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            pointer.current = {
              x: event.clientX - box.left,
              y: event.clientY - box.top,
              scale: box.width / WIDTH,
            };
            placeCursor();
            if (drawing.current) {
              extend(pointOf(event));
              return;
            }
            // Who drew the line under the pointer, at most once a frame.
            const point = pointOf(event);
            const at = { x: pointer.current.x, y: pointer.current.y };
            cancelAnimationFrame(hoverFrame.current);
            hoverFrame.current = requestAnimationFrame(() => {
              const by = authorAt(strokes.current.values(), point);
              setHover(by ? { ...at, name: by === me.id ? 'you' : nameOf(by) } : null);
            });
          }}
          onPointerLeave={() => {
            pointer.current = null;
            placeCursor();
            cancelAnimationFrame(hoverFrame.current);
            setHover(null);
          }}
          onPointerUp={() => {
            flush();
            const finished = drawing.current;
            if (finished) strokes.current.set(finished.stroke.id, finished.stroke);
            drawing.current = null;
          }}
          onPointerCancel={() => {
            flush();
            drawing.current = null;
          }}
        />
        <div ref={cursor} className="whiteboard-cursor" aria-hidden="true" />
        {Object.entries(pens).map(([id, pen]) => (
          <span
            key={id}
            className="whiteboard-pen-tag"
            style={{ left: `${pen.x * 100}%`, top: `${pen.y * 100}%` }}
            aria-hidden="true"
          >
            {nameOf(id)}
          </span>
        ))}
        {hover && (
          <span className="whiteboard-author" role="tooltip" style={{ left: hover.x, top: hover.y }}>
            Drawn by {hover.name}
          </span>
        )}
      </div>
      {moderator && !openBoard && (people.requests.length > 0 || people.drawers.length > 0) && (
        <div className="whiteboard-people">
          {people.requests.map((id) => (
            <div key={id} className="whiteboard-person">
              <span>{nameOf(id)} asks to draw</span>
              <Button
                type="button"
                className="primary-button"
                onClick={() => socket?.emit('board:allow', { ...scope, userId: id, allow: true })}
              >
                Allow
              </Button>
              <Button
                type="button"
                className="secondary-button"
                onClick={() => socket?.emit('board:allow', { ...scope, userId: id, allow: false })}
              >
                Deny
              </Button>
            </div>
          ))}
          {people.drawers.map((id) => (
            <div key={id} className="whiteboard-person">
              <span>{nameOf(id)} can draw</span>
              <Button
                type="button"
                className="secondary-button"
                onClick={() => socket?.emit('board:allow', { ...scope, userId: id, allow: false })}
              >
                Stop them drawing
              </Button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
