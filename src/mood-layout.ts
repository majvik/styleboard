type TileBounds = { id: string; gx: number; gy: number; gw: number; gh: number };
type Region = { x: number; y: number; w: number; h: number; count: number };

type PartitionVariation = { strength: number; seed: number; alternate?: boolean; areaJitter?: number };

function variationAt(x: number, y: number, count: number, seed: number) {
  let number = seed ^ Math.imul(x + 1, 0x9e3779b1) ^ Math.imul(y + 1, 0x85ebca77) ^ Math.imul(count, 0xc2b2ae3d);
  number = Math.imul(number ^ (number >>> 16), 0x7feb352d);
  return (number ^ (number >>> 15)) >>> 0;
}

export const LARGE_MOODBOARD_THRESHOLD = 128;

// Every split reserves enough cells for both children. A tile is assigned only
// to a leaf, so there is no all-pairs overlap check and no overlapping fallback.
function partition(width: number, height: number, count: number, variation?: PartitionVariation) {
  const regions: Region[] = [];
  const pending: Region[] = [{ x: 0, y: 0, w: width, h: height, count }];
  while (pending.length) {
    const { x, y, w, h, count: n } = pending.pop()!;
    if (n === 1) {
      regions.push({ x, y, w, h, count: n });
      continue;
    }
    const power = variation ? Math.min(1, Math.max(0, variation.strength / 100)) : 0;
    const noise = variation ? variationAt(x, y, n, variation.seed) : 0;
    const mayFlip = w > 1 && h > 1 && (w >= 4) === (h >= 4) && Math.max(w, h) <= 2 * Math.min(w, h);
    const flip = mayFlip && ((variation?.alternate && n === count) || (noise % 100) < 38 * power);
    const horizontal = (w >= h) !== flip;
    const span = horizontal ? w : h, cross = horizontal ? h : w;
    let cut = Math.floor(span / 2);
    if (power > 0 && span > 2) {
      // Prefer keeping at least two cells on both sides when they fit.
      const floor = span >= 4 ? 2 : 1;
      const shift = Math.max(1, Math.floor(span * 0.24 * power));
      cut = Math.max(floor, Math.min(span - floor, cut + ((noise & 128) ? shift : -shift)));
    }
    const offset = variation?.areaJitter === undefined ? 0
      : (((noise >>> 12) & 1023) / 511.5 - 1) * n * variation.areaJitter;
    const first = Math.max(1, n - (span - cut) * cross,
      Math.min(n - 1, cut * cross, Math.round(n * cut / span + offset)));
    if (horizontal) {
      pending.push({ x: x + cut, y, w: w - cut, h, count: n - first }, { x, y, w: cut, h, count: first });
    } else {
      pending.push({ x, y: y + cut, w, h: h - cut, count: n - first }, { x, y, w, h: cut, count: first });
    }
  }
  return regions;
}

export function layoutLargeMoodboard<T extends TileBounds>(
  items: readonly T[], width: number, height: number, getAspect: (tile: T) => number,
  variation?: PartitionVariation,
): T[] | null {
  if (!items.length) return [];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isSafeInteger(width * height) || items.length > width * height ||
      new Set(items.map(item => item.id)).size !== items.length) return null;
  const slots = partition(width, height, items.length, variation)
    .sort((a, b) => a.w / a.h - b.w / b.h);
  const ranked = items.map((item, index) => {
    const aspect = getAspect(item);
    const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : 4 / 3;
    // The historical full shuffle also rearranged which media went into each
    // slot. Keep a little aspect preference while reseeding that placement.
    const rank = variation?.areaJitter === undefined ? ratio : Math.log(ratio) * 0.13
      + variationAt(index, items.length, item.id.length, variation.seed ^ 0x27d4eb2d) / 0x100000000;
    return { index, rank };
  }).sort((a, b) => a.rank - b.rank);
  const out = items.slice();
  ranked.forEach(({ index }, i) => {
    const { x, y, w, h } = slots[i];
    out[index] = { ...items[index], gx: x, gy: y, gw: w, gh: h };
  });
  return out;
}

type DenseScope = { indices: number[]; left: number; top: number; width: number; height: number };

function chooseDenseScope(items: readonly TileBounds[], box: Omit<DenseScope, 'indices'>, fraction: number): DenseScope | null {
  const count = items.length;
  const full = { ...box, indices: items.map((_, index) => index) };
  if (fraction >= 1) return full;
  let best: { score: number; order: number[]; split: number; vertical: boolean; edge: number; useFirst: boolean } | undefined;

  for (const vertical of [true, false]) {
    const near = (tile: TileBounds) => vertical ? tile.gx : tile.gy;
    const far = (tile: TileBounds) => near(tile) + (vertical ? tile.gw : tile.gh);
    const origin = vertical ? box.left : box.top;
    const span = vertical ? box.width : box.height;
    const order = full.indices.slice().sort((a, b) => near(items[a]) - near(items[b]) || a - b);
    let extent = origin;
    for (let split = 1; split < count; split++) {
      extent = Math.max(extent, far(items[order[split - 1]]));
      if (extent !== near(items[order[split]])) continue; // a card crosses the proposed cut
      const firstPart = (extent - origin) / span;
      for (const useFirst of [true, false]) {
        const part = useFirst ? split : count - split;
        if (part < 2) continue;
        const areaPart = useFirst ? firstPart : 1 - firstPart;
        const score = Math.abs(part / count - fraction) * 0.6 + Math.abs(areaPart - fraction) * 0.4;
        if (!best || score < best.score) best = { score, order, split, vertical, edge: extent, useFirst };
      }
    }
  }
  if (!best) return null;
  const { order, split, vertical, edge, useFirst } = best;
  const indices = (useFirst ? order.slice(0, split) : order.slice(split)).sort((a, b) => a - b);
  return vertical
    ? { indices, left: useFirst ? box.left : edge, top: box.top, width: useFirst ? edge - box.left : box.left + box.width - edge, height: box.height }
    : { indices, left: box.left, top: useFirst ? box.top : edge, width: box.width, height: useFirst ? edge - box.top : box.top + box.height - edge };
}

// Called only after the layout validator. A regional cut may not cross a card,
// and global reseeding is restricted to filled mosaics, never the outer artboard.
export function reseedDenseMoodboard<T extends TileBounds>(
  items: T[], local: T[], strength: number, getAspect: (tile: T) => number,
): T[] | null {
  if (strength <= 40 || items.length < 3) return null;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, occupied = 0, seed = 0x811c9dc5;
  for (const { gx, gy, gw, gh } of items) {
    left = Math.min(left, gx); top = Math.min(top, gy);
    right = Math.max(right, gx + gw); bottom = Math.max(bottom, gy + gh);
    occupied += gw * gh;
    seed = variationAt(gx, gy, gw + 131 * gh, seed);
  }
  const width = right - left, height = bottom - top;
  if (occupied !== width * height || occupied <= items.length) return null;

  const power = Math.min(1, (strength - 40) / 60);
  const scope = chooseDenseScope(items, { left, top, width, height }, 0.12 + 0.88 * power);
  if (!scope) return null;
  const { indices } = scope;
  const group = indices.map(index => items[index]);
  if (scope.width * scope.height <= group.length) return null;

  const diag = Math.hypot(width, height);
  const travelBetween = (a: T, b: T) => Math.hypot(b.gx + b.gw / 2 - a.gx - a.gw / 2, b.gy + b.gh / 2 - a.gy - a.gh / 2);
  const travelOfLocal = local.reduce((sum, tile, index) => sum + travelBetween(items[index], tile), 0);
  const targetTravel = Math.max(travelOfLocal / (diag * items.length) + 0.012, 0.36 * (0.15 + 0.85 * power));
  const large = items.length >= 96;
  const sizeJitter = large ? 0.025 : items.length >= 32 ? 0.19 : 0.32;
  const targetArea = (large ? 0.10 : 0.60) * (indices.length / items.length);
  const boxKey = ({ gx, gy, gw, gh }: TileBounds) => gx + ':' + gy + ':' + gw + ':' + gh;
  const before = new Set(group.map(boxKey));

  let best: { loss: number; result: T[] } | undefined;
  // A fixed small number of bounded partitions gives enough variety without
  // bringing back the old retrying BSP on large projects.
  for (const salt of [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]) {
    const packed = layoutLargeMoodboard(group, scope.width, scope.height, getAspect, {
      seed: seed ^ salt,
      strength: (large ? 6 : 47) + (large ? 7 : 43) * power,
      areaJitter: sizeJitter * (0.4 + 0.6 * power),
    });
    if (!packed) continue;
    const result = items.slice();
    let travel = 0, sizeChange = 0, resized = 0, changedShape = false;
    for (let i = 0; i < indices.length; i++) {
      const index = indices[i], old = items[index], tile = packed[i];
      const next = { ...tile, gx: tile.gx + scope.left, gy: tile.gy + scope.top };
      travel += travelBetween(old, next);
      sizeChange += Math.abs(Math.log((next.gw * next.gh) / (old.gw * old.gh)));
      resized += +(next.gw !== old.gw || next.gh !== old.gh);
      changedShape ||= !before.has(boxKey(next));
      result[index] = next;
    }
    if (!changedShape || !resized || travel <= travelOfLocal) continue;
    const loss = Math.abs(travel / (diag * items.length) - targetTravel)
      + 0.07 * Math.abs(sizeChange / items.length - targetArea)
      + 0.04 * (indices.length - resized) / items.length;
    if (!best || loss < best.loss) best = { loss, result };
  }
  return best?.result ?? null;
}
