import RBush from 'rbush';
import type { TileMediaBounds } from './tile-media';

export type Point = { x: number; y: number };
export type WorldRect = Point & { width: number; height: number };
export type OverviewRect = WorldRect & { approval?: WorldRect | Point };
export type Camera = { scale: number; tx: number; ty: number };
export type ViewportSize = { width: number; height: number };
export type ArtboardEdgeProjection = {
  gridWidth: number; gridHeight: number;
  pixelWidth: number; pixelHeight: number;
};

/** The fractional fringe belongs to display only; never extend a legacy scene. */
export function resolveArtboardDisplayEdge(
  items: readonly TileMediaBounds[], cell: number, edge?: ArtboardEdgeProjection,
): ArtboardEdgeProjection | undefined {
  if (!edge || !Number.isSafeInteger(cell) || cell < 1) return;
  const { gridWidth, gridHeight, pixelWidth, pixelHeight } = edge;
  if (![gridWidth, gridHeight, pixelWidth, pixelHeight].every(Number.isSafeInteger)
    || gridWidth < 1 || gridHeight < 1
    || Math.floor(pixelWidth / cell) !== gridWidth || Math.floor(pixelHeight / cell) !== gridHeight
    || (pixelWidth === gridWidth * cell && pixelHeight === gridHeight * cell)) return;
  if (items.some(({ gx, gy, gw, gh }) => ![gx, gy, gw, gh].every(Number.isSafeInteger)
    || gx < 0 || gy < 0 || gw < 1 || gh < 1 || gx > gridWidth - gw || gy > gridHeight - gh)) return;
  return edge;
}

function displayEnd(end: number, gridEnd: number, pixelEnd: number, cell: number) {
  return end === gridEnd && cell > 0 && Math.floor(pixelEnd / cell) === gridEnd ? pixelEnd / cell : end;
}

/** Pass a resolved edge from resolveArtboardDisplayEdge. The original tile never changes. */
export function extendedTileWorldRect(
  item: TileMediaBounds, cell: number, edge?: ArtboardEdgeProjection,
): WorldRect {
  const x = item.gx * cell, y = item.gy * cell;
  const right = item.gx + item.gw, bottom = item.gy + item.gh;
  return {
    x, y,
    width: (edge ? displayEnd(right, edge.gridWidth, edge.pixelWidth, cell) * cell - x : item.gw * cell),
    height: (edge ? displayEnd(bottom, edge.gridHeight, edge.pixelHeight, cell) * cell - y : item.gh * cell),
  };
}

/** A temporary projection for the preview budget only, not for layout, hits, or save. */
export function tileForDisplayMedia<T extends TileMediaBounds>(
  item: T, cell: number, edge?: ArtboardEdgeProjection,
): T {
  if (!edge) return item;
  const right = item.gx + item.gw, bottom = item.gy + item.gh;
  const maxX = displayEnd(right, edge.gridWidth, edge.pixelWidth, cell);
  const maxY = displayEnd(bottom, edge.gridHeight, edge.pixelHeight, cell);
  return maxX === right && maxY === bottom ? item : { ...item, gw: maxX - item.gx, gh: maxY - item.gy };
}

export const DETAIL_TILE_LIMIT = 128;
export const OVERVIEW_RECT_LIMIT = 2048;
const MAX_OVERVIEW_BACKING_PIXELS = 4_194_304;
const MAX_OVERVIEW_BACKING_SIDE = 4096;

/** Budget the framebuffer, not the CSS/world coordinate system or the visible cards. */
export function overviewBackingSize(width: number, height: number, dpr: number, compact = false) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  const deviceScale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const scale = Math.min(deviceScale, compact ? 1 : 2,
    MAX_OVERVIEW_BACKING_SIDE / width, MAX_OVERVIEW_BACKING_SIDE / height,
    Math.sqrt(MAX_OVERVIEW_BACKING_PIXELS / (width * height)));
  return { pixelWidth: Math.max(1, Math.floor(width * scale)), pixelHeight: Math.max(1, Math.floor(height * scale)) };
}

const MIN_DETAIL_SIDE = 8;
const RETAINED_DETAIL_SIDE = 6;

const validScale = (scale: number) => scale > 0 && Number.isFinite(scale);
const finiteRect = (rect: WorldRect) =>
  Number.isFinite(rect.x) && Number.isFinite(rect.y)
  && Number.isFinite(rect.x + rect.width) && Number.isFinite(rect.y + rect.height)
  && rect.width > 0 && rect.height > 0;

/** All coordinates are CSS pixels. The viewport origin is the measured surface, not the page. */
export function worldToScreen(point: Point, camera: Camera): Point {
  return { x: point.x * camera.scale + camera.tx, y: point.y * camera.scale + camera.ty };
}

export function screenToWorld(point: Point, camera: Camera): Point {
  return { x: (point.x - camera.tx) / camera.scale, y: (point.y - camera.ty) / camera.scale };
}

export function zoomAtScreenPoint(camera: Camera, point: Point, scale: number): Camera {
  if (!validScale(camera.scale) || !validScale(scale)) return camera;
  const world = screenToWorld(point, camera);
  return { scale, tx: point.x - world.x * scale, ty: point.y - world.y * scale };
}

export function fitWorldRect(
  rect: WorldRect, viewport: ViewportSize, padding = 0, minScale = 0, maxScale = Infinity,
): Camera {
  if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)
    || !Number.isFinite(padding) || viewport.width <= 0 || viewport.height <= 0) {
    return { scale: 1, tx: 0, ty: 0 };
  }
  // Preserve at least half of the short side for artwork, including mobile landscape.
  const inset = Math.max(0, Math.min(padding, Math.min(viewport.width, viewport.height) / 4));
  const availableWidth = viewport.width - 2 * inset;
  const availableHeight = viewport.height - 2 * inset;
  const scale = Math.max(minScale, Math.min(maxScale, availableWidth / rect.width, availableHeight / rect.height));
  if (!finiteRect(rect) || !validScale(scale)) return { scale: 1, tx: 0, ty: 0 };
  return {
    scale,
    tx: viewport.width / 2 - (rect.x + rect.width / 2) * scale,
    ty: viewport.height / 2 - (rect.y + rect.height / 2) * scale,
  };
}

export function intersectRects(first: WorldRect, second: WorldRect): WorldRect | undefined {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  const width = Math.min(first.x + first.width, second.x + second.width) - x;
  const height = Math.min(first.y + first.height, second.y + second.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function viewportWorldRect(camera: Camera, viewport: ViewportSize, artboard?: WorldRect) {
  if (!validScale(camera.scale) || !Number.isFinite(camera.tx) || !Number.isFinite(camera.ty)) return;
  const topLeft = screenToWorld({ x: 0, y: 0 }, camera);
  const rect = { ...topLeft, width: viewport.width / camera.scale, height: viewport.height / camera.scale };
  if (!finiteRect(rect)) return;
  return artboard ? intersectRects(rect, artboard) : rect;
}

function projectRect(rect: WorldRect, camera: Camera): WorldRect {
  return { ...worldToScreen(rect, camera), width: rect.width * camera.scale, height: rect.height * camera.scale };
}

type Entry<T> = { minX: number; minY: number; maxX: number; maxY: number; item: T; order: number };
type ViewportSnapshotKey = {
  camera: Camera;
  viewport: ViewportSize;
  cell: number;
  contentBounds?: WorldRect;
  sceneKey?: string;
  displayEdgeKey?: string;
  showApproval?: boolean;
};

/** A transitional frame may reuse its render plan and media eligibility only as one snapshot. */
export function mayReuseViewportSnapshot(previous: ViewportSnapshotKey, next: ViewportSnapshotKey): boolean {
  const a = previous.contentBounds;
  const b = next.contentBounds;
  return previous.sceneKey === next.sceneKey && previous.cell === next.cell
    && previous.displayEdgeKey === next.displayEdgeKey
    && previous.showApproval === next.showApproval
    && previous.camera.scale === next.camera.scale && previous.camera.tx === next.camera.tx
    && previous.camera.ty === next.camera.ty && previous.viewport.width === next.viewport.width
    && previous.viewport.height === next.viewport.height
    && ((!a && !b) || Boolean(a && b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height));
}

type SceneOptions = ViewportSnapshotKey & {
  selectedId?: string | null;
  activeMediaId?: string | null;
  previousDetailIds?: ReadonlySet<string>;
};
type Candidate<T> = { entry: Entry<T>; priority: number; area: number };

/** Larger clipped cards first; a selected/playing card only wins if it actually intersects. */
function compareCandidates<T>(a: Candidate<T>, b: Candidate<T>) {
  return b.priority - a.priority || b.area - a.area || b.entry.order - a.entry.order;
}

// Keep only the best fixed number in a worst-first heap instead of sorting every visible card.
function keepBest<T>(heap: Candidate<T>[], candidate: Candidate<T>) {
  if (heap.length < DETAIL_TILE_LIMIT) {
    let i = heap.length;
    heap.push(candidate);
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (compareCandidates(candidate, heap[parent]) <= 0) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = candidate;
    return;
  }
  if (compareCandidates(candidate, heap[0]) >= 0) return;
  let i = 0;
  while (2 * i + 1 < heap.length) {
    const left = 2 * i + 1;
    const right = left + 1;
    const worst = right < heap.length && compareCandidates(heap[right], heap[left]) > 0 ? right : left;
    if (compareCandidates(heap[worst], candidate) <= 0) break;
    heap[i] = heap[worst];
    i = worst;
  }
  heap[i] = candidate;
}

function queryBounds(rect: WorldRect, cell: number) {
  return { minX: rect.x / cell, minY: rect.y / cell, maxX: (rect.x + rect.width) / cell, maxY: (rect.y + rect.height) / cell };
}

/** Grid-space R-tree. Changing the camera or non-geometry metadata does not rebuild it. */
export class ViewportTileIndex<T extends TileMediaBounds & { approved?: boolean }> {
  private readonly tree = new RBush<Entry<T>>();
  private entries = new Map<string, Entry<T>>();

  sync(items: readonly T[], cell = 1, edge?: ArtboardEdgeProjection): number {
    const previous = this.entries;
    const next = new Map<string, Entry<T>>();
    const removals: Entry<T>[] = [];
    const additions: Entry<T>[] = [];
    for (let order = 0; order < items.length; order++) {
      const item = items[order];
      const minX = item.gx;
      const minY = item.gy;
      const right = minX + item.gw, bottom = minY + item.gh;
      const maxX = edge ? displayEnd(right, edge.gridWidth, edge.pixelWidth, cell) : right;
      const maxY = edge ? displayEnd(bottom, edge.gridHeight, edge.pixelHeight, cell) : bottom;
      if (!(maxX > minX && maxY > minY) || !Number.isFinite(minX) || !Number.isFinite(minY)
        || !Number.isFinite(maxX) || !Number.isFinite(maxY) || next.has(item.id)) continue;
      const old = previous.get(item.id);
      if (old && old.minX === minX && old.minY === minY && old.maxX === maxX && old.maxY === maxY) {
        old.order = order;
        old.item = item;
        next.set(item.id, old);
      } else {
        const entry = { minX, minY, maxX, maxY, item, order };
        next.set(item.id, entry);
        additions.push(entry);
        if (old) removals.push(old);
      }
    }
    for (const [id, entry] of previous) if (!next.has(id)) removals.push(entry);
    const changed = additions.length + removals.length;
    if (changed > 32 && changed > Math.max(previous.size, next.size) / 3) {
      this.tree.clear().load([...next.values()]);
    } else {
      for (const entry of removals) this.tree.remove(entry);
      if (additions.length > 0) this.tree.load(additions);
    }
    this.entries = next;
    return changed;
  }

  private candidates(options: SceneOptions) {
    const { camera, viewport, cell, contentBounds } = options;
    if (!validScale(cell) || !validScale(cell * camera.scale)) return;
    if (contentBounds && !finiteRect(contentBounds)) return;
    const visibleWorldRect = viewportWorldRect(camera, viewport, contentBounds);
    if (!visibleWorldRect) return;
    return { visibleWorldRect, entries: this.tree.search(queryBounds(visibleWorldRect, cell)) };
  }

  scene(options: SceneOptions): { detail: T[]; overview: OverviewRect[] } {
    const view = this.candidates(options);
    if (!view) return { detail: [], overview: [] };
    const { camera, viewport, cell, selectedId, activeMediaId, previousDetailIds } = options;
    const detail: Candidate<T>[] = [];
    // Project the viewport/artboard intersection once. Use direct arithmetic in the
    // hot loops rather than allocating transforms and bounding boxes for every tile.
    const screenClip = projectRect(view.visibleWorldRect, camera);
    const left = Math.max(0, screenClip.x);
    const top = Math.max(0, screenClip.y);
    const right = Math.min(viewport.width, screenClip.x + screenClip.width);
    const bottom = Math.min(viewport.height, screenClip.y + screenClip.height);
    const unit = camera.scale * cell;

    for (const entry of view.entries) {
      const width = Math.min(right, entry.maxX * unit + camera.tx) - Math.max(left, entry.minX * unit + camera.tx);
      const height = Math.min(bottom, entry.maxY * unit + camera.ty) - Math.max(top, entry.minY * unit + camera.ty);
      if (!(width > 0 && height > 0)) continue; // Edge contacts do not mount tiles.
      const priority = entry.item.id === selectedId ? 2 : entry.item.id === activeMediaId ? 1 : 0;
      const minSide = previousDetailIds?.has(entry.item.id) ? RETAINED_DETAIL_SIDE : MIN_DETAIL_SIDE;
      if (!priority && (width < minSide || height < minSide)) continue;
      keepBest(detail, { entry, priority, area: width * height });
    }

    // Sort only the bounded DOM selection, preserving stacking order from the underlying board.
    detail.sort((a, b) => a.entry.order - b.entry.order);
    const detailIds = new Set(detail.map(value => value.entry.item.id));
    const overview: OverviewRect[] = [];
    const columns = Math.max(1, Math.min(OVERVIEW_RECT_LIMIT,
      Math.floor(Math.sqrt(OVERVIEW_RECT_LIMIT * viewport.width / viewport.height))));
    const rows = Math.max(1, Math.floor(OVERVIEW_RECT_LIMIT / columns));
    const buckets = new Map<number, OverviewRect>();
    for (const entry of view.entries) {
      if (detailIds.has(entry.item.id)) continue;
      const x = Math.max(left, entry.minX * unit + camera.tx);
      const y = Math.max(top, entry.minY * unit + camera.ty);
      const maxX = Math.min(right, entry.maxX * unit + camera.tx);
      const maxY = Math.min(bottom, entry.maxY * unit + camera.ty);
      const width = maxX - x;
      const height = maxY - y;
      if (!(width > 0 && height > 0)) continue;
      const approved = options.showApproval && entry.item.approved === true;
      if (view.entries.length - detail.length <= OVERVIEW_RECT_LIMIT) {
        const rect: OverviewRect = { x, y, width, height };
        if (approved) rect.approval = {
          x: entry.minX * unit + camera.tx, y: entry.minY * unit + camera.ty,
          width: (entry.maxX - entry.minX) * unit, height: (entry.maxY - entry.minY) * unit,
        };
        overview.push(rect);
        continue;
      }
      const col = Math.min(columns - 1, Math.max(0, Math.floor((x + width / 2) * columns / viewport.width)));
      const row = Math.min(rows - 1, Math.max(0, Math.floor((y + height / 2) * rows / viewport.height)));
      const key = row * columns + col;
      const prior = buckets.get(key);
      if (!prior) {
        const rect: OverviewRect = { x, y, width, height };
        if (approved) rect.approval = { x: x + width / 2, y: y + height / 2 };
        buckets.set(key, rect);
      } else {
        // A mixed bucket represents many tiles. Mark one approved tile's location,
        // not the bucket perimeter (which would incorrectly mark its neighbors).
        if (approved && !prior.approval) prior.approval = { x: x + width / 2, y: y + height / 2 };
        const nextX = Math.min(prior.x, x);
        const nextY = Math.min(prior.y, y);
        prior.width = Math.max(prior.x + prior.width, maxX) - nextX;
        prior.height = Math.max(prior.y + prior.height, maxY) - nextY;
        prior.x = nextX;
        prior.y = nextY;
      }
    }
    return { detail: detail.map(value => value.entry.item), overview: buckets.size ? [...buckets.values()] : overview };
  }

  /** Hit test uses exact geometry, even when a tile is represented only by overview pixels. */
  pick(point: Point, options: SceneOptions): T | undefined {
    const { camera, viewport, cell, contentBounds } = options;
    if (!validScale(cell) || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return;
    if (point.x < 0 || point.y < 0 || point.x >= viewport.width || point.y >= viewport.height) return;
    if (contentBounds && !finiteRect(contentBounds)) return;
    if (!viewportWorldRect(camera, viewport, contentBounds)) return;
    const world = screenToWorld(point, camera);
    if (contentBounds && (world.x < contentBounds.x || world.y < contentBounds.y
      || world.x >= contentBounds.x + contentBounds.width || world.y >= contentBounds.y + contentBounds.height)) return;
    const x = world.x / cell;
    const y = world.y / cell;
    let found: Entry<T> | undefined;
    for (const entry of this.tree.search({ minX: x, minY: y, maxX: x, maxY: y })) {
      if (entry.minX <= x && entry.minY <= y && entry.maxX > x && entry.maxY > y
        && (!found || entry.order > found.order)) found = entry;
    }
    return found?.item;
  }
}