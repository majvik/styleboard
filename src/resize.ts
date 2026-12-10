type TileBounds = { id: string; gx: number; gy: number; gw: number; gh: number };
export type Dir = 'right' | 'left' | 'down' | 'up';

export function computeEdgeShift<T extends TileBounds>(
  prev: T[], id: string, edge: Dir, delta: number, W: number, H: number, sharedDividers: boolean, gutter: number,
): { next: T[]; applied: number } {
  const unchanged = { next: prev, applied: 0 };
  const tile = prev.find(item => item.id === id);
  if (!tile || !delta) return unchanged;
  const horizontal = edge === 'left' || edge === 'right';
  const origin = horizontal ? 'gx' : 'gy';
  const size = horizontal ? 'gw' : 'gh';
  const cross = horizontal ? 'gy' : 'gx';
  const span = horizontal ? 'gh' : 'gw';
  const limit = horizontal ? W : H;
  const end = (item: T) => item[origin] + item[size];
  const overlaps = (a: T, b: T, gap: number) =>
    a[cross] < b[cross] + b[span] + gap && b[cross] < a[cross] + a[span] + gap;
  const leading = edge === 'left' || edge === 'up';
  const line = leading ? tile[origin] : end(tile);
  const moving = new Set([tile]);
  // Only cards that end or start on this divider can join a shared
  // resize. Index those cards by their perpendicular spans instead of
  // scanning the whole artboard for every member of a T-junction.
  if (sharedDividers && prev.length >= 128) {
    const index = (items: T[]) => {
      items.sort((a, b) => a[cross] - b[cross]);
      let max = -Infinity;
      const ends = items.map(item => (max = Math.max(max, item[cross] + item[span])));
      return { items, ends };
    };
    const leadingMembers = index(prev.filter(item => item[origin] === line));
    const trailingMembers = index(prev.filter(item => end(item) === line));
    for (const member of moving) {
      const { items, ends } = member[origin] === line ? trailingMembers : leadingMembers;
      let lo = 0, hi = items.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (ends[mid] <= member[cross]) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < items.length && items[i][cross] < member[cross] + member[span]; i++) {
        if (overlaps(member, items[i], 0)) moving.add(items[i]);
      }
    }
  } else if (sharedDividers) {
    for (const member of moving) {
      const leadingEdge = member[origin] === line;
      for (const other of prev) {
        if ((leadingEdge ? end(other) : other[origin]) === line && overlaps(member, other, 0)) moving.add(other);
      }
    }
  }

  let low = -line;
  let high = limit - line;
  // Cards on the other side of a moving edge cannot constrain that edge.
  const before = moving.size > 1 ? prev.filter(item => !moving.has(item) && end(item) <= line) : prev;
  const after = moving.size > 1 ? prev.filter(item => !moving.has(item) && item[origin] >= line) : prev;
  for (const member of moving) {
    const leadingEdge = member[origin] === line;
    if (leadingEdge) high = Math.min(high, member[size] - 1);
    else low = Math.max(low, 1 - member[size]);
    for (const other of leadingEdge ? before : after) {
      if (moving.has(other) || !overlaps(member, other, gutter)) continue;
      if (leadingEdge && end(other) <= line) low = Math.max(low, Math.min(0, end(other) + gutter - line));
      if (!leadingEdge && other[origin] >= line) high = Math.min(high, Math.max(0, other[origin] - gutter - line));
    }
  }
  const applied = Math.min(high, Math.max(low, delta));
  if (!applied) return unchanged;
  const next = prev.map(item => {
    if (!moving.has(item)) return item;
    return item[origin] === line
      ? { ...item, [origin]: line + applied, [size]: item[size] - applied }
      : { ...item, [size]: item[size] + applied };
  });
  return { next, applied };
}

// Resolve the latest absolute grid offset against the pointer-down snapshot.
// A shared divider can have different members after an orthogonal shift,
// so applying pointer deltas incrementally would make the final geometry
// depend on how the pointer got there. Keep axis order stable for corners.
export function computeResizeDraft<T extends TileBounds>(
  base: T[],
  id: string,
  horizontal: 'left' | 'right' | null | undefined,
  vertical: 'up' | 'down' | null | undefined,
  dx: number,
  dy: number,
  W: number,
  H: number,
  sharedDividers: boolean,
  gutter: number,
): { next: T[]; appliedX: number; appliedY: number } {
  let next = base;
  let appliedX = 0;
  let appliedY = 0;
  if (horizontal && Number.isSafeInteger(dx) && dx !== 0) {
    ({ next, applied: appliedX } = computeEdgeShift(base, id, horizontal, dx, W, H, sharedDividers, gutter));
  }
  if (vertical && Number.isSafeInteger(dy) && dy !== 0) {
    ({ next, applied: appliedY } = computeEdgeShift(next, id, vertical, dy, W, H, sharedDividers, gutter));
  }
  return { next, appliedX, appliedY };
}
