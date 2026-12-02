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
  // Follow only contiguous shared dividers, including T junctions.
  if (sharedDividers) {
    for (const member of moving) {
      const leadingEdge = member[origin] === line;
      for (const other of prev) {
        if ((leadingEdge ? end(other) : other[origin]) === line && overlaps(member, other, 0)) moving.add(other);
      }
    }
  }

  let low = -line;
  let high = limit - line;
  for (const member of moving) {
    const leadingEdge = member[origin] === line;
    if (leadingEdge) high = Math.min(high, member[size] - 1);
    else low = Math.max(low, 1 - member[size]);
    for (const other of prev) {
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
