// 0.62 (Day 1 #9): mark up a picture before sending it — crop, draw on it, blur parts out.
// 0.62.1 (report 11): effects (colour filters), and pictures already in a chat open here too (the pencil on them).
// 0.62.3 (report 4): roomier, the tools as one bar, and the filters always shown under the picture with a preview each.
// 0.65 (Day 1): "Draw something" — the same editor on a blank white page (pen, sizes, eraser), sent as a picture.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Crop, Droplet, Eraser, Pencil, RotateCcw, Undo2 } from 'lucide-react';
import { Button } from './ui/button';
import { Modal } from './ui/Modal';

type Rect = { x: number; y: number; w: number; h: number };
type Op = { kind: 'draw'; color: string; size: number; points: [number, number][] } | { kind: 'blur'; rect: Rect };
const COLORS = ['#ff4d6d', '#ffd43b', '#4dabf7', '#ffffff', '#111111'];
const DRAWING_COLORS = ['#111111', '#ff4d6d', '#ff922b', '#ffd43b', '#51cf66', '#4dabf7', '#9775fa', '#f783ac', '#8d6e63'];
/** A blank drawing page, and its pen sizes. */
const PAGE = { width: 1200, height: 800, paper: '#ffffff' };
const PEN_SIZES = [
  { name: 'Thin', size: 4 },
  { name: 'Medium', size: 9 },
  { name: 'Thick', size: 18 },
];
/** Effects: a canvas filter on the picture itself (drawing and blur go on top). */
export const EFFECTS: { name: string; filter: string }[] = [
  { name: 'None', filter: 'none' },
  { name: 'Bright', filter: 'brightness(1.2) contrast(1.05)' },
  { name: 'Vivid', filter: 'saturate(1.6) contrast(1.1)' },
  { name: 'Warm', filter: 'sepia(0.3) saturate(1.3) hue-rotate(-10deg)' },
  { name: 'Cool', filter: 'saturate(1.1) hue-rotate(15deg) brightness(1.05)' },
  { name: 'Black & white', filter: 'grayscale(1) contrast(1.1)' },
  { name: 'Old photo', filter: 'sepia(0.8) contrast(0.95) brightness(1.05)' },
  { name: 'Fade', filter: 'contrast(0.8) brightness(1.1) saturate(0.7)' },
];
/** Big pictures are edited (and sent) at most this wide or tall. */
const MAX_SIDE = 2560;

const normal = (a: [number, number], b: [number, number]): Rect => ({
  x: Math.min(a[0], b[0]),
  y: Math.min(a[1], b[1]),
  w: Math.abs(a[0] - b[0]),
  h: Math.abs(a[1] - b[1]),
});

/** Blurs a part of the picture for good: shrunk to a few blocks, then smoothed back up (it can't be undone later). */
export function blurRect(context: CanvasRenderingContext2D, rect: Rect) {
  const w = Math.max(1, Math.round(rect.w));
  const h = Math.max(1, Math.round(rect.h));
  if (w < 2 || h < 2) return;
  const small = document.createElement('canvas');
  small.width = Math.max(1, Math.round(w / 14));
  small.height = Math.max(1, Math.round(h / 14));
  const shrink = small.getContext('2d');
  if (!shrink) return;
  shrink.drawImage(context.canvas, rect.x, rect.y, w, h, 0, 0, small.width, small.height);
  context.save();
  context.imageSmoothingEnabled = true;
  context.filter = 'blur(4px)';
  context.beginPath();
  context.rect(rect.x, rect.y, w, h);
  context.clip();
  context.drawImage(small, 0, 0, small.width, small.height, rect.x - 4, rect.y - 4, w + 8, h + 8);
  context.restore();
}

/** The picture (or the blank page when there's none) with every change on it. */
function paint(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement | null,
  width: number,
  height: number,
  ops: Op[],
  filter = 'none',
) {
  context.save();
  context.filter = filter;
  if (image) context.drawImage(image, 0, 0, width, height);
  else {
    context.fillStyle = PAGE.paper;
    context.fillRect(0, 0, width, height);
  }
  context.restore();
  for (const op of ops) {
    if (op.kind === 'blur') {
      blurRect(context, op.rect);
      continue;
    }
    context.strokeStyle = op.color;
    context.lineWidth = op.size;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    op.points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
    context.stroke();
  }
}

export function ImageMarkup({
  src,
  name,
  mime,
  drawing = false,
  onSave,
  onClose,
}: {
  /** The picture to edit; leave it out with `drawing` for a blank page. */
  src?: string;
  name: string;
  mime: string;
  /** "Draw something": a blank page with only the pen and the eraser. */
  drawing?: boolean;
  onSave: (file: File) => void;
  onClose: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [tool, setTool] = useState<'draw' | 'erase' | 'blur' | 'crop'>('draw');
  const [effect, setEffect] = useState(EFFECTS[0]);
  const [color, setColor] = useState(drawing ? DRAWING_COLORS[0] : COLORS[0]);
  const [penSize, setPenSize] = useState(PEN_SIZES[1]);
  const [ops, setOps] = useState<Op[]>([]);
  const [crop, setCrop] = useState<Rect | null>(null);
  const drag = useRef<{ start: [number, number]; now: [number, number]; op?: Op } | null>(null);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!src) return;
    const picture = new window.Image();
    picture.onload = () => setImage(picture);
    picture.src = src;
  }, [src]);
  const ready = drawing || !!image;
  const scale = image ? Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight)) : 1;
  const width = drawing ? PAGE.width : image ? Math.round(image.naturalWidth * scale) : 0;
  const height = drawing ? PAGE.height : image ? Math.round(image.naturalHeight * scale) : 0;

  // Draws the picture and every change; while dragging, the box or line being made too.
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !ready) return;
    const current = drag.current;
    paint(context, image, width, height, current?.op ? [...ops, current.op] : ops, effect.filter);
    const box =
      current && !current.op ? normal(current.start, current.now) : tool === 'crop' ? crop : null;
    if (box) {
      context.save();
      context.strokeStyle = '#fff';
      context.setLineDash([8, 6]);
      context.lineWidth = Math.max(2, width / 400);
      context.strokeRect(box.x, box.y, box.w, box.h);
      context.restore();
    }
  });

  const at = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return [
      ((event.clientX - bounds.left) / bounds.width) * width,
      ((event.clientY - bounds.top) / bounds.height) * height,
    ];
  };
  const down = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = at(event);
    // On the drawing page the eraser is a pen in the paper's colour.
    const size = drawing ? penSize.size * (tool === 'erase' ? 2.5 : 1) : Math.max(3, width / 250);
    drag.current = {
      start: point,
      now: point,
      op:
        tool === 'draw' || tool === 'erase'
          ? { kind: 'draw', color: tool === 'erase' ? PAGE.paper : color, size, points: [point] }
          : undefined,
    };
    redraw((n) => n + 1);
  };
  const move = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const current = drag.current;
    if (!current) return;
    current.now = at(event);
    if (current.op?.kind === 'draw') current.op.points.push(current.now);
    redraw((n) => n + 1);
  };
  const up = () => {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    const box = normal(current.start, current.now);
    if (current.op) setOps((list) => [...list, current.op!]);
    else if (box.w > 4 && box.h > 4) {
      if (tool === 'blur') setOps((list) => [...list, { kind: 'blur', rect: box }]);
      else setCrop(box);
    }
    redraw((n) => n + 1);
  };

  function save() {
    if (!ready) return;
    // Painted again off screen, without the dashed crop box.
    const full = document.createElement('canvas');
    full.width = width;
    full.height = height;
    const fullContext = full.getContext('2d');
    const area = crop ?? { x: 0, y: 0, w: width, h: height };
    const out = document.createElement('canvas');
    out.width = Math.round(area.w);
    out.height = Math.round(area.h);
    const context = out.getContext('2d');
    if (!fullContext || !context) return;
    paint(fullContext, image, width, height, ops, effect.filter);
    context.drawImage(full, area.x, area.y, area.w, area.h, 0, 0, out.width, out.height);
    const type = mime === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    out.toBlob(
      (blob) => {
        if (!blob) return;
        const base = name.replace(/\.[^.]+$/, '') || 'picture';
        onSave(new File([blob], `${base}.${type === 'image/jpeg' ? 'jpg' : 'png'}`, { type }));
      },
      type,
      0.92,
    );
  }

  const tools = drawing
    ? ([
        { id: 'draw', label: 'Pen', icon: <Pencil size={15} />, hint: 'Drag on the page to draw.' },
        { id: 'erase', label: 'Eraser', icon: <Eraser size={15} />, hint: 'Drag over what to rub out.' },
      ] as const)
    : ([
        { id: 'draw', label: 'Draw', icon: <Pencil size={15} />, hint: 'Drag on the picture to draw.' },
        { id: 'blur', label: 'Blur', icon: <Droplet size={15} />, hint: 'Drag over what to hide — it is blurred for good.' },
        { id: 'crop', label: 'Crop', icon: <Crop size={15} />, hint: 'Drag over the part to keep.' },
      ] as const);
  const changed = !!ops.length || !!crop || effect !== EFFECTS[0];
  const palette = drawing ? DRAWING_COLORS : COLORS;
  return (
    <Modal
      open
      onOpenChange={(open) => !open && onClose()}
      title={drawing ? 'Draw something' : 'Edit picture'}
      className={`image-markup-dialog${drawing ? ' image-markup-drawing' : ''}`}
    >
      <div className="image-markup-bar">
        <div className="image-markup-tools" role="toolbar" aria-label="Picture tools">
          {tools.map((choice) => (
            <Button key={choice.id} aria-pressed={tool === choice.id} onClick={() => setTool(choice.id)}>
              {choice.icon} {choice.label}
            </Button>
          ))}
        </div>
        {drawing && (
          <div className="image-markup-sizes" role="group" aria-label="Pen size">
            {PEN_SIZES.map((choice) => (
              <button
                key={choice.name}
                type="button"
                className="image-markup-size"
                aria-label={`${choice.name} pen`}
                title={`${choice.name} pen`}
                aria-pressed={penSize === choice}
                onClick={() => setPenSize(choice)}
              >
                <i style={{ width: 4 + choice.size / 1.5, height: 4 + choice.size / 1.5 }} />
              </button>
            ))}
          </div>
        )}
        {tool === 'draw' && (
          <div className="image-markup-colours" role="group" aria-label="Pen colour">
            {palette.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className="image-markup-swatch"
                aria-label={`Colour ${swatch}`}
                aria-pressed={color === swatch}
                style={{ background: swatch }}
                onClick={() => setColor(swatch)}
              />
            ))}
          </div>
        )}
        <span className="image-markup-spacer" />
        <Button
          className="secondary-button"
          disabled={!ops.length && !crop}
          onClick={() => (crop && tool === 'crop' ? setCrop(null) : setOps((list) => list.slice(0, -1)))}
        >
          <Undo2 size={15} /> Undo
        </Button>
        <Button
          className="secondary-button"
          disabled={!changed}
          onClick={() => {
            setOps([]);
            setCrop(null);
            setEffect(EFFECTS[0]);
          }}
        >
          <RotateCcw size={15} /> Start over
        </Button>
      </div>
      <p className="image-markup-hint">{tools.find((choice) => choice.id === tool)?.hint}</p>
      <div className="image-markup-stage">
        {ready ? (
          <canvas
            ref={canvas}
            width={width}
            height={height}
            data-tool={tool}
            aria-label={`${drawing ? 'Drawing page' : `Picture ${name}`}: ${tools.find((choice) => choice.id === tool)?.hint}`}
            onPointerDown={down}
            onPointerMove={move}
            onPointerUp={up}
            onPointerCancel={up}
          />
        ) : (
          <p>Loading…</p>
        )}
      </div>
      {!drawing && (
        <>
          <h4 className="image-markup-heading">Filters</h4>
          <div className="image-markup-filters" role="group" aria-label="Filters">
            {EFFECTS.map((choice) => (
              <button
                key={choice.name}
                type="button"
                className="image-markup-filter"
                aria-pressed={effect === choice}
                onClick={() => setEffect(choice)}
              >
                {/* The same filter the picture gets, on a small copy, so you see it before you pick it. */}
                <img src={src} alt="" style={{ filter: choice.filter }} draggable={false} />
                <span>{choice.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="dialog-actions">
        <Button className="secondary-button" onClick={onClose}>
          Cancel
        </Button>
        <Button className="primary-button" disabled={!ready || !changed} onClick={save}>
          {drawing ? 'Add to message' : 'Use this picture'}
        </Button>
      </div>
    </Modal>
  );
}
