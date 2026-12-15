import { BOARD_CARD_LIMIT, boardExternalUrl, localMediaKind } from './board-beta.ts';
import { screenToWorld, type Camera, type Point } from './viewport-engine.ts';

export const INTERNAL_BOARD_DRAG = 'application/x-styleboard-internal';

// During dragover browsers expose types, not file contents or URL values.
export function isBoardTransfer(types: readonly string[]) {
  return !types.includes(INTERNAL_BOARD_DRAG) &&
    types.some(type => type === 'Files' || type === 'text/uri-list' || type === 'text/plain');
}

// Snapshot the protected data store synchronously. An image drag may supply
// both a file and multiple text flavours; do not also import its source URL.
export function readBoardDrop(data: Pick<DataTransfer, 'files' | 'types' | 'getData'>): (File | string)[] {
  if (!isBoardTransfer(data.types)) return [];
  if (data.files.length || data.types.includes('Files')) {
    return Array.from(data.files).filter(file => localMediaKind(file.type));
  }
  const uriList = data.getData('text/uri-list');
  const lines = uriList ? uriList.split(/[\r\n]+/) : [data.getData('text/plain')];
  const links = new Set<string>();
  for (const raw of lines) {
    const value = raw.trim();
    if (!/^https?:\/\/[^\s\\]+$/i.test(value)) continue;
    const url = boardExternalUrl(value);
    if (url) links.add(url);
    // Keep one extra entry so the normal admission check can explain the limit.
    if (links.size > BOARD_CARD_LIMIT) break;
  }
  return [...links];
}

// The viewport also contains space outside the clipped artboard. Preserve
// fractional coordinates until the candidate's decoded size is known.
export function boardDropPoint(point: Point, camera: Camera, canvas: { w: number; h: number }, grid: number) {
  const { x, y } = screenToWorld(point, camera);
  return x >= 0 && y >= 0 && x < canvas.w && y < canvas.h
    ? { x: x / grid, y: y / grid } : null;
}
