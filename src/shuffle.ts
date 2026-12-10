type Slot = { id: string; gx: number; gy: number; gw: number; gh: number };
type Point = { index: number; x: number; y: number };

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

const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

function shufflePlan<T extends Slot>(items: T[], seed: number) {
  const points: Point[] = [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < items.length; i++) {
    const { gx, gy, gw, gh } = items[i];
    const x = gx + gw / 2, y = gy + gh / 2;
    points.push({ index: i, x, y });
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  const alongX = maxX - minX >= maxY - minY;
  points.sort((a, b) => alongX ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x);

  // Reserve some short, disjoint local pairs for lower strengths. Seed is
  // just a stable tie breaker: it never changes the movement budget.
  const near: { cycle: Point[]; length: number; aspectDelta: number; tie: number }[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const a = points[i], b = points[i + 1];
    const first = items[a.index], second = items[b.index];
    near.push({
      cycle: [a, b], length: distance(a, b),
      aspectDelta: Math.abs(Math.log(first.gw / first.gh) - Math.log(second.gw / second.gh)),
      tie: tieHash(first.id, tieHash(second.id, seed)),
    });
  }
  near.sort((a, b) => a.length - b.length || a.aspectDelta - b.aspectDelta || a.tie - b.tie);
  const nearCount = points.length < 4 ? 0 : Math.max(1, Math.floor(points.length / 6));
  const localCycles = near.slice(0, nearCount).map(({ cycle }) => cycle);
  const local = new Set(localCycles.flat().map(point => point.index));
  const rest = points.filter(point => !local.has(point.index));

  // Move across increasingly broad spans for the rest. Interleave opposite
  // ends to generate longer cycles, then order cycles by their first jump.
  // Three-or-more cycles don't simply undo a previous full-strength shuffle.
  const broadCycles: Point[][] = [];
  let lo = 0, hi = rest.length - 1;
  while (lo < hi) {
    const remaining = hi - lo + 1;
    const length = remaining <= 5 ? remaining : remaining === 6 ? 3 : 4;
    const cycle: Point[] = [];
    for (let i = 0; i < length; i++) cycle.push(i % 2 === 0 ? rest[lo++] : rest[hi--]);
    broadCycles.push(cycle);
  }
  broadCycles.sort((a, b) => distance(a[0], a[1]) - distance(b[0], b[1]));
  return [...localCycles, ...broadCycles];
}

export function shuffleTilesByStrength<T extends Slot>(
  items: T[], width: number, height: number, strength: number, seed = 0x811c9dc5,
): T[] | null {
  if (!Number.isFinite(strength) || strength <= 0 || items.length < 2) return items;
  if (!validSlots(items, width, height)) return null;
  const cycles = shufflePlan(items, seed);
  const target = Math.max(2, Math.round(items.length * Math.min(100, strength) / 100));
  const out = items.slice();
  let moved = 0;
  for (const cycle of cycles) {
    if (moved >= target) break;
    const count = Math.min(cycle.length, Math.max(2, target - moved));
    for (let i = 0; i < count; i++) {
      const current = cycle[i], next = cycle[(i + 1) % count];
      const { gx, gy, gw, gh } = items[next.index];
      out[current.index] = { ...items[current.index], gx, gy, gw, gh };
    }
    moved += count;
  }
  // Strength extends a fixed sequence of cycles. Appending a slot replaces
  // one edge by a two-edge path, so total travel cannot shrink as it grows.
  return out;
}
