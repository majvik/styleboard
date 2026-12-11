import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  nearbyDots, PATCH_SIZE, DOT_SPACING, DOT_RADIUS, dotGridBackground, screenDotGrid, attachReactiveDots,
} from '../src/reactive-dots.ts';
import { worldToScreen } from '../src/viewport-engine.ts';

function points(grid, x, y) {
  const values = [];
  nearbyDots(grid, x, y, (...dot) => values.push(dot));
  return values;
}
function assertOnCssGrid(grid, x, y) {
  const { backgroundPosition, backgroundSize } = dotGridBackground(grid);
  const [offsetX, offsetY] = backgroundPosition.split(' ').map(Number.parseFloat);
  const [width, height] = backgroundSize.split(' ').map(Number.parseFloat);
  // Independent reconstruction: a CSS tiled radial-gradient starts at
  // background-position and centers each dot in its integer-size image.
  assert.equal((x - offsetX - width / 2) % width || 0, 0);
  assert.equal((y - offsetY - height / 2) % height || 0, 0);
}

test('around fractional pans the CSS repeat and deformed dots use the exact same fixed-pixel lattice', () => {
  for (const [tx, ty] of [[0, 0], [1.4, 8.6], [-.6, -800012.75], [-17, 9], [1e7, -1e7], [NaN, Infinity]]) {
    const grid = screenDotGrid(tx, ty);
    assert.ok(grid.offsetX >= 0 && grid.offsetX < DOT_SPACING);
    assert.ok(grid.offsetY >= 0 && grid.offsetY < DOT_SPACING);
    const css = dotGridBackground(grid);
    assert.equal(css.backgroundSize, '16px 16px');
    assert.match(css.backgroundImage, /at center.* 1px, transparent 1px/);
    const p = points(grid, 65536.33, 36864.66);
    assert.ok(p.length > 10 && p.length <= 100);
    for (const [ox, oy, dx, dy, energy] of p) {
      assertOnCssGrid(grid, ox, oy);
      assert.ok(energy > 0 && energy <= 1);
      assert.ok(Math.hypot(dx - ox, dy - oy) <= 7.000001);
      assert.ok(Math.hypot(dx - 65536.33, dy - 36864.66) >= Math.hypot(ox - 65536.33, oy - 36864.66) - .000001);
      assert.ok(Math.abs(dx - 65536.33) < PATCH_SIZE / 2 && Math.abs(dy - 36864.66) < PATCH_SIZE / 2);
    }
  }
  assert.deepEqual(screenDotGrid(-16.6, 33.6), screenDotGrid(-.6, 1.6));
});

test('the existing artboard clip shows fewer equal-size dots zoomed out and more zoomed in', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /className="sb-artboard-surface" style=\{\{ clipPath: artboardClip \}\}>\s*<ReactiveDots viewportRef=\{containerRef\} tx=\{tx\} ty=\{ty\} \/>/);
  const src = readFileSync(new URL('../src/ReactiveDots.tsx', import.meta.url), 'utf8');
  assert.match(src, /sb-canvas-window.*style=\{dotGridBackground\(\{ offsetX, offsetY \}\)\}/);
  assert.match(src, /useSyncExternalStore\(subscribeCompactEditor, compactEditorMatches,/);
  assert.match(src, /if \(compact \|\| !stage \|\| !canvas\) return/);
  assert.match(src, /\{!compact && <canvas/);
  const rect = { width: 328, height: 224 };
  const zooms = [.12, .48, 1, 1.37, 2.25, 8];
  const visible = zooms.map(scale => {
    const camera = { scale, tx: 13.42, ty: -5.7 };
    const grid = screenDotGrid(camera.tx, camera.ty);
    const origin = worldToScreen({ x: 0, y: 0 }, camera);
    const end = worldToScreen({ x: rect.width, y: rect.height }, camera);
    const css = dotGridBackground(grid);
    const [phaseX,phaseY] = css.backgroundPosition.split(' ').map(Number.parseFloat).map(x => x + DOT_SPACING / 2);
    const count = (start, end, phase) => Math.max(0,
      Math.ceil((end - phase) / DOT_SPACING) - Math.ceil((start - phase) / DOT_SPACING));
    return count(Math.max(origin.x, 0), Math.min(end.x, 860), phaseX) *
           count(Math.max(origin.y, 0), Math.min(end.y, 640), phaseY);
  });
  assert.equal(DOT_RADIUS, 1);
  assert.ok(visible[0] > 0);
  assert.ok(visible.every((count, i) => i === 0 || count > visible[i-1]), visible.join(','));
});

class Target {
  handlers = new Map();
  addEventListener(type, cb) { this.handlers.set(type, cb); }
  removeEventListener(type) { this.handlers.delete(type); }
  fire(type, data) { this.handlers.get(type)?.(data); }
}
function harness(dpr = 1, { motionReduced = false, canHover = true } = {}) {
  const win = new Target(), viewport = new Target(), doc = new Target(), reduce = new Target(), hover = new Target();
  Object.assign(reduce, { matches: motionReduced }); Object.assign(hover, { matches: canHover });
  let frame = null, requests = 0, draws = 0, reads = 0, offset = { left: 100.25, top: 200.5 }, arcs = [], ratio;
  Object.assign(win, { devicePixelRatio: dpr, getComputedStyle: () => ({ color: 'white', backgroundColor: '#141416' }),
    matchMedia: q => q.includes('reduce') ? reduce : hover,
    requestAnimationFrame: cb => { ++requests; frame = cb; return requests; },
    cancelAnimationFrame: () => { frame = null; } });
  Object.assign(doc, { defaultView: win, hidden: false });
  const canvas = { width: 1, height: 1, style: {}, ownerDocument: doc, parentElement: { getBoundingClientRect: () => {
    reads++; return { ...offset, width: 1200, height: 900 }; } },
    getContext: () => ({ setTransform(a){ ratio = a; }, clearRect(){ draws++; arcs = []; }, beginPath(){},
      arc(x,y,r){ arcs.push([x,y,r]); }, fill(){} }) };
  let grid = screenDotGrid(0, 0);
  const control = attachReactiveDots(viewport, canvas, () => grid);
  return { win, viewport, doc, reduce, hover, canvas, control,
    get frame(){ return frame; }, get requests(){ return requests; }, get draws(){ return draws; }, get reads(){ return reads; },
    get arcs(){return arcs;}, get ratio(){return ratio;},
    move(x, y, extra = {}) { viewport.fire('pointermove', { clientX:x, clientY:y, pointerType:'mouse', buttons:0, ...extra }); },
    flush(){ const f = frame; frame = null; f?.(); },
    pan(x, y){ grid = screenDotGrid(x, y); control.refresh(); return grid; },
    resize(next){ offset = next; win.fire('resize'); }
  };
}

test('an active patch follows camera commits, including trackpad zoom and fractional Retina after resize', () => {
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    const h = harness(dpr);
    h.move(336.77, 478.34); h.flush();
    const transform = h.canvas.style.transform;
    for (const [tx,ty] of [[-12.516, 65.331], [-934.6, -350.109], [100.288, 200.6]]) {
      h.viewport.fire('wheel');
      const grid = h.pan(tx,ty);
      assert.equal(h.frame, null);
      assert.equal(h.canvas.style.visibility, 'visible');
      assert.equal(h.canvas.style.transform, transform);
      const [left,top] = transform.match(/-?\d+(?=px)/g).map(Number);
      assert.ok(h.arcs.length >= 50, h.arcs.length);
      for (let i=0; i<h.arcs.length; i+=2) {
        const [maskX, maskY, maskRadius] = h.arcs[i];
        assertOnCssGrid(grid, left + maskX, top + maskY);
        assert.equal(maskRadius, 1.8);
        assert.ok(h.arcs[i+1][2] > 1 && h.arcs[i+1][2] <= 1.35);
      }
    }
    assert.equal(h.draws, 4);
    assert.equal(h.reads, 1);
    assert.equal(h.canvas.width, Math.round(PATCH_SIZE * Math.min(dpr, 2)));
    assert.equal(h.ratio, h.canvas.width / PATCH_SIZE);
    h.resize({ left: 121.15, top: 207.77 });
    h.flush();
    assert.equal(h.reads, 2);
    assert.notEqual(h.canvas.style.transform, transform);
    assert.equal(h.canvas.style.visibility, 'visible');
    h.control.dispose();
  }
});

test('pointer bursts do one bounded draw, stationary/hidden/touch/drag/reduced motion do none', () => {
  const h = harness(4);
  for (let i=0; i<2000; i++) h.move(350+i%300, 451);
  assert.equal(h.requests, 1); assert.equal(h.reads, 0);
  h.flush(); assert.equal(h.draws, 1); assert.equal(h.reads, 1); assert.equal(h.frame, null);
  assert.equal(h.canvas.width, 2 * PATCH_SIZE); assert.equal(h.canvas.height, h.canvas.width);
  h.move(650, 453); h.flush(); assert.equal(h.reads, 1); assert.equal(h.draws, 2);
  h.move(650, 453); assert.equal(h.frame, null);
  h.move(651, 454); h.viewport.fire('pointerleave'); assert.equal(h.frame, null); assert.equal(h.canvas.style.visibility, 'hidden');
  for (const opts of [{ pointerType: 'touch' }, { buttons: 1 }]) { h.move(646, 454, opts); assert.equal(h.frame, null); }
  h.reduce.matches = true; h.reduce.fire('change'); h.move(644, 454); assert.equal(h.frame, null);
  h.reduce.matches = false; h.reduce.fire('change'); h.doc.hidden = true; h.doc.fire('visibilitychange'); h.move(644, 454); assert.equal(h.frame, null);
  h.doc.hidden = false; h.hover.matches = false; h.hover.fire('change'); h.move(644, 454); assert.equal(h.frame, null);
  h.hover.matches = true; h.hover.fire('change'); h.move(644, 454); h.control.dispose(); assert.equal(h.frame, null);
  assert.equal([h.viewport, h.doc, h.hover, h.reduce, h.win].reduce((n,t) => n+t.handlers.size, 0), 0);
});

test('inactive motion policy installs no pointer, scroll or visibility handlers and can resume', () => {
  for (const preferences of [{ motionReduced: true }, { canHover: false }]) {
    const h = harness(2, preferences);
    assert.equal(h.viewport.handlers.size + h.win.handlers.size + h.doc.handlers.size, 0);
    for (let i=0; i<100; i++) { h.move(650+i, 453); h.pan(i, 20); }
    assert.equal(h.requests + h.draws + h.reads, 0);
    h.reduce.matches = false; h.hover.matches = true;
    h.hover.fire('change');
    h.move(650, 453); h.flush();
    assert.equal(h.draws, 1);
    h.reduce.matches = true;
    h.reduce.fire('change');
    assert.equal(h.viewport.handlers.size + h.win.handlers.size + h.doc.handlers.size, 0);
    assert.equal(h.canvas.style.visibility, 'hidden');
    h.control.dispose();
  }
});
