import RBush from 'rbush';

type Slot = { id: string; gx: number; gy: number; gw: number; gh: number };

function tieHash(id: string, seed: number) {
  let hash = seed | 0;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

function validSlots(items: Slot[], width: number, height: number) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) return false;
  const ids = new Set<string>();
  const edges: { x: number; top: number; bottom: number; delta: number }[] = [];
  const ys = new Set<number>();
  for (const tile of items) {
    const { id, gx, gy, gw, gh } = tile;
    if (ids.has(id) || ![gx, gy, gw, gh].every(Number.isSafeInteger) || gx < 0 || gy < 0 ||
        gw < 1 || gh < 1 || gx + gw > width || gy + gh > height) return false;
    ids.add(id);
    ys.add(gy);
    ys.add(gy + gh);
    edges.push({ x: gx, top: gy, bottom: gy + gh, delta: 1 }, { x: gx + gw, top: gy, bottom: gy + gh, delta: -1 });
  }
  // Sweep x, measuring coverage over compressed y spans. Ends precede starts
  // at equal x so touching slots remain legal. This also handles dense boards
  // without running the old quadratic validator.
  const sortedY = [...ys].sort((a, b) => a - b);
  const ranks = new Map(sortedY.map((value, i) => [value, i]));
  const size = sortedY.length - 1;
  const max = new Int32Array(4 * size);
  const lazy = new Int32Array(4 * size);
  const update = (node: number, left: number, right: number, from: number, to: number, delta: number): void => {
    if (right <= from || left >= to) return;
    if (from <= left && right <= to) {
      lazy[node] += delta;
      max[node] += delta;
      return;
    }
    const mid = (left + right) >>> 1;
    update(node * 2, left, mid, from, to, delta);
    update(node * 2 + 1, mid, right, from, to, delta);
    max[node] = lazy[node] + Math.max(max[node * 2], max[node * 2 + 1]);
  };
  edges.sort((a, b) => a.x - b.x || a.delta - b.delta);

  for (const { top, bottom, delta } of edges) {
    update(1, 0, size, ranks.get(top)!, ranks.get(bottom)!, delta);
    if (max[1] > 1) return false;
  }
  return true;
}
type Seam = { first: number; second: number; vertical: boolean; shift: number; rank: number };

function planSeams(items: Slot[], seed: number) {
  const startsX = new Map<string, number>();
  const startsY = new Map<string, number>();
  for (let index = 0; index < items.length; index++) {
    const { gx, gy, gw, gh } = items[index];
    startsX.set(gx + ':' + gy + ':' + gh, index);
    startsY.set(gy + ':' + gx + ':' + gw, index);
  }

  const candidates: Seam[] = [];
  function add(first: number, second: number | undefined, vertical: boolean) {
    if (second === undefined) return;
    const a = items[first], b = items[second];
    const left = vertical ? a.gw : a.gh, right = vertical ? b.gw : b.gh;
    // Keep an existing one-cell legacy side, but do not make a healthy card
    // narrower than the original Moodboard's two-cell BSP floor.
    const desiredFloor = Math.max(2, Math.floor((left + right) * 0.18));
    const maxMove = Math.max(1, Math.floor(Math.min(left, right) * 0.45));
    const towardStart = Math.min(maxMove, left - Math.min(left, desiredFloor));
    const towardEnd = Math.min(maxMove, right - Math.min(right, desiredFloor));
    if (!towardStart && !towardEnd) return;
    const state = Math.imul(left, 31) ^ Math.imul(right, 131) ^ (vertical ? 0x9e3779b9 : 0);
    const rank = tieHash(a.id, tieHash(b.id, seed ^ state));
    const preferEnd = (rank & 2) === 0 ? (rank & 1) === 0 : left >= right;
    const towardsEnd = towardEnd > 0 && (!towardStart || preferEnd);
    candidates.push({ first, second, vertical, shift: towardsEnd ? towardEnd : -towardStart, rank });
  }

  for (let index = 0; index < items.length; index++) {
    const { gx, gy, gw, gh } = items[index];
    add(index, startsX.get((gx + gw) + ':' + gy + ':' + gh), true);
    add(index, startsY.get((gy + gh) + ':' + gx + ':' + gw), false);
  }

  // The chosen groups are fixed for the same starting geometry, independent
  // of intensity. No tile participates twice, so their unions stay disjoint.
  candidates.sort((a, b) => a.rank - b.rank || a.first - b.first || a.second - b.second);
  const used = new Uint8Array(items.length);
  const seams: Seam[] = [];
  for (const seam of candidates) {
    if (used[seam.first] || used[seam.second]) continue;
    used[seam.first] = used[seam.second] = 1;
    seams.push(seam);
  }
  return seams;
}

export function hasTileGaps(items: readonly Slot[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity, occupied = 0;
  for (const { gx, gy, gw, gh } of items) {
    left = Math.min(left, gx); top = Math.min(top, gy);
    right = Math.max(right, gx + gw); bottom = Math.max(bottom, gy + gh);
    occupied += gw * gh;
  }
  return items.length > 1 && occupied < (right - left) * (bottom - top);
}

type Footprint = { minX: number; minY: number; maxX: number; maxY: number; index: number };

function reshapeSparseTiles<T extends Slot>(
  items: T[], width: number, height: number, power: number, seed: number, eligible?: (index: number) => boolean,
) {
  const tree = new RBush<Footprint>();
  const footprints = items.map(({ gx, gy, gw, gh }, index) => ({ minX: gx, minY: gy, maxX: gx + gw, maxY: gy + gh, index }));
  tree.load(footprints);
  const ranks = items.map(({ id, gx, gy, gw, gh }, index) => ({
    index, rank: tieHash(id, seed ^ Math.imul(gx + gw, 197) ^ Math.imul(gy + gh, 113)),
  })).filter(({ index }) => !eligible || eligible(index)).sort((a, b) => a.rank - b.rank || a.index - b.index);
  let budget = Math.ceil(ranks.length * power);
  let out: T[] | undefined;
  for (const { index, rank } of ranks) {
    if (!budget) break;
    const tile = items[index], box = footprints[index];
    const distance = Math.max(1, Math.floor(Math.min(tile.gw, tile.gh) * 0.45 * power));
    // Do not fill the space between isolated cards. Change a single edge
    // locally, alternating growth and shrinkage as geometry changes.
    const magnitudes = distance === 1 ? [1] : [distance, 1];
    const grow = (rank & 4) === 0;
    const amounts = grow ? [...magnitudes, ...magnitudes.map(n => -n)] : [...magnitudes.map(n => -n), ...magnitudes];
    let next: Footprint | undefined;
    for (const amount of amounts) {
      for (let side = 0; side < 4; side++) {
        const edge = (side + rank) & 3;
        const candidate = { ...box };
        if (edge === 0) candidate.minX -= amount;
        if (edge === 1) candidate.minY -= amount;
        if (edge === 2) candidate.maxX += amount;
        if (edge === 3) candidate.maxY += amount;
        if (candidate.minX < 0 || candidate.minY < 0 || candidate.maxX > width || candidate.maxY > height
          || candidate.maxX - candidate.minX < Math.min(tile.gw, 2)
          || candidate.maxY - candidate.minY < Math.min(tile.gh, 2)) continue;
        const blocked = tree.search(candidate).some(other => other.index !== index
          && candidate.minX < other.maxX && candidate.maxX > other.minX
          && candidate.minY < other.maxY && candidate.maxY > other.minY);
        if (!blocked) { next = candidate; break; }
      }
      if (next) break;
    }
    if (!next) continue;
    if (!out) out = items.slice();
    out[index] = { ...tile, gx: next.minX, gy: next.minY, gw: next.maxX - next.minX, gh: next.maxY - next.minY };
    tree.remove(box);
    tree.insert(next);
    budget--;
  }
  return out ?? items;
}

export function sameTileGeometry(before: readonly Slot[], after: readonly Slot[]) {
  if (before.length !== after.length) return false;
  const key = ({ gx, gy, gw, gh }: Slot) => gx + ':' + gy + ':' + gw + ':' + gh;
  const rectangles = new Set(before.map(key));
  return rectangles.size === before.length && after.every(tile => rectangles.delete(key(tile)));
}

export function shuffleTilesByStrength<T extends Slot>(
  items: T[], width: number, height: number, strength: number, seed = 0x811c9dc5,
): T[] | null {
  if (!Number.isFinite(strength) || strength <= 0 || items.length < 2) return items;
  if (!validSlots(items, width, height)) return null;
  const power = Math.min(1, strength / 100);
  const seams = planSeams(items, seed);
  if (!seams.length) return hasTileGaps(items) ? reshapeSparseTiles(items, width, height, power, seed) : items;

  const out = items.slice();
  const budget = Math.ceil(seams.length * power);
  for (let i = 0; i < budget; i++) {
    const { first, second, vertical, shift, rank } = seams[i];
    const a = items[first], b = items[second];
    const delta = Math.sign(shift) * Math.max(1, Math.floor(Math.abs(shift) * power));
    const firstBox = { gx: a.gx, gy: a.gy, gw: a.gw + (vertical ? delta : 0), gh: a.gh + (vertical ? 0 : delta) };
    const secondBox = { gx: b.gx + (vertical ? delta : 0), gy: b.gy + (vertical ? 0 : delta),
      gw: b.gw - (vertical ? delta : 0), gh: b.gh - (vertical ? 0 : delta) };
    // Also rearrange media when moving the seam away from equal sizes. That
    // way swapping cannot cancel either size change or weaken the strength curve.
    const difference = vertical ? a.gw - b.gw : a.gh - b.gh;
    const swap = difference === 0 || ((rank & 2) !== 0 && difference * delta > 0);
    out[first] = { ...a, ...(swap ? secondBox : firstBox) };
    out[second] = { ...b, ...(swap ? firstBox : secondBox) };
  }
  if (power > 0.60 && budget * 2 < items.length && hasTileGaps(items)) {
    // At higher intensities also reach unpaired cards, still only via free
    // adjacent edges. A gapped board never repacks through its empty space.
    return reshapeSparseTiles(out, width, height, (power - 0.60) / 0.40, seed ^ 0x9e3779b9,
      index => out[index] === items[index]);
  }
  return out;
}
