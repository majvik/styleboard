type TileBounds = { id: string; gx: number; gy: number; gw: number; gh: number };
type Region = { x: number; y: number; w: number; h: number; count: number };

export const LARGE_MOODBOARD_THRESHOLD = 128;

// Every split reserves enough cells for both children. A tile is assigned only
// to a leaf, so there is no all-pairs overlap check and no overlapping fallback.
function partition(width: number, height: number, count: number) {
  const regions: Region[] = [];
  const pending: Region[] = [{ x: 0, y: 0, w: width, h: height, count }];
  while (pending.length) {
    const { x, y, w, h, count: n } = pending.pop()!;
    if (n === 1) {
      regions.push({ x, y, w, h, count: n });
      continue;
    }
    const horizontal = w >= h;
    const span = horizontal ? w : h, cross = horizontal ? h : w;
    const cut = Math.floor(span / 2);
    const first = Math.max(1, n - (span - cut) * cross,
      Math.min(n - 1, cut * cross, Math.round(n * cut / span)));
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
): T[] | null {
  if (!items.length) return [];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
      !Number.isSafeInteger(width * height) || items.length > width * height ||
      new Set(items.map(item => item.id)).size !== items.length) return null;
  const slots = partition(width, height, items.length)
    .sort((a, b) => a.w / a.h - b.w / b.h);
  const ranked = items.map((item, index) => {
    const ratio = getAspect(item);
    return { index, ratio: Number.isFinite(ratio) && ratio > 0 ? ratio : 4 / 3 };
  }).sort((a, b) => a.ratio - b.ratio);
  const out = items.slice();
  ranked.forEach(({ index }, i) => {
    const { x, y, w, h } = slots[i];
    out[index] = { ...items[index], gx: x, gy: y, gw: w, gh: h };
  });
  return out;
}
