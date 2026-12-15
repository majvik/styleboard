import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createSourceFile, forEachChild, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { containingCanvas, validCanvasSize } from '../src/editor-artboard.ts';
import { idleImagePreviewCost, makeLocalMediaPreviewPool } from '../src/local-media-preview.ts';
import { partitionMoodboardShuffleSlots } from '../src/mood-layout.ts';
import { placeTile } from '../src/placement.ts';
import { shuffleMoodboardToFill } from '../src/shuffle.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';
import { ViewportTileIndex } from '../src/viewport-engine.ts';

// This exercises the actual layout editor entry functions in one JS realm;
// a cross-VM call for every tiny placeTile step distorts profiles of Collect.
const input = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const parsed = createSourceFile('App.tsx', input, ScriptTarget.Latest, true);
const names = new Set(['collectStyleboard', 'collectCompute', 'growTileEdge',
  'getBBoxTight', 'repackLikeAuto', 'shuffleMoodboard']);
const definitions = [];
function visit(node) {
  if (isFunctionDeclaration(node) && names.has(node.name?.text)) definitions.push(node.getText(parsed));
  forEachChild(node, visit);
}
visit(parsed);
assert.equal(definitions.length, names.size);
const js = transpileModule(definitions.join('\n'), {compilerOptions: {target: ScriptTarget.ES2020}}).outputText;
const bindings = { GRID: 16, GUTTER: 1, containingCanvas, validCanvasSize, placeTile,
  partitionMoodboardShuffleSlots, shuffleMoodboardToFill };
const {collectStyleboard, shuffleMoodboard} = new Function(
  ...Object.keys(bindings), js + '\nreturn {collectStyleboard, shuffleMoodboard};',
)(...Object.values(bindings));

const scenes = Array.from({length: 5}, (_, board) => {
  let seed = 1337 + board * 35;
  const rand = n => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) % n;
  return Array.from({length: 100}, (_, i) => ({
    id: 'bench-' + i, gx: 50 + i % 10 * 390, gy: 45 + Math.floor(i / 10) * 390,
    gw: 30 + rand(144), gh: 28 + rand(142),
    kind: i % 9 === 0 ? 'video' : i % 7 === 0 ? 'site' : 'image', approved: i % 3 === 0,
    natW: 4000, natH: 3000, mediaView: {zoom: 115, x: 4, y: -3},
    url: (i % 4 === 0 ? 'idb://' : 'https://assets.example.test/') + 'media-' + i,
  }));
});
function summary(times) {
  times.sort((a, b) => a - b);
  return { n: times.length, p50Ms: +times[Math.floor(times.length * .5)].toFixed(3),
    p95Ms: +times[Math.floor(times.length * .95)].toFixed(3) };
}
function measure(run, check) {
  const times = [];
  for (let j = 0; j < 80; j++) {
    const items = scenes[j % scenes.length];
    const start = performance.now();
    const output = run(items, j);
    if (j >= 25) times.push(performance.now() - start);
    assert.equal(output.length, items.length);
    assert.ok(output.every((item, i) => item.id === items[i].id && item.approved === items[i].approved
      && item.mediaView === items[i].mediaView && item.url === items[i].url));
    check?.(output);
  }
  return summary(times);
}
const collect = measure(items => collectStyleboard(items, {w: 65_536, h: 65_536}));
const shuffle = measure((items, i) => shuffleMoodboard(items, {w: 65_536, h: 36_864}, [10, 40, 70, 100][i % 4]),
  output => assert.equal(output.reduce((sum, tile) => sum + tile.gw * tile.gh, 0), 4096 * 2304));
const index = new ViewportTileIndex();
index.sync(scenes[0], 16);
const cameras = [];
for (const viewport of [{width: 390, height: 844, top: 0}, {width: 1024, height: 768, top: 0}, {width: 1440, height: 900, top: 0}]) {
  const times = [];
  let peakDetail = 0, peakEligible = 0, entries = 0, previousDetailIds = new Set(), previousMedia = new Set();
  for (let frame = 0; frame < 350; frame++) {
    const scale = [.008, .016, .05, .09, .2, 1.85][frame % 6];
    const camera = {scale, tx: -(11_000 + Math.sin(frame / 9) * 8500) * scale, ty: -(10_400 + Math.sin(frame / 11) * 7800) * scale};
    const start = performance.now();
    const {detail} = index.scene({camera, cell: 16, viewport, contentBounds: {x: 0, y: 0, width: 65_536, height: 65_536},
      selectedId: 'bench-47', previousDetailIds, showApproval: true});
    const ids = collectTileMediaBudget(detail, camera, 16, viewport, item => item.kind, 'bench-47');
    if (frame >= 50) times.push(performance.now() - start);
    peakDetail = Math.max(peakDetail, detail.length); peakEligible = Math.max(peakEligible, ids.size);
    entries += Array.from(ids).filter(id => !previousMedia.has(id)).length;
    assert.ok(detail.filter(item => item.kind === 'video' && ids.has(item.id)).length <= 2);
    previousDetailIds = new Set(detail.map(x => x.id));
    previousMedia = ids;
  }
  cameras.push({viewport: viewport.width + 'x' + viewport.height, ...summary(times), peakDetail, peakEligible, entries});
}

// A→B→A panning updates. Counts real queue requests and fresh URL allocations,
// not RAM/disk/network bytes or browser decoder calls.
let reads = 0, urls = 0, released = 0;
const blob = new Blob([new Uint8Array(32_768)], {type: 'image/png'});
const pool = makeLocalMediaPreviewPool(async () => { reads++; return blob; }, {
  createObjectURL() { return 'blob:synthetic-' + ++urls; },
  revokeObjectURL() { released++; },
});
const cost = idleImagePreviewCost('image', 960, 640);
for (let frame = 0; frame < 20; frame++) {
  const leases = Array.from({length: 6}, (_, i) => pool.retain(String(i + frame % 2 * 6), cost));
  assert.ok((await Promise.all(leases.map(lease => lease.source))).every(Boolean));
  leases.forEach(lease => lease.release());
}
pool.clear();
assert.equal(reads, 12);
assert.equal(urls, released);
console.log(JSON.stringify({node: process.version, platform: process.platform + '/' + process.arch, sceneCount: 5,
  cardCount: 100, collect, shuffle, cameras, previewRevisit: {priorOneReadPerMount: 120, reads, urls, released},
  excludes: 'React, DOM, paint, device input, IndexedDB latency, native image decode, network; not browser FPS',
}, null, 2));
