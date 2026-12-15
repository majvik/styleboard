import type { MediaBudget } from './media-pressure';

/** Budgets for interactive previews, not for layout, data storage, or export. */
export type TileMediaKind = 'image' | 'site' | 'video';
export type TileMediaBounds = { id: string; gx: number; gy: number; gw: number; gh: number; playback?: { autoplay?: boolean } };
export type TileMediaCamera = { scale: number; tx: number; ty: number };
export type TileMediaViewport = { width: number; height: number; top: number };

const MAX_IMAGES = 64;
const MIN_IMAGE_SIDE = 16;
const MIN_LIVE_WIDTH = 96;
const MIN_LIVE_HEIGHT = 64;

/** Missing on new and legacy editor cards. Never migrate an explicit OFF. */
export const wantsAutoplay = (card: Pick<TileMediaBounds,'playback'>) => card.playback?.autoplay !== false;

type Candidate = { index: number; id: string; area: number; distance: number };

function appendBudget(result: Set<string>, candidates: Candidate[], limit: number) {
  if (limit <= 0) return;
  if (candidates.length > limit) {
    candidates.sort((a,b) => b.area - a.area || a.distance - b.distance || a.index - b.index);
  }
  for (let i = 0; i < Math.min(candidates.length, limit); i++) result.add(candidates[i].id);
}

/** Keep selected native controls available even when their autoplay slot is denied. */
export function planTileMedia<T extends TileMediaBounds>(
  items: readonly T[],
  camera: TileMediaCamera,
  cell: number,
  viewport: TileMediaViewport,
  getKind: (item: T) => TileMediaKind | undefined,
  selectedId: string | null,
  activeMediaId: string | null = null,
  previous?: ReadonlySet<string>,
) {
  const pinned = new Set<string>();
  const images: Candidate[] = [], sites: Candidate[] = [], videos: Candidate[] = [];
  let manualSite = 0, manualVideo = 0;
  let activeSiteAutoplay: string | undefined;
  const unit = camera.scale * cell;
  const validViewport = Number.isFinite(unit) && unit > 0 && viewport.width > 0 && viewport.height > 0;
  const originY = camera.ty + viewport.top;
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    const selected = item.id === selectedId;
    const active = item.id === activeMediaId;
    if (selected || active) pinned.add(item.id);
    if (!validViewport) continue;
    const kind = getKind(item);
    if (!kind || (kind === 'image' && (selected || active))) continue;
    const left = Math.max(0, item.gx * unit + camera.tx);
    const top = Math.max(0, item.gy * unit + originY);
    const right = Math.min(viewport.width, (item.gx + item.gw) * unit + camera.tx);
    const bottom = Math.min(viewport.height, (item.gy + item.gh) * unit + originY);
    const width = right - left, height = bottom - top;
    if (!(width > 0 && height > 0)) continue;
    if (active) {
      // Explicit Play/site interaction takes the first slot and survives load shedding.
      if (kind === 'video') manualVideo++;
      if (kind === 'site') {
        manualSite++;
        if (wantsAutoplay(item)) activeSiteAutoplay = item.id;
      }
      continue;
    }
    if (kind !== 'image' && !wantsAutoplay(item)) continue;
    const minWidth = kind === 'image' ? MIN_IMAGE_SIDE : MIN_LIVE_WIDTH;
    const minHeight = kind === 'image' ? MIN_IMAGE_SIDE : MIN_LIVE_HEIGHT;
    if (!selected && !(width >= minWidth && height >= minHeight)) continue;
    const dx = (left + right - viewport.width) / 2;
    const dy = (top + bottom - viewport.height) / 2;
    // Keep an incumbent through small changes during pan instead of repeatedly
    // reloading near-equal iframes. Selection always outranks passive previews.
    const area = selected ? Infinity : width * height * (previous?.has(item.id) ? 1.15 : 1);
    const candidate = { index, id:item.id, area, distance: dx * dx + dy * dy };
    if (kind === 'video') videos.push(candidate);
    else if (kind === 'site') sites.push(candidate);
    else images.push(candidate);
  }
  appendBudget(pinned, images, MAX_IMAGES);
  return {
    hasDemand: videos.length > 0 || sites.length > 0 || !!activeSiteAutoplay,
    allocate(level: MediaBudget) {
      const autoplayTileIds = new Set<string>();
      const slots = level === 0 ? 2 : level === 1 ? 1 : 0;
      if (activeSiteAutoplay && level !== 'suspended') autoplayTileIds.add(activeSiteAutoplay);
      appendBudget(autoplayTileIds, videos, slots - manualVideo);
      appendBudget(autoplayTileIds, sites, slots * 2 - manualSite);
      const mediaTileIds = new Set(pinned);
      for (const id of autoplayTileIds) mediaTileIds.add(id);
      // Warn only if this load tier actually removed at least one visible
      // automatic preview. Count limits, user OFF and accessibility never warn.
      const throttled = (level === 1 || level === 2) && (
        Math.min(videos.length, 2 - manualVideo) > Math.max(0, slots - manualVideo) ||
        Math.min(sites.length, 4 - manualSite) > Math.max(0, slots * 2 - manualSite));
      return { mediaTileIds, autoplayTileIds, throttled };
    },
  };
}

/** Non-React benchmarks and static scene checks use the normal foreground budget. */
export function collectTileMediaBudget<T extends TileMediaBounds>(
  ...args: Parameters<typeof planTileMedia<T>>
): ReadonlySet<string> {
  return planTileMedia(...args).allocate(0).mediaTileIds;
}
