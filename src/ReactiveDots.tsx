import { memo, useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { compactEditorMatches, subscribeCompactEditor } from './compact-editor';
import { PATCH_SIZE, attachReactiveDots, dotGridBackground, screenDotGrid } from './reactive-dots';

type Props = { viewportRef: RefObject<HTMLElement | null>; tx: number; ty: number };

/** Static grid and cursor patch share one screen-space phase inside the artboard clip. */
export const ReactiveDots = memo(function ReactiveDots({ viewportRef, tx, ty }: Props) {
  const compact = useSyncExternalStore(subscribeCompactEditor, compactEditorMatches, () => false);
  const ref = useRef<HTMLCanvasElement>(null);
  const { offsetX, offsetY } = screenDotGrid(tx, ty);
  const grid = useRef({ offsetX, offsetY });
  const control = useRef<ReturnType<typeof attachReactiveDots> | null>(null);
  useLayoutEffect(() => {
    grid.current = { offsetX, offsetY };
    control.current?.refresh();
  }, [offsetX, offsetY]);
  useEffect(() => {
    const stage = viewportRef.current, canvas = ref.current;
    if (compact || !stage || !canvas) return;
    const c = attachReactiveDots(stage, canvas, () => grid.current);
    control.current = c;
    return () => { c.dispose(); control.current = null; };
  }, [compact, viewportRef]);
  return <div className="sb-canvas-window" aria-hidden="true" style={dotGridBackground({ offsetX, offsetY })}>
    {!compact && <canvas ref={ref} width={1} height={1}
      style={{ position: 'absolute', top: 0, left: 0, display: 'block', width: PATCH_SIZE,
        height: PATCH_SIZE, visibility: 'hidden', pointerEvents: 'none' }} />}
  </div>;
});
