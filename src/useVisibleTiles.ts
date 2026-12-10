import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import RBush from 'rbush';
import {
  collectTileMediaBudget,
  type TileMediaBounds,
  type TileMediaCamera,
  type TileMediaKind,
} from './tile-media';

export function useVisibleTiles<T extends TileMediaBounds>(
  items: T[], camera: TileMediaCamera, cell: number, container: RefObject<HTMLDivElement>,
  selectedId: string | null, getMediaKind?: (item: T) => TileMediaKind | undefined,
  activeMediaId: string | null = null,
) {
  const [viewport, setViewport] = useState({ width: 0, height: 0, top: 0 });
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      const top = parseFloat(getComputedStyle(element).paddingTop) || 0;
      setViewport(current => current.width === width && current.height === height && current.top === top
        ? current : { width, height, top });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [container]);

  const { tree, indices } = useMemo(() => {
    const entries = items.map((item, index) => ({
      index, minX: item.gx, minY: item.gy, maxX: item.gx + item.gw, maxY: item.gy + item.gh,
    }));
    return {
      tree: new RBush<(typeof entries)[number]>().load(entries),
      indices: new Map(items.map((item, index) => [item.id, index])),
    };
  }, [items]);

  const visibleTiles = useMemo(() => {
    const padding = 128;
    const unit = camera.scale * cell;
    const visible = new Set<number>(Number.isFinite(unit) && unit > 0 ? tree.search({
      minX: (-padding - camera.tx) / unit,
      maxX: (viewport.width + padding - camera.tx) / unit,
      minY: (-padding - camera.ty - viewport.top) / unit,
      maxY: (viewport.height + padding - camera.ty - viewport.top) / unit,
    }).map(entry => entry.index) : []);
    // Keep pointer capture, keyboard focus and intentional playback/interaction.
    for (const id of [selectedId, activeMediaId]) {
      const index = id === null ? undefined : indices.get(id);
      if (index !== undefined) visible.add(index);
    }
    return [...visible].sort((a, b) => a - b).map(index => items[index]);
  }, [items, tree, indices, camera, cell, viewport, selectedId, activeMediaId]);

  const mediaTileIds = useMemo(() => getMediaKind
    ? collectTileMediaBudget(visibleTiles, camera, cell, viewport, getMediaKind, selectedId, activeMediaId)
    : new Set(visibleTiles.map(item => item.id)),
    [visibleTiles, camera, cell, viewport, getMediaKind, selectedId, activeMediaId]);

  return { visibleTiles, viewport, mediaTileIds };
}
