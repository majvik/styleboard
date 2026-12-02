import { useLayoutEffect, useMemo, useState, type RefObject } from 'react';
import RBush from 'rbush';

type Bounds = { id: string; gx: number; gy: number; gw: number; gh: number };
type Camera = { scale: number; tx: number; ty: number };

export function useVisibleTiles<T extends Bounds>(
  items: T[], camera: Camera, cell: number, container: RefObject<HTMLDivElement>, selectedId: string | null,
) {
  const [viewport, setViewport] = useState({ width: 0, height: 0, top: 0 });
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setViewport({
      width: element.clientWidth, height: element.clientHeight,
      top: parseFloat(getComputedStyle(element).paddingTop) || 0,
    });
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
    const visible = tree.search({
      minX: (-padding - camera.tx) / unit,
      maxX: (viewport.width + padding - camera.tx) / unit,
      minY: (-padding - camera.ty - viewport.top) / unit,
      maxY: (viewport.height + padding - camera.ty - viewport.top) / unit,
    }).map(entry => entry.index);
    // Keep pointer capture and keyboard focus while the selected tile leaves view.
    const selected = selectedId === null ? undefined : indices.get(selectedId);
    if (selected !== undefined && !visible.includes(selected)) visible.push(selected);
    return visible.sort((a, b) => a - b).map(index => items[index]);
  }, [items, tree, indices, camera, cell, viewport, selectedId]);
  return { visibleTiles, viewport };
}
