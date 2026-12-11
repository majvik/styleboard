import test from 'node:test';
import assert from 'node:assert/strict';
import { nearbyDots, PATCH_SIZE, attachReactiveDots } from '../src/reactive-dots.ts';

const standard = { spacing: 16, radius: 1, tx: 0, ty: 0 };
function points(grid, x, y) {
  const values = [];
  nearbyDots(grid, x, y, (...dot) => values.push(dot));
  return values;
}

test('dots use the same camera phase as the CSS grid with bounded outward displacement', () => {
  const p = points({ ...standard, tx: -17, ty: 9 }, 18, 30);
  assert.ok(p.length > 10);
  for (const [ox, oy, dx, dy, energy] of p) {
    assert.equal((ox + 9) % 16 || 0, 0);
    assert.equal((oy - 17) % 16 || 0, 0);
    assert.ok(energy > 0 && energy <= 1);
    assert.ok(Math.hypot(dx - ox, dy - oy) <= 7.000001);
    assert.ok(Math.hypot(dx - 18, dy - 30) >= Math.hypot(ox - 18, oy - 30) - .000001);
  }
  assert.deepEqual(points({ ...standard, spacing: 3.99 }, 8, 8), []);
  assert.ok(points(standard, 8, 8).some(([ox, oy, dx, dy, e]) =>
    ox === 8 && oy === 8 && dx === 8 && dy === 8 && e === 1));
  for (const spacing of [4, 4.5, 6, 8, 12.25, 16, 25.8, 43, 64]) {
    const grid = { spacing, radius: spacing / 16, tx: -.25, ty: -800012.75 };
    for (let k = 0; k < 100; k++) {
      const px = 65536 + k * 3 / 7, py = 36864 - k * 9 / 8;
      const dots = points(grid, px, py);
      assert.ok(dots.length <= 100);
      for (const [,, dx, dy] of dots) assert.ok(Math.abs(dx - px) < PATCH_SIZE / 2 && Math.abs(dy - py) < PATCH_SIZE / 2);
    }
  }
});

class Target {
  handlers = new Map();
  addEventListener(type, cb) { this.handlers.set(type, cb); }
  removeEventListener(type) { this.handlers.delete(type); }
  fire(type, data) { this.handlers.get(type)?.(data); }
}
test('pointer bursts do one bounded draw, stationary/hidden/touch/drag/reduced motion do none', () => {
  const win = new Target(), viewport = new Target(), doc = new Target(), reduce = new Target(), hover = new Target();
  Object.assign(reduce, { matches: false }); Object.assign(hover, { matches: true });
  let frame = null, requests = 0, draws = 0, reads = 0;
  Object.assign(win, { devicePixelRatio: 4, getComputedStyle: () => ({ color: 'white', backgroundColor: '#141416' }),
    matchMedia: q => q.includes('reduce') ? reduce : hover,
    requestAnimationFrame: cb => { ++requests; frame = cb; return requests; },
    cancelAnimationFrame: () => { frame = null; } });
  Object.assign(doc, { defaultView: win, hidden: false });
  const canvas = { width: 1, height: 1, style: {}, ownerDocument: doc, parentElement: { getBoundingClientRect: () => {
    reads++; return { left: 100, top: 200, width: 1200, height: 900 }; } },
    getContext: () => ({ setTransform(){}, clearRect(){ draws++; }, beginPath(){}, arc(){}, fill(){} }) };
  let grid = standard;
  const control = attachReactiveDots(viewport, canvas, () => grid);
  const move = (x, y, extra = {}) => viewport.fire('pointermove', { clientX:x, clientY:y, pointerType:'mouse', buttons:0, ...extra });
  const flush = () => { const f = frame; frame = null; f?.(); };
  for (let i=0; i<2000; i++) move(350+i%300, 451);
  assert.equal(requests, 1); assert.equal(reads, 0);
  flush(); assert.equal(draws, 1); assert.equal(reads, 1); assert.equal(frame, null);
  assert.equal(canvas.width, 2 * PATCH_SIZE); assert.equal(canvas.height, canvas.width);
  move(650, 453); flush(); assert.equal(reads, 1); assert.equal(draws, 2);
  move(651, 454); viewport.fire('pointerleave'); assert.equal(frame, null); assert.equal(canvas.style.visibility, 'hidden');
  for (const opts of [{ pointerType: 'touch' }, { buttons: 1 }]) { move(646, 454, opts); assert.equal(frame, null); }
  reduce.matches = true; reduce.fire('change'); move(644, 454); assert.equal(frame, null);
  reduce.matches = false; doc.hidden = true; doc.fire('visibilitychange'); move(644, 454); assert.equal(frame, null);
  doc.hidden = false; hover.matches = false; hover.fire('change'); move(644, 454); assert.equal(frame, null);
  hover.matches = true; grid = { ...standard, spacing: 3 }; move(644, 454); assert.equal(frame, null);
  grid = standard; move(644, 454); control.dispose(); assert.equal(frame, null);
  assert.equal(viewport.handlers.size + doc.handlers.size + hover.handlers.size + reduce.handlers.size + win.handlers.size, 0);
});
