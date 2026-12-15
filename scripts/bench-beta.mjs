import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { ViewportTileIndex } from '../src/viewport-engine.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';

// Synthetic scene only. Keep timings for comparisons; don't compare host CPUs in CI.
const count = 100;
const cell = 16;
const viewport = { width: 1440, height: 900, top: 0 };
const contentBounds = { x: 0, y: 0, width: 65_536, height: 65_536 };
const items = Array.from({ length: count }, (_, n) => ({
  id: 'beta-' + n, kind: n % 15 === 0 ? 'site' : n % 11 === 0 ? 'video' : 'image',
  gx: (n % 10) * 400, gy: Math.floor(n / 10) * 400, gw: 335, gh: 340,
  approved: n % 3 === 0, url: 'https://media.example.test/beta/' + n,
}));
const index = new ViewportTileIndex();
assert.equal(index.sync(items, cell), count);
const samples = [];
for (let frame = 0; frame < 210; frame++) {
  const camera = { scale: frame % 2 ? .00925 : .046, tx: 94 + Math.sin(frame / 10) * 45, ty: 15 + Math.cos(frame / 11) * 14 };
  const time = performance.now();
  const scene = index.scene({ camera, cell, viewport, contentBounds, showApproval: true });
  const loaded = collectTileMediaBudget(scene.detail, camera, cell, viewport, item => item.kind, null);
  if (frame >= 30) samples.push(performance.now() - time);
  assert.ok(scene.detail.length + scene.overview.length <= count);
  assert.ok(loaded.size <= 70);
  assert.ok(scene.detail.filter(item => item.kind === 'video' && loaded.has(item.id)).length <= 2);
}
samples.sort((a, b) => a - b);
console.log(JSON.stringify({
  fixture: 'synthetic max-size board', items: count, viewport: '1440x900',
  snapshotBytes: Buffer.byteLength(JSON.stringify(items)),
  samples: samples.length, cpuSceneAndMediaP95Ms: Number(samples[Math.floor(samples.length * .95)].toFixed(3)),
  excludes: 'React/rasterization/network/native clipboard and ZIP download',
}));
