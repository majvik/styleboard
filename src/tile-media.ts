/** Budgets for interactive previews, not for layout, data storage, or export. */
export type TileMediaKind = 'image' | 'site' | 'video';
export type TileMediaBounds = { id: string; gx: number; gy: number; gw: number; gh: number };
export type TileMediaCamera = { scale: number; tx: number; ty: number };
export type TileMediaViewport = { width: number; height: number; top: number };

const MAX_IMAGES = 64;
const MAX_SITE_PREVIEWS = 4;
const MIN_IMAGE_SIDE = 16;
const MIN_SITE_WIDTH = 96;
const MIN_SITE_HEIGHT = 64;

type Candidate = { index: number; id: string; area: number; distance: number };

function appendBudget(result: Set<string>, candidates: Candidate[], limit: number) {
  // At overview zoom, most candidates never reach this list. Sort only on contention.
  if (candidates.length > limit) {
    candidates.sort((a, b) => b.area - a.area || a.distance - b.distance || a.index - b.index);
  }
  for (let i = 0; i < Math.min(candidates.length, limit); i++) {
    result.add(candidates[i].id);
  }
}

/**
 * Choose which visible tile shells may mount costly, passive media. Keep selection
 * and active media out of the passive quota. Raw videos are opt-in regardless of
 * viewport density; the selected/pinned ID is the only permission to mount one.
 */
export function collectTileMediaBudget<T extends TileMediaBounds>(
  items: readonly T[],
  camera: TileMediaCamera,
  cell: number,
  viewport: TileMediaViewport,
  getKind: (item: T) => TileMediaKind | undefined,
  selectedId: string | null,
  activeMediaId: string | null = null,
): ReadonlySet<string> {
  const result = new Set<string>();
  const images: Candidate[] = [];
  const sites: Candidate[] = [];
  const unit = camera.scale * cell;
  const validViewport = Number.isFinite(unit) && unit > 0
    && viewport.width > 0 && viewport.height > 0;
  const originY = camera.ty + viewport.top;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (item.id === selectedId || item.id === activeMediaId) {
      result.add(item.id);
      continue;
    }
    if (!validViewport) continue;
    const kind = getKind(item);
    if (kind !== 'image' && kind !== 'site') continue;
    const left = Math.max(0, item.gx * unit + camera.tx);
    const top = Math.max(0, item.gy * unit + originY);
    const right = Math.min(viewport.width, (item.gx + item.gw) * unit + camera.tx);
    const bottom = Math.min(viewport.height, (item.gy + item.gh) * unit + originY);
    const width = right - left;
    const height = bottom - top;
    const minWidth = kind === 'site' ? MIN_SITE_WIDTH : MIN_IMAGE_SIDE;
    const minHeight = kind === 'site' ? MIN_SITE_HEIGHT : MIN_IMAGE_SIDE;
    if (!(width >= minWidth && height >= minHeight)) continue;
    const dx = (left + right - viewport.width) / 2;
    const dy = (top + bottom - viewport.height) / 2;
    const candidate = { index, id: item.id, area: width * height, distance: dx * dx + dy * dy };
    (kind === 'site' ? sites : images).push(candidate);
  }
  appendBudget(result, images, MAX_IMAGES);
  appendBudget(result, sites, MAX_SITE_PREVIEWS);
  return result;
}
