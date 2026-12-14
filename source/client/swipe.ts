// 0.71: phone swipes — right across a chat goes back, left on a message replies. Feedback: "Make a swipe right in a
// chat take me back And make a swipe left on a message be a reply with a nice animation and a small haptic thing for
// when it clicks on the reply, when I let my finger go it should reply".
import { useEffect, useRef, type RefObject } from 'react';

/** How far a finger moves before the swipe counts as sideways (or not). */
const DECIDE_PX = 12;
/** Past the mark the element follows the finger more slowly. */
const RESISTANCE = 0.35;
const SETTLE_MS = 180;
const TOUCH_SCREEN = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

/** Touches that belong to something else: typing, sliders, and anything that scrolls sideways itself. */
function ownsSideways(target: EventTarget | null, root: HTMLElement) {
  for (
    let node = target instanceof Element ? target : null;
    node && node !== root;
    node = node.parentElement
  ) {
    if (node.matches('input, textarea, select, [contenteditable="true"], [data-no-swipe]')) return true;
    if (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX))
      return true;
  }
  return false;
}

/**
 * Dragging the element sideways in `direction` moves it with the finger; past `distance` the phone ticks once
 * (`data-swipe="past"`), and letting go there runs `onSwipe`. `--swipe-progress` (0–1) is set for decorations.
 */
export function useSwipe(
  ref: RefObject<HTMLElement | null>,
  direction: 'left' | 'right',
  distance: number,
  onSwipe: () => void,
  enabled = true,
) {
  const latest = useRef(onSwipe);
  latest.current = onSwipe;
  useEffect(() => {
    const element = ref.current;
    if (!element || !enabled || !TOUCH_SCREEN) return;
    const sign = direction === 'left' ? -1 : 1;
    let start: { x: number; y: number } | null = null;
    let sideways = false;
    let past = false;
    const show = (offset: number) => {
      const reach = Math.abs(offset);
      const shown = reach <= distance ? reach : distance + (reach - distance) * RESISTANCE;
      element.style.translate = `${sign * shown}px 0`;
      element.style.setProperty('--swipe-progress', String(Math.min(1, reach / distance)));
      const nowPast = reach >= distance;
      if (nowPast && !past) navigator.vibrate?.(12);
      past = nowPast;
      element.dataset.swipe = past ? 'past' : 'drag';
    };
    const finish = (event: TouchEvent) => {
      const run = sideways && past && event.type === 'touchend'; // a cancelled touch (the phone took it) does nothing
      start = null;
      sideways = false;
      past = false;
      if (!element.dataset.swipe) return;
      element.style.transition = `translate ${SETTLE_MS}ms ease`;
      clear();
      settle = window.setTimeout(() => (element.style.transition = ''), SETTLE_MS);
      if (run) latest.current();
    };
    let settle = 0;
    const clear = () => {
      element.style.translate = '';
      element.style.removeProperty('--swipe-progress');
      delete element.dataset.swipe;
    };
    const down = (event: TouchEvent) => {
      if (event.touches.length !== 1 || ownsSideways(event.target, element)) return void (start = null);
      start = { x: event.touches[0].clientX, y: event.touches[0].clientY };
      sideways = false;
    };
    const move = (event: TouchEvent) => {
      if (!start) return;
      const dx = event.touches[0].clientX - start.x;
      const dy = event.touches[0].clientY - start.y;
      if (!sideways) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) < DECIDE_PX) return;
        // Up/down scrolls, the other way belongs to someone else (the chat's back swipe, a message's reply).
        if (Math.abs(dx) < Math.abs(dy) * 1.2 || Math.sign(dx) !== sign) return void (start = null);
        sideways = true;
      }
      if (event.cancelable) event.preventDefault(); // no scrolling while it slides
      show(Math.max(0, dx * sign));
    };
    element.addEventListener('touchstart', down, { passive: true });
    element.addEventListener('touchmove', move, { passive: false });
    element.addEventListener('touchend', finish);
    element.addEventListener('touchcancel', finish);
    return () => {
      element.removeEventListener('touchstart', down);
      element.removeEventListener('touchmove', move);
      element.removeEventListener('touchend', finish);
      element.removeEventListener('touchcancel', finish);
      // Turned off mid-swipe (the message was deleted, the chat closed): put it back where it was.
      window.clearTimeout(settle);
      element.style.transition = '';
      clear();
    };
  }, [ref, direction, distance, enabled]);
}
