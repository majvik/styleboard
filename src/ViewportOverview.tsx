import { useLayoutEffect, useRef } from 'react';
import type { OverviewRect } from './viewport-engine';

const MAX_BACKING_PIXELS = 4_194_304;
const MAX_BACKING_SIDE = 4096;

/** One raster backing surface of viewport size, never artboard size. No media or controls. */
export function ViewportOverview({ rects, width, height }: {
  rects: readonly OverviewRect[];
  width: number;
  height: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || height <= 0) return;
    const scale = Math.min(window.devicePixelRatio || 1, 2, MAX_BACKING_SIDE / width,
      MAX_BACKING_SIDE / height, Math.sqrt(MAX_BACKING_PIXELS / (width * height)));
    const pixelWidth = Math.max(1, Math.floor(width * scale));
    const pixelHeight = Math.max(1, Math.floor(height * scale));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    context.clearRect(0, 0, width, height);
    const style = getComputedStyle(canvas);
    context.fillStyle = style.getPropertyValue('--sb-overview-fill').trim() || 'rgba(255,255,255,.18)';
    for (const rect of rects) {
      // Preserve silhouettes smaller than one logical CSS pixel while still clipping to the surface.
      context.fillRect(rect.x, rect.y, Math.max(rect.width, 1), Math.max(rect.height, 1));
    }
    context.fillStyle = context.strokeStyle = style.getPropertyValue('--sb-approved-color').trim() || '#10b981';
    context.lineWidth = 1;
    for (const { approval: marker } of rects) {
      if (!marker) continue;
      if ('width' in marker && Math.min(marker.width, marker.height) >= 2) {
        context.strokeRect(marker.x + .5, marker.y + .5, marker.width - 1, marker.height - 1);
      } else {
        context.fillRect(marker.x, marker.y, 1, 1);
      }
    }
  }, [height, rects, width]);

  if (!rects.length || width <= 0 || height <= 0) return null;
  return <canvas aria-hidden="true" ref={canvasRef} data-overview-rects={rects.length} style={{
    position: 'absolute', inset: 0, display: 'block', width: '100%', height: '100%', pointerEvents: 'none',
  }} />;
}