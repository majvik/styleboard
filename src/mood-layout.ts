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

// Shuffle picks positions separately from the partition. Give it only the
// integer rectangles, without aspect sorting or cloning board/media objects.
export function partitionMoodboardShuffleSlots(
  width: number, height: number, count: number, variation: PartitionVariation,
) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || !Number.isSafeInteger(width * height)
    || width < 1 || height < 1 || !Number.isSafeInteger(count) || count < 1 || count > width * height) return null;
  return partition(width, height, count, variation).map(({ x, y, w, h }) => ({ gx: x, gy: y, gw: w, gh: h }));
}
