import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extendedTileWorldRect, mayReuseViewportSnapshot, resolveArtboardDisplayEdge,
  tileForDisplayMedia, ViewportTileIndex,
} from '../src/viewport-engine.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';

const cell = 16;
const mood = { gridWidth: 120, gridHeight: 67, pixelWidth: 1920, pixelHeight: 1080 };
const twoAxes = { gridWidth: 121, gridHeight: 67, pixelWidth: 1950, pixelHeight: 1080 };
const tile = (id, gx, gy, gw = 1, gh = 1) =>
  Object.freeze({ id, gx, gy, gw, gh, url: 'https://example.test/tile.jpg' });
const bounds = edge => ({ x: 0, y: 0, width: edge.pixelWidth, height: edge.pixelHeight });

test('1920×1080 edge projects the last row by exactly 8px without changing canonical geometry', () => {
  const corner = tile('corner', 119, 66);
  const old = JSON.stringify(corner);
  const edge = resolveArtboardDisplayEdge([corner], cell, mood);
  assert.deepEqual(edge, mood);
  assert.deepEqual(extendedTileWorldRect(corner, cell, edge), { x: 1904, y: 1056, width: 16, height: 24 });
  assert.equal(tileForDisplayMedia(corner, cell, edge).gh, 1.5);
  const index = new ViewportTileIndex();
  index.sync([corner], cell, edge);
  const options = { cell, camera: { scale: 1, tx: -1904, ty: -1073 },
    viewport: { width: 20, height: 8 }, contentBounds: bounds(mood) };
  assert.deepEqual(index.scene(options), {
    detail: [], overview: [{ x: 0, y: 0, width: 16, height: 7 }],
  });
  assert.equal(index.pick({ x: 15.9, y: 6.9 }, options), corner);
  assert.equal(index.pick({ x: 16, y: 0 }, options), undefined);
  assert.equal(index.pick({ x: 0, y: 7 }, options), undefined);
  assert.equal(JSON.stringify(corner), old);
});

test('fringe-only corner is visible and pickable on both axes at zoom, with projected preview bounds', () => {
  const corner = tile('corner', 120, 66);
  const edge = resolveArtboardDisplayEdge([corner], cell, twoAxes);
  const index = new ViewportTileIndex();
  index.sync([corner], cell, edge);
  const options = { cell, camera: { scale: 3, tx: -3 * 1937, ty: -3 * 1073 },
    viewport: { width: 42, height: 24 }, contentBounds: bounds(twoAxes) };
  assert.deepEqual(extendedTileWorldRect(corner, cell, edge), { x: 1920, y: 1056, width: 30, height: 24 });
  const scene = index.scene(options);
  assert.equal(scene.detail[0], corner);
  assert.equal(index.pick({ x: 38.9, y: 20.9 }, options), corner);
  assert.equal(index.pick({ x: 39, y: 1 }, options), undefined);
  assert.equal(index.pick({ x: 1, y: 21 }, options), undefined);
  const budget = collectTileMediaBudget(scene.detail.map(item => tileForDisplayMedia(item, cell, edge)),
    options.camera, cell, { ...options.viewport, top: 0 }, () => 'image', null);
  const logical = collectTileMediaBudget(scene.detail, options.camera, cell, { ...options.viewport, top: 0 },
    () => 'image', null);
  assert.deepEqual([...budget], ['corner']);
  assert.deepEqual([...logical], []);
  assert.equal(corner.gw, 1);
  assert.equal(corner.gh, 1);
});

test('aligned or unsafe legacy canvases keep logical bounds and removing opt-in invalidates index and snapshot', () => {
  const bottom = tile('bottom', 0, 66, 120);
  const aligned = { ...mood, gridHeight: 68, pixelHeight: 1088 };
  assert.equal(resolveArtboardDisplayEdge([bottom], cell, aligned), undefined);
  assert.equal(resolveArtboardDisplayEdge([bottom, tile('legacy', 0, 67)], cell, mood), undefined);
  assert.equal(resolveArtboardDisplayEdge([bottom], cell, { ...mood, pixelHeight: 1088 }), undefined);
  assert.equal(resolveArtboardDisplayEdge([tile('fractional', 0, 66, 10, .5)], cell, mood), undefined);
  const noEdge = { cell, camera: { scale: 1, tx: 0, ty: -1073 },
    viewport: { width: 40, height: 8 }, contentBounds: bounds(mood), sceneKey: 'moodboard' };
  const enabled = { ...noEdge, displayEdgeKey: 'mood-fringe' };
  assert.equal(mayReuseViewportSnapshot(enabled, noEdge), false);
  assert.equal(mayReuseViewportSnapshot(enabled, { ...enabled, sceneKey: 'styleboard' }), false);
  const index = new ViewportTileIndex();
  const edge = resolveArtboardDisplayEdge([bottom], cell, mood);
  index.sync([bottom], cell, edge);
  assert.equal(index.pick({ x: 4, y: 3 }, enabled), bottom);
  index.sync([bottom]);
  assert.equal(index.pick({ x: 4, y: 3 }, noEdge), undefined);
  assert.deepEqual(index.scene(noEdge), { detail: [], overview: [] });
});
