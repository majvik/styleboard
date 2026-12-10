import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTileMediaBudget } from '../src/tile-media.ts';

const viewport = { width: 1000, height: 600, top: 0 };
const camera = { scale: 1, tx: 0, ty: 0 };
const kind = item => item.kind;
const tile = (id, kind, gx, gy, gw, gh) => ({ id, kind, gx, gy, gw, gh });

test('large scene caps images and iframes separately and never preloads passive videos', () => {
  const items = [
    ...Array.from({ length: 300 }, (_, i) => tile('img-' + i, 'image', 20, 20, 40, 40)),
    ...Array.from({ length: 90 }, (_, i) => tile('site-' + i, 'site', 20, 20, 140, 80)),
    ...Array.from({ length: 40 }, (_, i) => tile('vid-' + i, 'video', 20, 20, 200, 200)),
  ];
  const ids = [...collectTileMediaBudget(items, camera, 1, viewport, kind, 'img-299', 'vid-39')];
  assert.equal(ids.filter(id => id.startsWith('img-')).length, 65);
  assert.equal(ids.filter(id => id.startsWith('site-')).length, 4);
  assert.deepEqual(ids.filter(id => id.startsWith('vid-')), ['vid-39']);
  assert.ok(ids.includes('img-299'));
  assert.ok(ids.includes('img-0'));
});

test('same board culls offscreen and tiny passive media yet pins selection and playback', () => {
  const items = [
    tile('visible', 'image', 50, 50, 100, 100),
    tile('offscreen', 'image', 1200, 10, 100, 100),
    tile('sliver', 'image', 999, 300, 100, 100),
    tile('active', 'video', 2000, 10, 100, 100),
    tile('selected', 'site', 2000, 10, 100, 100),
  ];
  assert.deepEqual(
    [...collectTileMediaBudget(items, camera, 1, viewport, kind, 'selected', 'active')].sort(),
    ['active', 'selected', 'visible'],
  );
  assert.equal(collectTileMediaBudget(items, { ...camera, scale: 0.1 }, 1, viewport, kind, null).size, 0);
});

test('site contention favors the more visible preview and respects viewport transform', () => {
  const items = [
    ...Array.from({ length: 4 }, (_, i) => tile('near-' + i, 'site', 20 * i, 20, 96, 64)),
    tile('full', 'site', 200, 200, 300, 180),
    tile('hidden-by-camera', 'site', 200, 610, 300, 180),
  ];
  const ids = collectTileMediaBudget(items, camera, 1, { ...viewport, top: 10 }, kind, null);
  assert.equal(ids.size, 4);
  assert.ok(ids.has('full'));
  assert.ok(!ids.has('hidden-by-camera'));
});

test('an unmeasured viewport still keeps selected and active media and handles invalid scale', () => {
  const items = [
    tile('passive', 'image', 10, 10, 100, 100),
    tile('selected', 'image', 10, 10, 400, 400),
    tile('active', 'video', 10, 10, 400, 400),
  ];
  assert.deepEqual(
    [...collectTileMediaBudget(items, { ...camera, scale: 0 }, 1, { width: 0, height: 0, top: 0 }, kind, 'selected', 'active')],
    ['selected', 'active'],
  );
});
