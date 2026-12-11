import RBush from 'rbush';

type Rectangle = { gx: number; gy: number; gw: number; gh: number };
type Tile = Rectangle & { id: string };
type Point = { x: number; y: number; keys: readonly number[] };
type Variation = { strength: number; seed: number; alternate?: boolean; areaJitter?: number };
type Partition = (width: number, height: number, count: number, variation: Variation) => Rectangle[] | null;
type Swap = { a: number; b: number; gain: number };

const salts = [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2d];
const key = ({ gx, gy, gw, gh }: Rectangle) => gx + ':' + gy + ':' + gw + ':' + gh;

export function sameTileGeometry(before: readonly Rectangle[], after: readonly Rectangle[]) {
  if (before.length !== after.length) return false;
  const slots = new Set(before.map(key));
  return slots.size === before.length && after.every(rect => slots.delete(key(rect)));
}

function interleave(value: number) {
  value = (value | value << 8) & 0x00ff00ff;
  value = (value | value << 4) & 0x0f0f0f0f;
  value = (value | value << 2) & 0x33333333;
  return (value | value << 1) & 0x55555555;
}

function makePoint({ gx, gy, gw, gh }: Rectangle, width: number, height: number): Point {
  const safe = (value: number, fallback: number) => Number.isFinite(value)
    ? Math.max(-Number.MAX_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, value)) : fallback;
  const x = safe(gx + gw / 2, width / 2), y = safe(gy + gh / 2, height / 2);
  const a = Math.max(0, Math.min(1, x / width)), b = Math.max(0, Math.min(1, y / height));
  const morton = (interleave(Math.round(a * 65535)) | interleave(Math.round(b * 65535)) << 1) >>> 0;
  return { x, y, keys: [morton, a + b / 262144, b + a / 262144, a + b, a - b] };
}

function orderPoints(points: readonly Point[], axis: number) {
  return points.map((_, index) => index)
    .sort((a, b) => points[a].keys[axis] - points[b].keys[axis] || points[a].keys[0] - points[b].keys[0] || a - b);
}

function distance(a: Point, b: Point) {
  const dx = a.x - b.x, dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

function initialMatch(old: readonly Point[], goal: readonly Point[], pre: number[], post: number[]) {
  const slots = new Int32Array(old.length), costs = new Float64Array(old.length);
  let total = 0;
  for (let rank = 0; rank < old.length; rank++) {
    const index = pre[rank], slot = post[rank];
    slots[index] = slot;
    costs[index] = distance(old[index], goal[slot]);
    total += costs[index];
  }
  return { slots, costs, total };
}

function positiveSwaps(old: readonly Point[], goal: readonly Point[], order: number[],
  match: ReturnType<typeof initialMatch>, offset: number, mirror: boolean) {
  const half = Math.floor(order.length / 2), right = order.length - half;
  const swaps: Swap[] = [];
  for (let i = 0; i < half; i++) {
    const a = order[i], b = order[right + (mirror ? half - 1 - i : (i + offset) % half)];
    const gain = distance(old[a], goal[match.slots[b]]) + distance(old[b], goal[match.slots[a]]) - match.costs[a] - match.costs[b];
    if (gain > 1e-8) swaps.push({ a, b, gain });
  }
  return swaps.sort((a, b) => a.gain - b.gain || a.a - b.a || a.b - b.b);
}

function boxSeed(items: readonly Tile[]) {
  let hash = 0x811c9dc5;
  for (const { gx, gy, gw, gh } of items) {
    hash = Math.imul(hash ^ gx, 0x01000193);
    hash = Math.imul(hash ^ gy, 0x01000193);
    hash = Math.imul(hash ^ gw, 0x01000193);
    hash = Math.imul(hash ^ gh, 0x01000193);
  }
  return hash;
}

function nearbyFullTiling(items: readonly Tile[], width: number, height: number, seed: number, allowUnitSide = false) {
  let area = 0;
  for (const { gx, gy, gw, gh } of items) {
    if (![gx, gy, gw, gh].every(Number.isSafeInteger) || gx < 0 || gy < 0
      || gw < 1 || gh < 1 || gx + gw > width || gy + gh > height) return null;
    area += gw * gh;
  }
  if (area !== width * height) return null;
  const boxes = items.map(({ gx, gy, gw, gh }) => ({ minX: gx, minY: gy, maxX: gx + gw, maxY: gy + gh }));
  const tree = new RBush<(typeof boxes)[number]>().load(boxes);
  for (const box of boxes) {
    if (tree.search(box).some(other => other !== box && box.minX < other.maxX && box.maxX > other.minX
      && box.minY < other.maxY && box.maxY > other.minY)) return null;
  }

  // A filled mosaic already has a good near-zero starting point. Move its
  // shared dividers a few cells so even this candidate changes the geometry.
  const west = new Map<string, number>(), north = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    const { gx, gy, gw, gh } = items[i];
    west.set(gx + ':' + gy + ':' + gh, i);
    north.set(gy + ':' + gx + ':' + gw, i);
  }
  const picked = new Uint8Array(items.length);
  const out: Rectangle[] = items.map(({ gx, gy, gw, gh }) => ({ gx, gy, gw, gh }));
  let changed = false;
  function trySeam(first: number, second: number | undefined, vertical: boolean) {
    if (second === undefined || picked[second]) return false;
    const a = items[first], b = items[second], left = vertical ? a.gw : a.gh, right = vertical ? b.gw : b.gh;
    const floor = !allowUnitSide && left >= 2 && right >= 2 ? 2 : 1;
    if (left <= floor && right <= floor) return false;
    const towardsEnd = right > floor && (left <= floor || (Math.imul(first + 1, 0x9e3779b9) ^ seed) < 0);
    const requested = Math.max(1, Math.floor(Math.min(left, right) * 0.08));
    const delta = towardsEnd ? Math.min(right - floor, requested) : -Math.min(left - floor, requested);
    out[first] = vertical ? { ...out[first], gw: a.gw + delta } : { ...out[first], gh: a.gh + delta };
    out[second] = vertical ? { ...out[second], gx: b.gx + delta, gw: b.gw - delta }
      : { ...out[second], gy: b.gy + delta, gh: b.gh - delta };
    picked[first] = picked[second] = 1;
    changed = true;
    return true;
  }
  for (let i = 0; i < items.length; i++) {
    if (picked[i]) continue;
    const { gx, gy, gw, gh } = items[i];
    if (!trySeam(i, west.get((gx + gw) + ':' + gy + ':' + gh), true)) {
      trySeam(i, north.get((gy + gh) + ':' + gx + ':' + gw), false);
    }
  }
  return changed ? out : null;
}

export function shuffleMoodboardToFill<T extends Tile>(
  items: T[], width: number, height: number, strength: number, partition: Partition,
): T[] | null {
  if (!Number.isFinite(strength) || strength <= 0 || !items.length) return items;
  const capacity = width * height, count = items.length;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || !Number.isSafeInteger(capacity)
    || width < 1 || height < 1 || count > capacity || new Set(items.map(item => item.id)).size !== count) return null;
  if (count === 1) {
    const box = { gx: 0, gy: 0, gw: width, gh: height };
    return sameTileGeometry(items, [box]) ? items : [{ ...items[0], ...box }];
  }

  // Every positive action is a full partition. The same geometry families and
  // match ladders are considered at every strength from the same input.
  const dense = count > 512, small = count <= 32;
  const geometrySeed = boxSeed(items);
  const near = count < capacity ? nearbyFullTiling(items, width, height, geometrySeed) : null;
  const layouts: Rectangle[][] = near ? [near] : [];
  let unchanged: Rectangle[] | undefined;
  for (let i = 0; i < (dense ? (near ? 1 : 2) : small ? 4 : 3); i++) {
    const boxes = partition(width, height, count, { seed: geometrySeed ^ salts[i], alternate: (i & 1) !== 0,
      strength: (small ? 32 : 14) + i * (small ? 17 : 11), areaJitter: small ? 0.11 + 0.035 * i : 0.02 + 0.012 * i });
    if (!boxes || boxes.length !== count) continue;
    if (sameTileGeometry(items, boxes)) {
      if (count === capacity) return items; // all slots are already locked at 1×1
      unchanged ??= boxes;
    } else {
      layouts.push(boxes);
    }
  }
  if (!layouts.length && unchanged) {
    // When tiny grids quantize all candidate cuts, reflection can still give
    // a different full tiling. Do not substitute a media-only exchange.
    for (const horizontal of [true, false]) {
      const reflected = unchanged.map(rect => ({ ...rect,
        gx: horizontal ? width - rect.gx - rect.gw : rect.gx,
        gy: horizontal ? rect.gy : height - rect.gy - rect.gh }));
      if (!sameTileGeometry(items, reflected)) layouts.push(reflected);
    }
    if (!layouts.length) {
      // Only a geometrically blocked board may relax the preferred two-cell
      // side. This changes a legal seam without leaving holes or overlap.
      const unitSide = nearbyFullTiling(items, width, height, geometrySeed, true);
      if (unitSide) layouts.push(unitSide);
    }
    if (!layouts.length) {
      // Thin strips can have no movable divider at all. The two orientations
      // below are different full covers when both axes exceed one cell and
      // there is spare area. Keep this fallback out of normal candidates.
      for (const transpose of [false, true]) {
        const across = transpose ? height : width, down = transpose ? width : height;
        const bands = Math.min(down, count), candidate: Rectangle[] = [];
        for (let band = 0; band < bands; band++) {
          const y = Math.floor(band * down / bands), gh = Math.floor((band + 1) * down / bands) - y;
          const pieces = Math.floor(count / bands) + (band < count % bands ? 1 : 0);
          for (let i = 0; i < pieces; i++) {
            const x = Math.floor(i * across / pieces), gw = Math.floor((i + 1) * across / pieces) - x;
            candidate.push(transpose ? { gx: y, gy: x, gw: gh, gh: gw } : { gx: x, gy: y, gw, gh });
          }
        }
        if (!sameTileGeometry(items, candidate)) layouts.push(candidate);
      }
    }
    if (!layouts.length) return items;
  }
  if (!layouts.length) return null;

  // Full ARTBOARD diagonal: 40 means a target of 29%; 100 can move farther
  // than the old maximum. The branch at 40 is continuous, not a mode switch.
  const amount = Math.min(1, strength / 100);
  const fraction = amount <= 0.4 ? 0.725 * amount : 0.29 + (amount - 0.4) * (0.14 / 0.60);
  const target = fraction * Math.hypot(width, height) * count;
  const old = items.map(tile => makePoint(tile, width, height));
  const orders = [0, 1, 2, 3, 4].map(axis => orderPoints(old, axis));
  type Choice = { boxes: Rectangle[]; match: ReturnType<typeof initialMatch>; swaps: Swap[];
    prefix: number; reverse: boolean; total: number; error: number };
  const selection: { best?: Choice } = {};

  function consider(boxes: Rectangle[], match: ReturnType<typeof initialMatch>,
    swaps: Swap[], prefix: number, reverse: boolean, total: number) {
    const error = Math.abs(total - target);
    const best = selection.best;
    if (!best || error < best.error || (error === best.error && total < best.total)) {
      selection.best = { boxes, match, swaps, prefix, reverse, total, error };
    }
  }

  for (const boxes of layouts) {
    const goal = boxes.map(box => makePoint(box, width, height));
    const matches = (dense ? [0, 1] : [0, 1, 2]).map(axis =>
      initialMatch(old, goal, orders[axis], orderPoints(goal, axis))).sort((a, b) => a.total - b.total);
    for (const match of dense ? matches.slice(0, 1) : matches.slice(0, small ? 3 : 2)) {
      consider(boxes, match, [], 0, false, match.total);
      if (match.total >= target) continue; // all reachable swaps in this plan add travel
      for (const axis of dense ? [0, 1, 2] : [0, 1, 2, 3, 4]) {
        const half = Math.floor(count / 2);
        for (const mode of small ? [0, 1, 2] : dense ? [0] : [0, 1]) {
          const swaps = positiveSwaps(old, goal, orders[axis], match, mode === 2 ? Math.floor(half / 2) : 0, mode === 0);
          for (const reverse of small ? [false, true] : [false]) {
            let total = match.total;
            for (let i = 0; i < swaps.length; i++) {
              total += swaps[reverse ? swaps.length - 1 - i : i].gain;
              consider(boxes, match, swaps, i + 1, reverse, total);
              if (total >= target) break;
            }
          }
        }
      }
    }
  }

  if (!selection.best) return null;
  const { boxes, match, swaps, prefix, reverse } = selection.best;
  const assigned = match.slots.slice();
  for (let i = 0; i < prefix; i++) {
    const { a, b } = swaps[reverse ? swaps.length - 1 - i : i];
    const left = assigned[a];
    assigned[a] = assigned[b];
    assigned[b] = left;
  }
  return items.map((item, index) => ({ ...item, ...boxes[assigned[index]] }));
}
