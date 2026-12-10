import RBush from 'rbush';

export type BoardItem = {
  id: string;
  url: string;
  kind: string;
  gx: number;
  gy: number;
  gw: number;
  gh: number;
  approved?: boolean | number;
  natW?: number | null;
  natH?: number | null;
  natR?: number | null;
  board?: string;
  mediaView?: { zoom: number; x: number; y: number };
};

export type MergeResult<T extends BoardItem> = { items: T[]; conflicts: string[] };

function sameItem(a: BoardItem | undefined, b: BoardItem | undefined): boolean {
  if (!a || !b) return a === b;
  return a.id === b.id && a.url === b.url && a.kind === b.kind &&
    a.gx === b.gx && a.gy === b.gy && a.gw === b.gw && a.gh === b.gh &&
    !!a.approved === !!b.approved && (a.natW ?? null) === (b.natW ?? null) &&
    (a.natH ?? null) === (b.natH ?? null) && (a.natR ?? null) === (b.natR ?? null) &&
    (a.mediaView?.zoom ?? 100) === (b.mediaView?.zoom ?? 100) &&
    (a.mediaView?.x ?? 0) === (b.mediaView?.x ?? 0) &&
    (a.mediaView?.y ?? 0) === (b.mediaView?.y ?? 0);
}

export function boardItemGap(board: string): number {
  return board === 'moodboard' ? 0 : 1;
}

function overlapsWithGap(a: BoardItem, b: BoardItem, gap: number): boolean {
  return a.gx < b.gx + b.gw + gap && b.gx < a.gx + a.gw + gap &&
    a.gy < b.gy + b.gh + gap && b.gy < a.gy + a.gh + gap;
}

/** Merge independent edits by item ID; unresolved same-item or layout collisions are returned explicitly. */
export function mergeBoardItems<T extends BoardItem>(base: T[], local: T[], remote: T[], gap = 1): MergeResult<T> {
  const baseById = new Map(base.map(item => [item.id, item]));
  const localById = new Map(local.map(item => [item.id, item]));
  const remoteById = new Map(remote.map(item => [item.id, item]));
  const ids = new Set([...baseById.keys(), ...localById.keys(), ...remoteById.keys()]);
  const merged = new Map<string, T>();
  const conflicts: string[] = [];

  for (const id of ids) {
    const before = baseById.get(id), mine = localById.get(id), theirs = remoteById.get(id);
    if (sameItem(mine, theirs)) {
      if (mine) merged.set(id, mine);
    } else if (sameItem(mine, before)) {
      if (theirs) merged.set(id, theirs);
    } else if (sameItem(theirs, before)) {
      if (mine) merged.set(id, mine);
    } else {
      conflicts.push(id);
      if (mine) merged.set(id, mine);
    }
  }

  const seen = new Set<string>();
  const items = [...remote, ...local].flatMap(item => {
    const selected = merged.get(item.id);
    if (!selected || seen.has(item.id)) return [];
    seen.add(item.id);
    return [selected];
  });

  if (conflicts.length === 0) {
    const bounds = items.map((item, index) => ({
      index, minX: item.gx, minY: item.gy, maxX: item.gx + item.gw, maxY: item.gy + item.gh,
    }));
    const spatialIndex = new RBush<(typeof bounds)[number]>().load(bounds);
    for (const { index, minX, minY, maxX, maxY } of bounds) {
      const item = items[index];
      const candidates = spatialIndex.search({ minX: minX - gap, minY: minY - gap, maxX: maxX + gap, maxY: maxY + gap });
      for (const candidate of candidates) {
        if (candidate.index <= index) continue;
        const other = items[candidate.index];
        // The R-tree's inclusive bounds are a broad phase; exact comparison
        // preserves the strict model geometry, including touching mood tiles.
        if (overlapsWithGap(item, other, gap)) conflicts.push([item.id, other.id].sort().join(','));
      }
    }
  }
  conflicts.sort();
  return { items, conflicts };
}
