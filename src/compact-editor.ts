import type { StageFrame } from './editor-overlays';

export const COMPACT_EDITOR_QUERY = '(max-width: 1024px), (pointer: coarse)';
let compactMode: MediaQueryList | undefined;
function editorQuery() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
  return compactMode ??= window.matchMedia(COMPACT_EDITOR_QUERY);
}
export const compactEditorMatches = () => editorQuery()?.matches ?? false;
export function subscribeCompactEditor(update: () => void) {
  const query = editorQuery();
  query?.addEventListener('change', update);
  return () => query?.removeEventListener('change', update);
}

/** Compact uses one touch target: inline where visible, otherwise anchored at the selected tile. */
export function placeCompactApproval(tile: StageFrame, frame: StageFrame, border: number) {
  const size = 44;
  const inset = 9 + border;
  const right = frame.x + frame.width;
  const bottom = frame.y + frame.height;
  const x = tile.x + tile.width - inset - size;
  const y = tile.y + inset;
  const inline = tile.width >= size + 2 * inset && tile.height >= size + 2 * inset
    && x >= frame.x && y >= frame.y && x + size <= right && y + size <= bottom;
  if (inline || frame.width < size || frame.height < size) return { inline };
  const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
  return {
    inline: false,
    anchor: { x: clamp(x, frame.x, right - size), y: clamp(y, frame.y, bottom - size) },
  };
}
