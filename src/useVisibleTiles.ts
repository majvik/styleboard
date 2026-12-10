import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { mayReuseViewportSnapshot, ViewportTileIndex, type Point, type WorldRect } from './viewport-engine';
import {
  collectTileMediaBudget,
  type TileMediaBounds,
  type TileMediaCamera,
  type TileMediaKind,
} from './tile-media';

export function useVisibleTiles<T extends TileMediaBounds>(
  items: T[], camera: TileMediaCamera, cell: number, container: RefObject<HTMLDivElement>,
  selectedId: string | null, getMediaKind?: (item: T) => TileMediaKind | undefined,
  activeMediaId: string | null = null, contentBounds?: WorldRect, sceneKey?: string,
) {
  const [viewport, setViewport] = useState({ width: 0, height: 0, top: 0 });
  const observation = useRef<{ element: HTMLDivElement; disconnect: () => void } | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (observation.current?.element === element || (!element && !observation.current)) return;
    observation.current?.disconnect();
    observation.current = null;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setViewport(current => current.width === width && current.height === height
        ? current : { width, height, top: 0 });
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      observation.current = { element, disconnect: () => observer.disconnect() };
    } else {
      window.addEventListener('resize', measure);
      observation.current = { element, disconnect: () => window.removeEventListener('resize', measure) };
    }
  });
  useLayoutEffect(() => () => {
    observation.current?.disconnect();
    observation.current = null;
  }, []);

  const [index] = useState(() => {
    const instance = new ViewportTileIndex<T>();
    instance.sync(items);
    return instance;
  });
  const [indexedItems, setIndexedItems] = useState(items);
  useLayoutEffect(() => {
    if (indexedItems === items) return;
    // Update only after commit; a discarded React render cannot mutate the live spatial index.
    index.sync(items);
    setIndexedItems(items);
  }, [index, indexedItems, items]);

  const { scale, tx, ty } = camera;
  const { x, y, width, height } = contentBounds ?? {};
  const options = useMemo(() => ({
    camera: { scale, tx, ty }, cell, viewport, selectedId, activeMediaId, sceneKey,
    contentBounds: x === undefined || y === undefined || width === undefined || height === undefined
      ? undefined : { x, y, width, height },
  }), [scale, tx, ty, cell, viewport, selectedId, activeMediaId, sceneKey, x, y, width, height]);
  const previousScene = useRef<{
    detail: T[];
    overview: WorldRect[];
    detailIds: ReadonlySet<string>;
    mediaTileIds: ReadonlySet<string>;
    options: typeof options;
  } | null>(null);
  const scene = useMemo(() => {
    const previous = previousScene.current;
    if (indexedItems !== items) {
      // Preserve pointer capture for same-board geometry edits. Do not mount stale
      // media on a board/camera change or recalibrate old cards with a new viewport.
      return previous && mayReuseViewportSnapshot(previous.options, options) ? previous : null;
    }
    const next = index.scene({
      ...options,
      previousDetailIds: previous?.options.sceneKey === options.sceneKey ? previous?.detailIds : undefined,
    });
    const detailIds = new Set(next.detail.map(item => item.id));
    const mediaTileIds = getMediaKind
      ? collectTileMediaBudget(next.detail, options.camera, cell, viewport, getMediaKind, selectedId, activeMediaId)
      : detailIds;
    return { ...next, detailIds, mediaTileIds, options };
  }, [index, indexedItems, items, options, getMediaKind, cell, viewport, selectedId, activeMediaId]);
  useLayoutEffect(() => {
    if (scene && indexedItems === items) previousScene.current = scene;
  }, [indexedItems, items, scene]);

  const pickTileAt = useCallback((point: Point) => scene ? index.pick(point, options) : undefined,
    [scene, index, options]);

  return {
    visibleTiles: scene?.detail ?? [],
    viewport,
    mediaTileIds: scene?.mediaTileIds ?? new Set<string>(),
    overviewRects: scene?.overview ?? [],
    pickTileAt,
  };
}