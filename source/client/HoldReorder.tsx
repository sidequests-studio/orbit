// 0.50: press and hold a server or pinned chat in the top bar, then drag it to a new place; the
// others slide out of the way. A quick click still just opens it.
// 0.53 (#11): the drag starts where the pointer is when the hold ends (not where it was pressed — the
// tab used to jump), moving before the hold ends cancels it, and the tab stays inside the bar on its axis.
import { useRef, type ReactNode, type RefObject } from 'react';
import { Reorder, useDragControls } from 'motion/react';

const HOLD_MS = 220;
/** 0.59 bugs (#2.6): tells the tab underline (skinMotion) that tabs are moving. */
const railMoved = () => window.dispatchEvent(new Event('nx-rail-moved'));
/** Moving further than this before the hold ends means scrolling or clicking, not dragging. */
const HOLD_SLOP_PX = 6;

export function HoldReorderItem({
  value,
  className,
  children,
  onDragEnd,
  onContextMenu,
  bounds,
  ...rest
}: {
  value: string;
  className?: string;
  children: ReactNode;
  onDragEnd: () => void;
  onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
  role?: string;
  /** The strip the item may not leave while dragging. */
  bounds?: RefObject<HTMLElement | null>;
}) {
  const controls = useDragControls();
  const element = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragged = useRef(false);
  const pressed = useRef<{ x: number; y: number; latest: PointerEvent } | null>(null);
  const cancel = () => {
    clearTimeout(timer.current);
    pressed.current = null;
  };
  return (
    <Reorder.Item
      ref={element}
      as="div"
      value={value}
      className={className}
      drag="x"
      dragListener={false}
      dragControls={controls}
      dragConstraints={bounds}
      // Session-1 fix (#13): in a scrolled strip the tab's place is measured with the scroll and the strip's
      // edges without it, so the limits were off by the scroll: the tab stuck, then slid out of sight.
      onMeasureDragConstraints={(limits) => {
        const shift = bounds?.current?.scrollLeft ?? 0;
        return { ...limits, left: limits.left + shift, right: limits.right + shift };
      }}
      dragElastic={0.06}
      dragMomentum={false}
      layout="position"
      transition={{ type: 'spring', stiffness: 520, damping: 38 }}
      whileDrag={{ scale: 1.07, zIndex: 20 }}
      onDrag={railMoved}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragged.current = false;
        pressed.current = { x: event.clientX, y: event.clientY, latest: event.nativeEvent };
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
          const press = pressed.current;
          pressed.current = null;
          if (!press) return;
          dragged.current = true;
          controls.start(press.latest);
        }, HOLD_MS);
      }}
      onPointerMove={(event) => {
        const press = pressed.current;
        if (!press) return;
        if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > HOLD_SLOP_PX) cancel();
        else press.latest = event.nativeEvent;
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onDragEnd={() => {
        onDragEnd();
        railMoved();
        // The click that ends a drag shouldn't also open the item.
        setTimeout(() => (dragged.current = false), 0);
        // Once it has settled in its new place, scroll the strip so it's in view (#13).
        setTimeout(
          () => element.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }),
          400,
        );
      }}
      onClickCapture={(event) => {
        if (!dragged.current) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={onContextMenu}
      {...rest}
    >
      {children}
    </Reorder.Item>
  );
}

export const ReorderGroup = Reorder.Group;
