/** Small decorative field in screen coordinates. No board items or world-size bitmap. */
export type DotGrid = { offsetX: number; offsetY: number };
export const PATCH_SIZE = 192;
export const DOT_SPACING = 16;
export const DOT_RADIUS = 1;
export const DOT_OPACITY = .12;

function dotPhase(pan: number): number {
  // Snap foreground and background together before normalizing the repeated
  // tile. A whole CSS-pixel phase avoids fractional CSS-repeat raster origins.
  return Number.isFinite(pan) ? ((Math.round(pan) % DOT_SPACING) + DOT_SPACING) % DOT_SPACING : 0;
}

export function screenDotGrid(tx: number, ty: number): DotGrid {
  return { offsetX: dotPhase(tx), offsetY: dotPhase(ty) };
}

export function dotGridBackground(grid: DotGrid) {
  return {
    backgroundImage: `radial-gradient(circle at center, color-mix(in srgb, currentColor ${DOT_OPACITY * 100}%, transparent) ${DOT_RADIUS}px, transparent ${DOT_RADIUS}px)`,
    backgroundSize: `${DOT_SPACING}px ${DOT_SPACING}px`,
    backgroundPosition: `${grid.offsetX}px ${grid.offsetY}px`,
  };
}
export function nearbyDots(grid: DotGrid, x: number, y: number,
  paint: (ox: number, oy: number, dx: number, dy: number, energy: number) => void) {
  const spacing = DOT_SPACING;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const reach = Math.min(80, 4.5 * spacing);
  const amplitude = Math.min(7, spacing * .29);
  // A CSS radial gradient is centered in its tile, not at the background origin.
  const phaseX = grid.offsetX + spacing / 2, phaseY = grid.offsetY + spacing / 2;
  const x0 = Math.ceil((x - reach - phaseX) / spacing), x1 = Math.floor((x + reach - phaseX) / spacing);
  const y0 = Math.ceil((y - reach - phaseY) / spacing), y1 = Math.floor((y + reach - phaseY) / spacing);
  for (let iy = y0; iy <= y1; iy++) for (let ix = x0; ix <= x1; ix++) {
    const ox = ix * spacing + phaseX, oy = iy * spacing + phaseY;
    const rx = ox - x, ry = oy - y, d = Math.hypot(rx, ry);
    if (d >= reach) continue;
    const t = 1 - d / reach, energy = t * t * (3 - 2 * t);
    const push = amplitude * energy / Math.max(d, spacing * .2);
    paint(ox, oy, ox + rx * push, oy + ry * push, energy);
  }
}

/** Browser controller; also used by the DOM-free lifecycle tests. */
export function attachReactiveDots(viewport: HTMLElement, canvas: HTMLCanvasElement, getGrid: () => DotGrid) {
  const doc = canvas.ownerDocument, win = doc.defaultView;
  if (!win) return { refresh() {}, dispose() {} };
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)'), hover = win.matchMedia('(min-width: 1025px) and (pointer: fine) and (any-hover: hover)');
  let frame: number | null = null, rect: DOMRect | null = null, ctx: CanvasRenderingContext2D | null = null;
  let latestX = 0, latestY = 0, active = false, visible = false, disposed = false, intersecting = true;
  let bg = '', ink = '', backing = 0;
  const clear = () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    if (visible) canvas.style.visibility = 'hidden';
    active = visible = false; rect = null; bg = '';
  };
  const draw = () => {
    frame = null;
    if (!active || disposed || doc.hidden || reduce.matches || !hover.matches || !intersecting) return clear();
    const grid = getGrid();
    if (!canvas.parentElement) return clear();
    rect ??= canvas.parentElement.getBoundingClientRect();
    const x = latestX - rect.left, y = latestY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) return clear();
    ctx ??= canvas.getContext('2d');
    if (!ctx) return clear();
    if (!bg) {
      const css = win.getComputedStyle(canvas.parentElement);
      bg = css.backgroundColor; ink = css.color;
    }
    const size = Math.round(PATCH_SIZE * Math.min(2, Math.max(1, win.devicePixelRatio || 1)));
    if (size !== backing) { canvas.width = canvas.height = size; backing = size; }
    const c = ctx, scale = size / PATCH_SIZE;
    const left = Math.floor(x) - PATCH_SIZE / 2, top = Math.floor(y) - PATCH_SIZE / 2;
    c.setTransform(scale, 0, 0, scale, 0, 0);
    c.clearRect(0, 0, PATCH_SIZE, PATCH_SIZE);
    nearbyDots(grid, x, y, (ox, oy, dx, dy, energy) => {
      // Only replace the individual source dots, never the whole grid or board.
      c.globalAlpha = 1; c.fillStyle = bg;
      c.beginPath(); c.arc(ox - left, oy - top, DOT_RADIUS + .8, 0, Math.PI * 2); c.fill();
      c.globalAlpha = DOT_OPACITY + .38 * energy; c.fillStyle = ink;
      c.beginPath(); c.arc(dx - left, dy - top, DOT_RADIUS * (1 + .35 * energy), 0, Math.PI * 2); c.fill();
    });
    c.globalAlpha = 1;
    canvas.style.transform = 'translate(' + left + 'px,' + top + 'px)';
    if (!visible) canvas.style.visibility = 'visible';
    visible = true;
  };
  const queue = () => { if (frame === null) frame = win.requestAnimationFrame(draw); };
  const measure = () => { rect = null; bg = ''; if (active) queue(); };
  const refresh = () => {
    // React sets the CSS phase in the same commit. Repaint the active patch
    // before paint too: no one-frame ghost grid when wheel-zooming or panning.
    if (!active) return;
    if (frame !== null) win.cancelAnimationFrame(frame);
    draw();
  };
  const move = (e: PointerEvent) => {
    if (disposed || e.pointerType === 'touch' || e.buttons || doc.hidden || reduce.matches ||
        !hover.matches || !intersecting) return clear();
    if (active && latestX === e.clientX && latestY === e.clientY) return;
    active = true;
    latestX = e.clientX; latestY = e.clientY;
    queue();
  };
  const passive = { passive: true } as const;
  const clearEvents = ['pointerleave', 'pointercancel', 'pointerdown'] as const;
  let unbind: (() => void) | null = null;
  const updateMotionPolicy = () => {
    if (disposed || reduce.matches || !hover.matches) {
      unbind?.();
      unbind = null;
      return;
    }
    if (unbind) return;
    viewport.addEventListener('pointermove', move, passive);
    for (const name of clearEvents) viewport.addEventListener(name, clear, passive);
    doc.addEventListener('visibilitychange', clear);
    win.addEventListener('blur', clear); win.addEventListener('resize', measure);
    win.addEventListener('scroll', clear, { capture: true, passive: true });
    intersecting = true;
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
      intersecting = entries[0]?.isIntersecting ?? true;
      if (!intersecting) clear();
    });
    observer?.observe(viewport);
    const box = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    box?.observe(viewport);
    unbind = () => {
      clear(); observer?.disconnect(); box?.disconnect();
      viewport.removeEventListener('pointermove', move);
      for (const name of clearEvents) viewport.removeEventListener(name, clear);
      doc.removeEventListener('visibilitychange', clear);
      win.removeEventListener('blur', clear); win.removeEventListener('resize', measure);
      win.removeEventListener('scroll', clear, true);
    };
  };
  // A reduced-motion/no-hover desktop watches only inputs that can re-enable it.
  reduce.addEventListener('change', updateMotionPolicy); hover.addEventListener('change', updateMotionPolicy);
  updateMotionPolicy();
  return { refresh, dispose() {
    disposed = true; updateMotionPolicy();
    reduce.removeEventListener('change', updateMotionPolicy); hover.removeEventListener('change', updateMotionPolicy);
  } };
}
