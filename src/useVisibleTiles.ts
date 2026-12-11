import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  extendedTileWorldRect, mayReuseViewportSnapshot, resolveArtboardDisplayEdge, tileForDisplayMedia,
  ViewportTileIndex, type ArtboardEdgeProjection, type OverviewRect, type Point, type WorldRect,
} from './viewport-engine';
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
  artboardEdge?: ArtboardEdgeProjection, showApproval = false,
) {
  const { gridWidth, gridHeight, pixelWidth, pixelHeight } = artboardEdge ?? {};
  const displayEdge = useMemo(() => gridWidth === undefined || gridHeight === undefined
    || pixelWidth === undefined || pixelHeight === undefined ? undefined
    : resolveArtboardDisplayEdge(items, cell, { gridWidth, gridHeight, pixelWidth, pixelHeight }),
  [items, cell, gridWidth, gridHeight, pixelWidth, pixelHeight]);
  const displayEdgeKey = displayEdge
    ? [cell, displayEdge.gridWidth, displayEdge.gridHeight, displayEdge.pixelWidth, displayEdge.pixelHeight].join(':')
    : undefined;
  const getTileDisplayExtent = useCallback((item: T) => {
    const { width, height } = extendedTileWorldRect(item, cell, displayEdge);
    return { width, height };
  }, [cell, displayEdge]);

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
    instance.sync(items, cell, displayEdge);
    return instance;
  });
  const [indexed, setIndexed] = useState(() => ({ items, displayEdgeKey }));
  const indexIsCurrent = indexed.items === items && indexed.displayEdgeKey === displayEdgeKey;
  useLayoutEffect(() => {
    if (indexIsCurrent) return;
    // Update only after commit; a discarded React render cannot mutate the live spatial index.
    index.sync(items, cell, displayEdge);
    setIndexed({ items, displayEdgeKey });
  }, [index, indexIsCurrent, items, cell, displayEdge, displayEdgeKey]);

  const { scale, tx, ty } = camera;
  const { x, y, width, height } = contentBounds ?? {};
  const options = useMemo(() => ({
    camera: { scale, tx, ty }, cell, viewport, selectedId, activeMediaId, sceneKey, displayEdgeKey, showApproval,
    contentBounds: x === undefined || y === undefined || width === undefined || height === undefined
      ? undefined : { x, y, width, height },
  }), [scale, tx, ty, cell, viewport, selectedId, activeMediaId, sceneKey, displayEdgeKey, showApproval, x, y, width, height]);
  const previousScene = useRef<{
    detail: T[];
    overview: OverviewRect[];
    detailIds: ReadonlySet<string>;
    mediaTileIds: ReadonlySet<string>;
    options: typeof options;
  } | null>(null);
  const scene = useMemo(() => {
    const previous = previousScene.current;
    if (!indexIsCurrent) {
      // Preserve pointer capture for same-board geometry edits. Do not mount stale
      // media on a board/camera change or recalibrate old cards with a new viewport.
      return previous && mayReuseViewportSnapshot(previous.options, options) ? previous : null;
    }
    const next = index.scene({
      ...options,
      previousDetailIds: previous?.options.sceneKey === options.sceneKey ? previous?.detailIds : undefined,
    });
    const detailIds = new Set(next.detail.map(item => item.id));
    const originals = displayEdge && getMediaKind ? new Map<string, T>() : undefined;
    const mediaTiles = originals ? next.detail.map(item => {
      originals.set(item.id, item);
      return tileForDisplayMedia(item, cell, displayEdge);
    }) : next.detail;
    const mediaTileIds = getMediaKind
      ? collectTileMediaBudget(mediaTiles, options.camera, cell, viewport,
        item => getMediaKind(originals?.get(item.id) ?? item), selectedId, activeMediaId)
      : detailIds;
    return { ...next, detailIds, mediaTileIds, options };
  }, [index, indexIsCurrent, options, getMediaKind, cell, viewport, selectedId, activeMediaId, displayEdge]);
  useLayoutEffect(() => {
    if (scene && indexIsCurrent) previousScene.current = scene;
  }, [indexIsCurrent, scene]);

  const pickTileAt = useCallback((point: Point) => scene ? index.pick(point, options) : undefined,
    [scene, index, options]);

  return {
    visibleTiles: scene?.detail ?? [],
    viewport,
    mediaTileIds: scene?.mediaTileIds ?? new Set<string>(),
    overviewRects: scene?.overview ?? [],
    getTileDisplayExtent,
    pickTileAt,
  };
}