import type { StageFrame } from './editor-overlays';

export const PHONE_EDITOR_QUERY = '(max-width: 600px), (max-height: 500px) and (pointer: coarse)';
export const COMPACT_EDITOR_QUERY = '(max-width: 1024px), (pointer: coarse)';
const editors = new Map<string, MediaQueryList>();
function editorQuery(query: string) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
  if (!editors.has(query)) editors.set(query, window.matchMedia(query));
  return editors.get(query);
}
const subscribe = (media: string, update: () => void) => {
  const query = editorQuery(media);
  query?.addEventListener('change',update);
  return () => query?.removeEventListener('change',update);
};
export const compactEditorMatches = () => editorQuery(COMPACT_EDITOR_QUERY)?.matches ?? false;
export const subscribeCompactEditor = (update: () => void) => subscribe(COMPACT_EDITOR_QUERY,update);
// The complement of phone within compact. Reuse original envelope/coarse detection.
export const tabletEditorMatches = () => compactEditorMatches() && !editorQuery(PHONE_EDITOR_QUERY)?.matches;
export function subscribeTabletEditor(update: () => void) {
  const compact = subscribeCompactEditor(update);
  const phone = subscribe(PHONE_EDITOR_QUERY,update);
  return () => { compact(); phone(); };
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
