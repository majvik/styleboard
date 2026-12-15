type Rect = { gx: number; gy: number; gw: number; gh: number };

const SWEEP_THRESHOLD = 128;

function lowerBound(a: number[], value: number) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// The compressed y coordinates contain the preferred point and both sides of
// each forbidden interval. The optimum in any free span must be one of them.
function placeTileSweep(
  items: Rect[], xs: Set<number>, gw: number, gh: number, gap: number, maxX: number, maxY: number,
  left: number, top: number, right: number, bottom: number, preferredY: number,
) {
  const preferred = Math.max(0, Math.min(maxY, preferredY));
  const ys = new Set([0, maxY, preferred]);
  for (const r of items) {
    const before = r.gy - gh - gap, after = r.gy + r.gh + gap;
    if (before >= 0 && before <= maxY) ys.add(before);
    if (after >= 0 && after <= maxY) ys.add(after);
  }
  const points = [...ys].sort((a, b) => a - b);
  const preferredIndex = lowerBound(points, preferred);
  const last = items[items.length - 1];
  const events: { x: number; first: number; end: number; change: number }[] = [];
  for (const r of items) {
    const start = r.gx - gw - gap + 1, stop = r.gx + r.gw + gap;
    if (start >= stop || stop <= 0 || start > maxX) continue;
    const first = lowerBound(points, r.gy - gh - gap + 1);
    const end = lowerBound(points, r.gy + r.gh + gap);
    if (first < end) events.push({ x: start, first, end, change: 1 }, { x: stop, first, end, change: -1 });
  }
  events.sort((a, b) => a.x - b.x);
  const usableX = [...xs].map((x, order) => ({ x, order })).filter(({ x }) => x >= 0 && x <= maxX).sort((a, b) => a.x - b.x);
  const size = points.length;
  const min = new Int32Array(size * 4);
  const lazy = new Int32Array(size * 4);
  const update = (node: number, lo: number, hi: number, first: number, end: number, change: number): void => {
    if (end <= lo || hi <= first) return;
    if (first <= lo && hi <= end) {
      min[node] += change;
      lazy[node] += change;
      return;
    }
    const mid = (lo + hi) >>> 1;
    update(node * 2, lo, mid, first, end, change);
    update(node * 2 + 1, mid, hi, first, end, change);
    min[node] = lazy[node] + Math.min(min[node * 2], min[node * 2 + 1]);
  };
  const nearest = (
    node: number, lo: number, hi: number, before: boolean, ancestor: number,
  ): number => {
    if (min[node] + ancestor > 0 || (before ? lo > preferredIndex : hi <= preferredIndex)) return -1;
    if (hi - lo === 1) return lo;
    const mid = (lo + hi) >>> 1, offset = ancestor + lazy[node];
    const a = before
      ? nearest(node * 2 + 1, mid, hi, before, offset)
      : nearest(node * 2, lo, mid, before, offset);
    if (a >= 0) return a;
    return before
      ? nearest(node * 2, lo, mid, before, offset)
      : nearest(node * 2 + 1, mid, hi, before, offset);
  };
  let best: { gx: number; gy: number } | null = null;
  let index = 0, bestArea = Infinity, bestDistance = Infinity, bestOrder = Infinity;
  for (const { x, order } of usableX) {
    while (index < events.length && events[index].x <= x) {
      const { first, end, change } = events[index++];
      update(1, 0, size, first, end, change);
    }
    const low = nearest(1, 0, size, true, 0), high = nearest(1, 0, size, false, 0);
    for (const i of [low, high]) {
      if (i < 0) continue;
      const y = points[i];
      const area = (Math.max(right, x + gw) - Math.min(left, x))
        * (Math.max(bottom, y + gh) - Math.min(top, y));
      const distance = Math.abs(x - last.gx) + Math.abs(y - last.gy);
      if (area < bestArea || (area === bestArea &&
          (distance < bestDistance || (distance === bestDistance && order < bestOrder)))) {
        best = { gx: x, gy: y };
        bestArea = area;
        bestDistance = distance;
        bestOrder = order;
      }
    }
  }
  return best;
}

type PlacementTarget = { x: number; y: number };

export function placeTile(items: Rect[], gw: number, gh: number, width: number, height: number, gap: number,
  drop?: PlacementTarget) {
  const maxX = width - gw, maxY = height - gh;
  if (maxX < 0 || maxY < 0) return null;
  const target = drop && { gx: drop.x - gw / 2, gy: drop.y - gh / 2 };
  const preferred = target && {
    gx: Math.max(0, Math.min(maxX, Math.round(target.gx))),
    gy: Math.max(0, Math.min(maxY, Math.round(target.gy))),
  };
  if (!items.length) return preferred ?? {
    gx: Math.floor(width / 2) - Math.floor(gw / 2),
    gy: Math.floor(height / 2) - Math.floor(gh / 2),
  };
  const last = items[items.length - 1];
  const xs = new Set([0, maxX, last.gx]);
  if (preferred) xs.add(preferred.gx);
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const r of items) {
    xs.add(r.gx - gap - gw);
    xs.add(r.gx + r.gw + gap);
    left = Math.min(left, r.gx);
    top = Math.min(top, r.gy);
    right = Math.max(right, r.gx + r.gw);
    bottom = Math.max(bottom, r.gy + r.gh);
  }
  xs.add(left);
  xs.add(right - gw);
  const preferredY = preferred?.gy ?? Math.max(Math.min(top, bottom - gh), Math.min(last.gy, Math.max(top, bottom - gh)));
  // Keep the original sweep for small boards and non-grid callers. On large
  // integer grids, maintain y-coverage rather than rescanning all obstacles.
  if (!target && items.length >= SWEEP_THRESHOLD && gap >= 0 && gw > 0 && gh > 0 &&
      [width, height, gw, gh, gap].every(Number.isSafeInteger) &&
      items.every(r => r.gw > 0 && r.gh > 0 && [r.gx, r.gy, r.gw, r.gh].every(Number.isSafeInteger))) {
    return placeTileSweep(items, xs, gw, gh, gap, maxX, maxY, left, top, right, bottom, preferredY);
  }
  const byY = [...items].sort((a, b) => a.gy - b.gy);
  let best: { gx: number; gy: number } | null = null;
  let bestArea = Infinity, bestDistance = Infinity;
  // Between two obstacle edges the same tiles block placement. At each
  // candidate x, scan their vertical spans once to find every free interval.
  for (const x of xs) {
    if (x < 0 || x > maxX) continue;
    const occupiedWidth = Math.max(right, x + gw) - Math.min(left, x);
    // No placement at this x can have less area than the wider box times
    // the larger height. Equal area cannot win without a shorter distance.
    const minArea = occupiedWidth * Math.max(gh, bottom - top);
    if (!target && (minArea > bestArea || (minArea === bestArea && Math.abs(x - last.gx) >= bestDistance))) continue;
    const consider = (from: number, to: number) => {
      if (from > to) return;
      const y = Math.max(from, Math.min(preferredY, to));
      if (target) {
        // In each free span the nearest legal centre is the desired point
        // snapped to the grid, or an edge of the artboard / blocking tile.
        const distance = (x - target.gx) ** 2 + (y - target.gy) ** 2;
        if (distance < bestDistance) { best = { gx: x, gy: y }; bestDistance = distance; }
        return;
      }
      const area = occupiedWidth * (Math.max(bottom, y + gh) - Math.min(top, y));
      const distance = Math.abs(x - last.gx) + Math.abs(y - last.gy);
      if (area < bestArea || (area === bestArea && distance < bestDistance)) {
        best = { gx: x, gy: y };
        bestArea = area;
        bestDistance = distance;
      }
    };
    let from = 0;
    for (const r of byY) {
      if (x + gw + gap <= r.gx || x >= r.gx + r.gw + gap) continue;
      consider(from, Math.min(maxY, r.gy - gh - gap));
      from = Math.max(from, r.gy + r.gh + gap);
      if (from > maxY) break;
    }
    consider(from, maxY);
  }
  return best as { gx: number; gy: number } | null;
}

/** Start new Styleboards at the left edge, then use the existing packed placement. */
export function placeStyleboardTile(items: Rect[], gw: number, gh: number, width: number, height: number, gap: number,
  drop?: PlacementTarget) {
  const pos = placeTile(items, gw, gh, width, height, gap, drop);
  return pos && !drop && !items.length ? { gx: 0, gy: pos.gy } : pos;
}
