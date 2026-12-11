/** Small decorative field in screen coordinates. No board items or world-size bitmap. */
export type DotGrid = { spacing: number; radius: number; tx: number; ty: number };
export const PATCH_SIZE = 192;
export function nearbyDots(grid: DotGrid, x: number, y: number,
  paint: (ox: number, oy: number, dx: number, dy: number, energy: number) => void) {
  const { spacing, tx, ty, radius } = grid;
  if (![spacing, tx, ty, radius, x, y].every(Number.isFinite) || spacing < 4 || radius <= 0) return;
  const reach = Math.min(80, 4.5 * spacing);
  const amplitude = Math.min(7, spacing * .29);
  // A CSS radial gradient is centered in its tile, not at the background origin.
  const phaseX = (tx % spacing) + spacing / 2, phaseY = (ty % spacing) + spacing / 2;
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
  if (!win) return { clear() {}, dispose() {} };
  const reduce = win.matchMedia('(prefers-reduced-motion: reduce)'), hover = win.matchMedia('(any-hover: hover)');
  let frame: number | null = null, rect: DOMRect | null = null, ctx: CanvasRenderingContext2D | null = null;
  let latestX = 0, latestY = 0, visible = false, disposed = false, intersecting = true;
  let bg = '', ink = '', backing = 0;
  const clear = () => {
    if (frame !== null) win.cancelAnimationFrame(frame);
    frame = null;
    if (visible) canvas.style.visibility = 'hidden';
    visible = false; rect = null; bg = '';
  };
  const draw = () => {
    frame = null;
    if (disposed || doc.hidden || reduce.matches || !hover.matches || !intersecting) return clear();
    const grid = getGrid();
    if (grid.spacing < 4 || !canvas.parentElement) return clear();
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
      c.beginPath(); c.arc(ox - left, oy - top, grid.radius + .8, 0, Math.PI * 2); c.fill();
      c.globalAlpha = .12 + .38 * energy; c.fillStyle = ink;
      c.beginPath(); c.arc(dx - left, dy - top, grid.radius * (1 + .35 * energy), 0, Math.PI * 2); c.fill();
    });
    c.globalAlpha = 1;
    canvas.style.transform = 'translate(' + left + 'px,' + top + 'px)';
    if (!visible) canvas.style.visibility = 'visible';
    visible = true;
  };
  const move = (e: PointerEvent) => {
    if (disposed || e.pointerType === 'touch' || e.buttons || doc.hidden || reduce.matches ||
        !hover.matches || !intersecting || getGrid().spacing < 4) return clear();
    latestX = e.clientX; latestY = e.clientY;
    if (frame === null) frame = win.requestAnimationFrame(draw);
  };
  const passive = { passive: true } as const;
  viewport.addEventListener('pointermove', move, passive);
  const clearEvents = ['pointerleave', 'pointercancel', 'pointerdown', 'wheel'] as const;
  for (const name of clearEvents) viewport.addEventListener(name, clear, passive);
  doc.addEventListener('visibilitychange', clear);
  win.addEventListener('blur', clear); win.addEventListener('resize', clear);
  win.addEventListener('scroll', clear, { capture: true, passive: true });
  reduce.addEventListener('change', clear); hover.addEventListener('change', clear);
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    intersecting = entries[0]?.isIntersecting ?? true;
    if (!intersecting) clear();
  });
  observer?.observe(viewport);
  const box = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(clear);
  box?.observe(viewport);
  return { clear, dispose() {
    disposed = true; clear(); observer?.disconnect(); box?.disconnect();
    viewport.removeEventListener('pointermove', move);
    for (const name of clearEvents) viewport.removeEventListener(name, clear);
    doc.removeEventListener('visibilitychange', clear);
    win.removeEventListener('blur', clear); win.removeEventListener('resize', clear);
    win.removeEventListener('scroll', clear, true);
    reduce.removeEventListener('change', clear); hover.removeEventListener('change', clear);
  } };
}
