import { memo, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { PATCH_SIZE, attachReactiveDots, type DotGrid } from './reactive-dots';

type Props = DotGrid & { viewportRef: RefObject<HTMLElement | null> };

/** Must be the first background layer, below both overview and interactive tiles. */
export const ReactiveDots = memo(function ReactiveDots({ viewportRef, spacing, radius, tx, ty }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const grid = useRef<DotGrid>({ spacing, radius, tx, ty });
  const control = useRef<ReturnType<typeof attachReactiveDots> | null>(null);
  useLayoutEffect(() => {
    grid.current = { spacing, radius, tx, ty };
    control.current?.clear();
  }, [spacing, radius, tx, ty]);
  useEffect(() => {
    const stage = viewportRef.current, canvas = ref.current;
    if (!stage || !canvas) return;
    const c = attachReactiveDots(stage, canvas, () => grid.current);
    control.current = c;
    return () => { c.dispose(); control.current = null; };
  }, [viewportRef]);
  return <canvas ref={ref} aria-hidden="true" width={1} height={1}
    style={{ position: 'absolute', top: 0, left: 0, display: 'block', width: PATCH_SIZE,
      height: PATCH_SIZE, visibility: 'hidden', pointerEvents: 'none' }} />;
});
