// 0.40 (feedback 3): crop a new profile picture before it uploads (drag to move, slider to zoom)
// and pick the shape it's cut to. Animated GIFs skip cropping so they keep moving.
// Session-1 fix (#20): banners are cropped the same way, to the profile card's wide 3:1 strip.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { AVATAR_SHAPES, AVATAR_SHAPE_LABELS, type AvatarShape } from '../shared/avatarShapes';
import { Button } from './ui/button';
import { arrowFocus } from './ui/arrowFocus';
import { Modal } from './ui/Modal';

const VIEW = 260;
const OUTPUT = 512;
const BANNER = { width: 360, height: 120, outputWidth: 1200, outputHeight: 400 };

export function ShapePicker({
  value,
  onChange,
}: {
  value: AvatarShape;
  onChange: (shape: AvatarShape) => void;
}) {
  return (
    <div className="shape-picker" role="radiogroup" aria-label="Profile picture shape" onKeyDown={arrowFocus}>
      {AVATAR_SHAPES.map((shape) => (
        <button
          key={shape}
          type="button"
          role="radio"
          aria-checked={value === shape}
          className={value === shape ? 'active' : ''}
          title={AVATAR_SHAPE_LABELS[shape]}
          onClick={() => onChange(shape)}
        >
          <span className="shape-swatch" data-shape={shape} aria-hidden="true" />
          <small>{AVATAR_SHAPE_LABELS[shape]}</small>
        </button>
      ))}
    </div>
  );
}

export function AvatarCropDialog({
  file,
  shape: initialShape,
  banner = false,
  onCancel,
  onDone,
}: {
  file: File | null;
  shape: AvatarShape;
  /** Crop a banner (a wide strip, no shape) instead of a profile picture. */
  banner?: boolean;
  onCancel: () => void;
  onDone: (cropped: File, shape: AvatarShape) => void;
}) {
  const viewWidth = banner ? BANNER.width : VIEW;
  const viewHeight = banner ? BANNER.height : VIEW;
  const [url, setUrl] = useState<string | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [shape, setShape] = useState<AvatarShape>(initialShape);
  const [busy, setBusy] = useState(false);
  const drag = useRef<{ x: number; y: number; start: { x: number; y: number } } | null>(null);
  useEffect(() => {
    setShape(initialShape);
  }, [initialShape, file]);
  useEffect(() => {
    if (!file) return;
    const next = URL.createObjectURL(file);
    setUrl(next);
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    const element = new Image();
    element.onload = () => setImage(element);
    element.src = next;
    return () => {
      URL.revokeObjectURL(next);
      setImage(null);
      setUrl(null);
    };
  }, [file]);
  // The picture always covers the frame; dragging can't leave empty space.
  const base = image ? Math.max(viewWidth / image.naturalWidth, viewHeight / image.naturalHeight) : 1;
  const scale = base * zoom;
  const width = (image?.naturalWidth ?? viewWidth) * scale;
  const height = (image?.naturalHeight ?? viewHeight) * scale;
  const clamp = (next: { x: number; y: number }) => ({
    x: Math.min(0, Math.max(viewWidth - width, next.x)),
    y: Math.min(0, Math.max(viewHeight - height, next.y)),
  });
  // Centred when it loads; zooming keeps the middle of the square where it is.
  const centred = useRef(false);
  const lastWidth = useRef(width);
  useEffect(() => {
    if (!image) return;
    const ratio = lastWidth.current ? width / lastWidth.current : 1;
    lastWidth.current = width;
    if (!centred.current) {
      centred.current = true;
      setOffset(clamp({ x: (viewWidth - width) / 2, y: (viewHeight - height) / 2 }));
    } else
      setOffset((current) =>
        clamp({
          x: viewWidth / 2 - (viewWidth / 2 - current.x) * ratio,
          y: viewHeight / 2 - (viewHeight / 2 - current.y) * ratio,
        }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, zoom]);
  useEffect(() => {
    centred.current = false;
  }, [file]);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, start: offset };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const from = drag.current;
    if (!from) return;
    setOffset(clamp({ x: from.start.x + event.clientX - from.x, y: from.start.y + event.clientY - from.y }));
  };
  async function finish() {
    if (!image || !file) return;
    setBusy(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = banner ? BANNER.outputWidth : OUTPUT;
      canvas.height = banner ? BANNER.outputHeight : OUTPUT;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not crop the picture.');
      const ratio = canvas.width / viewWidth;
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, offset.x * ratio, offset.y * ratio, width * ratio, height * ratio);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92));
      if (!blob) throw new Error('Could not crop the picture.');
      onDone(new File([blob], banner ? 'banner.webp' : 'avatar.webp', { type: 'image/webp' }), shape);
    } catch (error) {
      window.dispatchEvent(
        new CustomEvent('nexus:notify', {
          detail: error instanceof Error ? error.message : 'Could not crop the picture.',
        }),
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      open={!!file}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={banner ? 'Crop your banner' : 'Crop your profile picture'}
      className="avatar-crop-dialog"
    >
      <div className="avatar-crop">
        <div
          className="crop-viewport"
          data-shape={banner ? 'banner' : shape}
          style={{ width: viewWidth, height: viewHeight }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={() => (drag.current = null)}
          onPointerCancel={() => (drag.current = null)}
          onWheel={(event) => setZoom((current) => Math.min(4, Math.max(1, current - event.deltaY / 600)))}
        >
          {url && (
            <img
              src={url}
              alt=""
              draggable={false}
              style={{ width, height, transform: `translate(${offset.x}px, ${offset.y}px)` }}
            />
          )}
        </div>
        <label className="crop-zoom">
          <span>Zoom</span>
          <input
            type="range"
            min={1}
            max={4}
            step={0.01}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
          />
        </label>
        {banner ? (
          <p className="settings-help">Drag the picture to move it. This strip is what shows at the top of your profile.</p>
        ) : (
          <>
            <p className="settings-help">Drag the picture to move it. Pick a shape:</p>
            <ShapePicker value={shape} onChange={setShape} />
          </>
        )}
        <div className="dialog-actions">
          <Button type="button" className="secondary-button" onClick={onCancel}>
            Cancel
          </Button>
          <Button className="primary-button" disabled={!image || busy} onClick={() => void finish()}>
            {busy ? 'Saving…' : 'Use this picture'}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
