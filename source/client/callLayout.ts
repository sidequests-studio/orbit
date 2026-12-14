// Where each call tile goes: an even grid, or a spotlight that matches the focused picture's
// shape with the other tiles in a strip below or beside it. Pure maths, so it is unit-tested.

export type Box = { x: number; y: number; w: number; h: number };

export const TILE_ASPECT = 16 / 9;
const roundBox = (box: Box): Box => ({
  x: Math.round(box.x),
  y: Math.round(box.y),
  w: Math.max(0, Math.floor(box.w)),
  h: Math.max(0, Math.floor(box.h)),
});

/** Grid: the biggest equal 16:9 tiles that fit, rows centred. */
export function gridBoxes(count: number, width: number, height: number, gap: number): Box[] {
  let best = { w: 0, columns: 1 };
  for (let columns = 1; columns <= Math.max(1, count); columns++) {
    const rows = Math.ceil(count / columns);
    const cellWidth = (width - gap * (columns - 1)) / columns;
    const cellHeight = (height - gap * (rows - 1)) / rows;
    const tileWidth = Math.min(cellWidth, cellHeight * TILE_ASPECT);
    if (tileWidth > best.w) best = { w: tileWidth, columns };
  }
  const w = Math.floor(best.w);
  const h = Math.floor(w / TILE_ASPECT);
  const rows = Math.ceil(count / best.columns);
  const top = (height - (rows * h + (rows - 1) * gap)) / 2;
  const boxes: Box[] = [];
  for (let index = 0; index < count; index++) {
    const row = Math.floor(index / best.columns);
    const inRow = Math.min(best.columns, count - row * best.columns);
    const left = (width - (inRow * w + (inRow - 1) * gap)) / 2;
    boxes.push(roundBox({ x: left + (index % best.columns) * (w + gap), y: top + row * (h + gap), w, h }));
  }
  return boxes;
}

/**
 * Spotlight: the focused tile as big as its own picture shape allows (no bars around it), the
 * others in a strip below or beside it — whichever leaves the spotlight bigger.
 */
export function focusBoxes(
  count: number,
  focusIndex: number,
  aspect: number,
  width: number,
  height: number,
  gap: number,
): Box[] {
  const fit = (maxWidth: number, maxHeight: number) => {
    const w = Math.max(0, Math.min(maxWidth, maxHeight * aspect));
    return { w, h: w / aspect };
  };
  const others = count - 1;
  if (others <= 0) {
    const spot = fit(width, height);
    return [roundBox({ x: (width - spot.w) / 2, y: (height - spot.h) / 2, ...spot })];
  }
  // Strip below the spotlight.
  let belowH = Math.min(150, Math.max(56, height * 0.2));
  let belowW = belowH * TILE_ASPECT;
  if (others * belowW + (others - 1) * gap > width) {
    belowW = (width - (others - 1) * gap) / others;
    belowH = belowW / TILE_ASPECT;
  }
  const spotBelow = fit(width, height - belowH - gap);
  // Strip on the right of the spotlight.
  let sideW = Math.min(240, Math.max(96, width * 0.2));
  let sideH = sideW / TILE_ASPECT;
  if (others * sideH + (others - 1) * gap > height) {
    sideH = (height - (others - 1) * gap) / others;
    sideW = sideH * TILE_ASPECT;
  }
  const spotSide = fit(width - sideW - gap, height);
  const boxes: Box[] = [];
  let strip = 0;
  if (spotSide.w * spotSide.h > spotBelow.w * spotBelow.h) {
    const left = (width - (spotSide.w + gap + sideW)) / 2;
    const stripTop = (height - (others * sideH + (others - 1) * gap)) / 2;
    for (let index = 0; index < count; index++)
      boxes.push(
        roundBox(
          index === focusIndex
            ? { x: left, y: (height - spotSide.h) / 2, ...spotSide }
            : { x: left + spotSide.w + gap, y: stripTop + strip++ * (sideH + gap), w: sideW, h: sideH },
        ),
      );
  } else {
    const top = (height - (spotBelow.h + gap + belowH)) / 2;
    const stripLeft = (width - (others * belowW + (others - 1) * gap)) / 2;
    for (let index = 0; index < count; index++)
      boxes.push(
        roundBox(
          index === focusIndex
            ? { x: (width - spotBelow.w) / 2, y: top, ...spotBelow }
            : { x: stripLeft + strip++ * (belowW + gap), y: top + spotBelow.h + gap, w: belowW, h: belowH },
        ),
      );
  }
  return boxes;
}
