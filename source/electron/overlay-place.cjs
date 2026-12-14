// 0.67.3 (report 4): where the in-game overlay's window goes. The person picks a place in Settings (a corner, the
// right side, or anywhere); the page sends it as two numbers, 0–1 from the left and from the top of the screen.
const OVERLAY_SIZE = { width: 300, height: 480 };
const EDGE = 12;
/** 0–1, or `fallback` for anything that isn't a number. */
const share = (value, fallback) =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : fallback;
/** What the page sent, made safe. The default is the middle of the right side. */
const overlayPlace = (x, y) => ({ x: share(x, 1), y: share(y, 0.5) });
/** The window's top-left corner inside `area` (a display's work area), always wholly on it. */
function overlayPosition(area, place) {
  const room = (length, size) => Math.max(0, length - size - EDGE * 2);
  return {
    x: area.x + EDGE + Math.round(room(area.width, OVERLAY_SIZE.width) * place.x),
    y: area.y + EDGE + Math.round(room(area.height, OVERLAY_SIZE.height) * place.y),
  };
}
module.exports = { OVERLAY_SIZE, overlayPlace, overlayPosition };
