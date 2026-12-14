/**
 * 0.71.3: a phone or tablet's browser (touch only, no mouse): no key to hold for push-to-talk, no keyboard shortcuts.
 * Never the desktop app, whose push-to-talk and shortcuts work from anywhere. On its own so modules that load without
 * a page (i18n in node tests) can ask too.
 */
export const TOUCH_ONLY =
  typeof window !== 'undefined' &&
  !window.nexusDesktop &&
  typeof matchMedia === 'function' &&
  matchMedia('(hover: none) and (pointer: coarse)').matches;
