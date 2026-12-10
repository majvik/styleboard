export const MAX_ARTBOARD_SIDE = 65_536;
export const LEGACY_ARTBOARD_SIDE = 20_000;
const MIN_ARTBOARD_SIDE = 1_000;
const GRID = 16;

export type CanvasSize = { w: number; h: number };
export type CloudArtboard = { width: number; height: number };
export type CanvasBoard = 'moodboard' | 'styleboard';
export type GridTile = { gx: number; gy: number; gw: number; gh: number };

export const CANVAS_RATIO: Record<CanvasBoard, CanvasSize> = {
  moodboard: { w: 16, h: 9 }, styleboard: { w: 1, h: 1 },
};

export function proportionalSize(board: CanvasBoard, units: number): CanvasSize {
  const ratio = CANVAS_RATIO[board];
  return { w: units * ratio.w, h: units * ratio.h };
}

export function validCanvasSize(board: CanvasBoard, size: CanvasSize) {
  const minimum = board === 'styleboard' ? 1920 : MIN_ARTBOARD_SIDE;
  const ratio = CANVAS_RATIO[board];
  return [size.w, size.h].every(value => Number.isSafeInteger(value) && value >= minimum && value <= MAX_ARTBOARD_SIDE)
    && size.w * ratio.h === size.h * ratio.w;
}

export function sameCanvasSize(a: CanvasSize, b: CanvasSize) {
  return a.w === b.w && a.h === b.h;
}

export function canvasFromCloud(board: CanvasBoard, artboard?: CloudArtboard): CanvasSize | undefined {
  if (!artboard) return;
  const candidate = { w: artboard.width, h: artboard.height };
  return validCanvasSize(board, candidate) ? candidate : undefined;
}

export function canvasToCloud(size: CanvasSize): CloudArtboard {
  return { width: size.w, height: size.h };
}

export function fitsCanvas(size: CanvasSize, items: readonly GridTile[]) {
  const columns = Math.floor(size.w / GRID);
  const rows = Math.floor(size.h / GRID);
  return items.every(({ gx, gy, gw, gh }) => [gx, gy, gw, gh].every(Number.isSafeInteger)
    && gx >= 0 && gy >= 0 && gw >= 1 && gh >= 1 && gx <= columns - gw && gy <= rows - gh);
}

/** For an explicit Save only. Keeps old item positions; never rewrites data on read. */
export function containingCanvas(board: CanvasBoard, size: CanvasSize, items: readonly GridTile[]): CanvasSize | null {
  if (fitsCanvas(size, items)) return size;
  let width = size.w;
  let height = size.h;
  for (const { gx, gy, gw, gh } of items) {
    if (![gx, gy, gw, gh].every(Number.isSafeInteger) || gx < 0 || gy < 0 || gw < 1 || gh < 1) return null;
    width = Math.max(width, (gx + gw) * GRID);
    height = Math.max(height, (gy + gh) * GRID);
  }
  const ratio = CANVAS_RATIO[board];
  const next = proportionalSize(board, Math.ceil(Math.max(width / ratio.w, height / ratio.h)));
  return validCanvasSize(board, next) ? next : null;
}

export function mergeCanvasSizes(base: CanvasSize, local: CanvasSize, remote?: CanvasSize) {
  if (!remote || sameCanvasSize(base, remote) || sameCanvasSize(local, remote)) return { size: local, conflict: false };
  if (sameCanvasSize(base, local)) return { size: remote, conflict: false };
  return { size: local, conflict: true };
}

export function needsModernArtboard(size: CanvasSize) {
  return Math.max(size.w, size.h) > LEGACY_ARTBOARD_SIDE;
}
