// 0.70 (phones, step 1): Orbit in a phone's browser, or added to its home screen as an app.
import { useEffect, useRef } from 'react';

/**
 * One column below this width: the list, or what's open (phone.css uses the same query). 0.80.3: and a phone held
 * sideways (wider, but under 500 px tall, touch only), which got the desktop's two columns in a strip of screen.
 */
export const PHONE_QUERY = '(max-width: 700px), (max-height: 500px) and (hover: none) and (pointer: coarse)';

// 0.70.7 (a tester's report): the phone's Back closes the newest thing that's open — a picture, a menu, a dialog,
// then the open chat — instead of leaving Orbit. Each open thing adds one history step; Back takes the top one.
const backStack: { close: () => void }[] = [];
let ignorePops = 0;
// 0.74.1: steps for things opened while a Back is on its way. A browser fixes where a Back lands when it's asked
// for, so a step added before it lands is jumped over — and the next Back left Orbit (Done after the tour skipped).
let laterSteps = 0;
let listening = false;
const addStep = () => window.history.pushState({ orbitPhone: true }, '');
const onPop = () => {
  if (ignorePops > 0) {
    ignorePops--;
    for (; !ignorePops && laterSteps > 0; laterSteps--) addStep();
  } else backStack.pop()?.close();
};

/** On a phone, while `open`, the phone's Back calls `close` (newest first). */
export function useBackCloses(open: boolean, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open || !window.matchMedia?.(PHONE_QUERY).matches) return; // ?.: the unit tests' window has none
    if (!listening) window.addEventListener('popstate', onPop);
    listening = true;
    const entry = { close: () => latest.current() };
    // After a reload Orbit's step from before is still on top: use it rather than adding a second. Not while a Back
    // is on its way (something just closed): that step is about to go.
    const stale =
      !backStack.length &&
      !ignorePops &&
      (window.history.state as { orbitPhone?: boolean } | null)?.orbitPhone;
    if (!stale && ignorePops) laterSteps++;
    else if (!stale) addStep();
    backStack.push(entry);
    return () => {
      const at = backStack.indexOf(entry);
      if (at < 0) return; // Back closed it: its step is gone already
      // Closed another way (its X, a tap outside, the chat went away): take its step back, so the next Back isn't dead.
      backStack.splice(at, 1);
      if (laterSteps > 0) {
        laterSteps--; // its step was never added
        return;
      }
      ignorePops++;
      window.history.back();
    };
  }, [open]);
}
/** A bit longer than Android's own long press, so its menu event comes first there. */
const HOLD_MS = 600;
const MOVE_PX = 10;

/**
 * Touch screens: holding a finger down opens the menu a right-click opens. Android sends that event itself; iPhones
 * don't, so it's sent here — and the tap that would follow when the finger lifts is dropped.
 */
export function installLongPress() {
  let timer = 0;
  let start: { x: number; y: number; target: EventTarget } | null = null;
  let fired = false;
  const cancel = () => {
    window.clearTimeout(timer);
    start = null;
  };
  document.addEventListener(
    'touchstart',
    (event) => {
      fired = false;
      if (event.touches.length !== 1 || !event.target) return cancel();
      const touch = event.touches[0];
      start = { x: touch.clientX, y: touch.clientY, target: event.target };
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!start) return;
        fired = true;
        start.target.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: start.x,
            clientY: start.y,
          }),
        );
        start = null;
      }, HOLD_MS);
    },
    { passive: true },
  );
  document.addEventListener(
    'touchmove',
    (event) => {
      const touch = event.touches[0];
      if (start && touch && Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > MOVE_PX) cancel();
    },
    { passive: true },
  );
  document.addEventListener('touchend', (event) => {
    cancel();
    if (fired) event.preventDefault(); // no tap after the menu opened
  });
  document.addEventListener('touchcancel', cancel, { passive: true });
  // The phone sent its own (Android): don't send a second.
  document.addEventListener('contextmenu', (event) => event.isTrusted && cancel(), true);
}

/**
 * The on-screen keyboard: the page is sized to what's left above it, so the message box stays in sight. (Android's
 * Chrome shrinks the page itself — see the viewport tag in index.html; iPhones only shrink this "visual viewport".)
 */
export function followVisualViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  // × scale: a pinch-zoom shrinks the visual viewport too, and must not shrink the page with it.
  const update = () => {
    const style = document.documentElement.style;
    style.setProperty('--orbit-viewport-height', `${Math.round(viewport.height * viewport.scale)}px`);
    // 0.82.1: an iPhone also slides what you see down by the keyboard's height (the page is shorter than the
    // screen, so it can't scroll): the page follows, or the message box showed at the top with black below it.
    style.setProperty(
      '--orbit-viewport-top',
      `${viewport.scale === 1 ? Math.round(viewport.offsetTop) : 0}px`,
    );
  };
  update();
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
}
