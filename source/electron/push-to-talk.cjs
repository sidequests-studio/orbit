// 0.57 (#6): push-to-talk while another window is in front. uiohook-napi sees key presses across Windows (it
// doesn't take them away from other apps); only "the push-to-talk key went down / up" leaves this module, and only
// while no Orbit window is focused — inside Orbit the page handles the key itself, so typing it in a text box
// stays typing.

const MODIFIERS = {
  ControlLeft: 'Ctrl',
  ControlRight: 'CtrlRight',
  ShiftLeft: 'Shift',
  ShiftRight: 'ShiftRight',
  AltLeft: 'Alt',
  AltRight: 'AltRight',
  MetaLeft: 'Meta',
  MetaRight: 'MetaRight',
};

/** The add-on's key number for a KeyboardEvent.code ('KeyV', 'Backquote', 'F13', …), or null. */
function keycodeFor(code, keys) {
  if (typeof code !== 'string' || !/^[A-Za-z0-9]{1,32}$/.test(code)) return null;
  const name = MODIFIERS[code] ?? code.replace(/^Key(?=[A-Z]$)/, '').replace(/^Digit(?=[0-9]$)/, '');
  return Number.isInteger(keys[name]) ? keys[name] : null;
}

/**
 * `send(down)` tells the Orbit window; `focused()` says whether an Orbit window is in front.
 * `load()` returns the add-on (required lazily, so a missing add-on never stops Orbit from starting).
 */
function createPushToTalk(send, focused, load = () => require('uiohook-napi'), onMouse = () => {}) {
  let addon = null;
  let keycode = null;
  let down = false;
  let started = false;
  // 0.62.1 (report 3): a mouse button (3 middle, 4 back, 5 forward) that clips while another window is in front.
  let mouseButton = null;
  const onMouseDown = (event) => {
    if (mouseButton !== null && event.button === mouseButton && !focused()) onMouse();
  };
  const onDown = (event) => {
    if (event.keycode !== keycode || down || focused()) return;
    down = true;
    send(true);
  };
  // Released anywhere, also after you clicked back into Orbit with the key still held.
  const onUp = (event) => {
    if (event.keycode !== keycode || !down) return;
    down = false;
    send(false);
  };
  const stop = () => {
    if (down) {
      down = false;
      send(false);
    }
    if (!started) return;
    started = false;
    addon.uIOhook.off('keydown', onDown);
    addon.uIOhook.off('keyup', onUp);
    addon.uIOhook.off('mousedown', onMouseDown);
    addon.uIOhook.stop();
  };
  /** The hook runs while either the key or the mouse button is set. */
  const run = () => {
    if (keycode === null && mouseButton === null) return stop();
    if (started) return;
    addon.uIOhook.start();
    addon.uIOhook.on('keydown', onDown);
    addon.uIOhook.on('keyup', onUp);
    addon.uIOhook.on('mousedown', onMouseDown);
    started = true;
  };
  /** Sets the key ('' = off). Returns whether the key now works in the background. */
  const set = (code) => {
    if (!code) {
      keycode = null;
      if (down) {
        down = false;
        send(false);
      }
      if (mouseButton === null) stop();
      return false;
    }
    try {
      addon ??= load();
      const next = keycodeFor(code, addon.UiohookKey);
      if (next !== keycode && down) {
        down = false;
        send(false);
      }
      keycode = next;
      run();
      return keycode !== null;
    } catch (error) {
      console.warn('Push-to-talk outside Orbit is unavailable:', error);
      keycode = null;
      return false;
    }
  };
  /** Sets the clip mouse button (3–5; null = off). Returns whether it now works in the background. */
  const setMouse = (button) => {
    try {
      mouseButton = [3, 4, 5].includes(button) ? button : null;
      if (mouseButton !== null) addon ??= load();
      if (addon) run();
      return mouseButton !== null;
    } catch (error) {
      console.warn('Mouse shortcuts outside Orbit are unavailable:', error);
      mouseButton = null;
      return false;
    }
  };
  return { set, setMouse, stop };
}

module.exports = { createPushToTalk, keycodeFor };
