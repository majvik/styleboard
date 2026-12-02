type Rect = { gx: number; gy: number; gw: number; gh: number };

export function placeTile(items: Rect[], gw: number, gh: number, width: number, height: number, gap: number) {
  const maxX = width - gw, maxY = height - gh;
  if (maxX < 0 || maxY < 0) return null;
  if (!items.length) return {
    gx: Math.floor(width / 2) - Math.floor(gw / 2),
    gy: Math.floor(height / 2) - Math.floor(gh / 2),
  };
  const last = items[items.length - 1];
  const xs = new Set([0, maxX, last.gx]);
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
  const preferredY = Math.max(Math.min(top, bottom - gh), Math.min(last.gy, Math.max(top, bottom - gh)));
  const byY = [...items].sort((a, b) => a.gy - b.gy);
  let best: { gx: number; gy: number } | null = null;
  let bestArea = Infinity, bestDistance = Infinity;
  // Between two obstacle edges the same tiles block placement. At each
  // candidate x, scan their vertical spans once to find every free interval.
  for (const x of xs) {
    if (x < 0 || x > maxX) continue;
    const occupiedWidth = Math.max(right, x + gw) - Math.min(left, x);
    const consider = (from: number, to: number) => {
      if (from > to) return;
      const y = Math.max(from, Math.min(preferredY, to));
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
