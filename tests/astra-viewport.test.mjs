import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DETAIL_TILE_LIMIT, OVERVIEW_RECT_LIMIT, ViewportTileIndex,
  fitWorldRect, mayReuseViewportSnapshot, screenToWorld, worldToScreen, zoomAtScreenPoint,
} from '../src/viewport-engine.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';

const tile = (id, gx, gy, gw = 4, gh = 4) => ({ id, gx, gy, gw, gh, url: 'https://example.test/a.jpg' });
const camera = { scale: 1, tx: 0, ty: 0 };
const normal = (extra = {}) => ({ camera, cell: 10, viewport: { width: 100, height: 100 }, ...extra });

test('camera round trips, zoom preserves the world anchor, and fit uses viewport-local CSS pixels', () => {
  const cam = { scale: .0625, tx: -1234, ty: 678 };
  const screen = { x: 87, y: 233 };
  const world = screenToWorld(screen, cam);
  assert.deepEqual(worldToScreen(world, cam), screen);
  const next = zoomAtScreenPoint(cam, screen, 2.5);
  assert.deepEqual(worldToScreen(world, next), screen);
  const fit = fitWorldRect({ x: -300, y: 50, width: 1000, height: 500 }, { width: 520, height: 300 }, 10);
  assert.equal(fit.scale, .5);
  assert.deepEqual(worldToScreen({ x: -300, y: 50 }, fit), { x: 10, y: 25 });
  assert.deepEqual(zoomAtScreenPoint(cam, screen, 0), cam);
});

test('viewport and artboard clipping exclude offscreen, pinned and edge-only media; picking is half-open', () => {
  const index = new ViewportTileIndex();
  index.sync([
    tile('visible', 2, 2), tile('touch-left', -4, 2), tile('touch-right', 10, 2),
    tile('offscreen-active', 20, 2), tile('offscreen-selected', 0, 20),
    tile('clipped-by-board', 6, 2), tile('touch-bottom', 2, 10),
  ]);
  const options = normal({
    contentBounds: { x: 0, y: 0, width: 60, height: 100 },
    selectedId: 'offscreen-selected', activeMediaId: 'offscreen-active',
  });
  const scene = index.scene(options);
  assert.deepEqual(scene.detail.map(item => item.id), ['visible']);
  assert.deepEqual(scene.overview, []);
  assert.equal(index.pick({ x: 59.9, y: 50 }, options)?.id, 'visible');
  assert.equal(index.pick({ x: 60, y: 50 }, options), undefined);
  const budget = collectTileMediaBudget(scene.detail, camera, 10, { ...options.viewport, top: 0 },
    () => 'image', options.selectedId, options.activeMediaId);
  assert.deepEqual([...budget], ['visible']);
  assert.deepEqual(index.scene(normal({ viewport: { width: 0, height: 100 } })), { detail: [], overview: [] });
});

test('scene budgets DOM and canvas primitives on a 50,000-item huge overview', () => {
  const index = new ViewportTileIndex();
  const items = Array.from({ length: 50_000 }, (_, i) =>
    tile(String(i), (i % 250) * 400, Math.floor(i / 250) * 400, 180, 180));
  index.sync(items);
  const options = normal({
    viewport: { width: 1000, height: 800 }, cell: 1,
    camera: { scale: .01, tx: 0, ty: 0 }, selectedId: '0',
  });
  const small = index.scene(options);
  assert.deepEqual(small.detail.map(item => item.id), ['0']);
  assert.ok(small.overview.length > 100 && small.overview.length <= OVERVIEW_RECT_LIMIT);
  assert.ok(small.overview.every(r => r.x >= 0 && r.y >= 0 && r.x + r.width <= 1000.00001
    && r.y + r.height <= 800.00001));
  assert.equal(index.pick({ x: 997, y: 797 }, options)?.id, '49999');
  const crowded = index.scene({ ...options, camera: { scale: .08, tx: 0, ty: 0 } });
  assert.equal(crowded.detail.length, DETAIL_TILE_LIMIT);
  assert.equal(crowded.detail[0].id, '0', 'visible selection wins while retaining stacking order');
  assert.ok(crowded.overview.length > 0 && crowded.overview.length <= OVERVIEW_RECT_LIMIT);
});

test('geometry changes update only affected entries; metadata updates do not touch the spatial index', () => {
  const index = new ViewportTileIndex();
  const behind = tile('behind', 2, 2);
  const above = tile('above', 2, 2);
  assert.equal(index.sync([behind, above]), 2);
  const pointer = { x: 21, y: 21 };
  assert.equal(index.pick(pointer, normal()).id, 'above');
  const changedText = { ...behind, url: 'https://example.test/b.jpg' };
  assert.equal(index.sync([above, changedText]), 0);
  assert.equal(index.pick(pointer, normal()), changedText);
  assert.equal(index.sync([above, { ...changedText, gx: 30 }]), 2);
  assert.equal(index.pick(pointer, normal()).id, 'above');
  assert.equal(index.sync([{ ...changedText, gx: 30 }]), 1);
  assert.equal(index.pick(pointer, normal()), undefined);
});

test('detail threshold hysteresis avoids tiny-card flicker without retaining offscreen media', () => {
  const index = new ViewportTileIndex();
  index.sync([tile('small', 0, 0, 1, 1)]);
  const options = normal({ camera: { ...camera, scale: .7 } });
  assert.equal(index.scene(options).detail.length, 0);
  assert.equal(index.scene({ ...options, previousDetailIds: new Set(['small']) }).detail.length, 1);
  assert.equal(index.scene({ ...options, previousDetailIds: new Set(['small']),
    camera: { ...camera, scale: .7, tx: -7 },
  }).detail.length, 0);
});

test('fit retains usable content on landscape or keyboard-shortened viewports', () => {
  const rect = { x: 0, y: 0, width: 500, height: 200 };
  const fit = fitWorldRect(rect, { width: 200, height: 40 }, 32);
  assert.equal(fit.scale, .1);
  assert.deepEqual(worldToScreen({ x: 250, y: 100 }, fit), { x: 100, y: 20 });
});

test('same-frame model edits can reuse a matching snapshot, never a new board, camera, or clip', () => {
  const scene = normal({ sceneKey: 'styleboard', contentBounds: { x: 0, y: 0, width: 100, height: 100 } });
  assert.equal(mayReuseViewportSnapshot(scene, { ...scene, selectedId: 'new' }), true);
  assert.equal(mayReuseViewportSnapshot(scene, { ...scene, sceneKey: 'moodboard' }), false);
  assert.equal(mayReuseViewportSnapshot(scene, { ...scene, camera: { ...scene.camera, tx: -10 } }), false);
  assert.equal(mayReuseViewportSnapshot(scene, { ...scene, viewport: { ...scene.viewport, height: 90 } }), false);
  assert.equal(mayReuseViewportSnapshot(scene, { ...scene,
    contentBounds: { ...scene.contentBounds, width: 80 },
  }), false);
});