import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { computeEdgeShift } from '../src/resize.ts';
import { approvedStyleboardMarkdown } from '../src/design-export.ts';
import { ViewportTileIndex } from '../src/viewport-engine.ts';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('an offscreen approved tile is absent from detail but still exported from the full model', () => {
  const tiles = [
    { id: 'inside', url: 'https://example.test/inside', kind: 'image', gx: 2, gy: 2, gw: 6, gh: 6, approved: true },
    { id: 'outside', url: 'https://example.test/outside', kind: 'image', gx: 90, gy: 90, gw: 8, gh: 8, approved: true },
  ];
  const index = new ViewportTileIndex();
  index.sync(tiles);
  const scene = index.scene({
    camera: { scale: 1, tx: 0, ty: 0 }, viewport: { width: 200, height: 200 }, cell: 16,
  });
  assert.deepEqual(scene.detail.map(tile => tile.id), ['inside']);
  const markdown = approvedStyleboardMarkdown('styleboard', tiles);
  assert.match(markdown, /https:\/\/example\.test\/outside/);
});

test('App wiring keeps manual save and export sourced from canonical items, not the viewport', () => {
  // Static wiring check: the offscreen export behavior above is exercised independently.
  // This deliberately does not call the user's cloud database or pretend to be an E2E Save test.
  assert.match(app, /function exportApprovedDesign\(\)[\s\S]*?approvedStyleboardMarkdown\(board, itemsRef\.current\)/);
  assert.match(app, /async function saveBoardToCloud\(\)[\s\S]*?const sourceSnapshot = itemsRef\.current\.map\(item => \(\{ \.\.\.item \}\)\);[\s\S]*?upgradeIdbUrls\(sourceSnapshot, targetBoard\)[\s\S]*?flushToCloudNow\(targetBoard, upgraded, password\)/);
  assert.doesNotMatch(app, /(?:saveBoard|remoteSave|approvedStyleboardMarkdown)\([^\n]*visibleTiles/);
});

test('legacy positions beyond the local preference receive valid editable bounds or are rejected', () => {
  // Load the actual pure guard from App.tsx without mounting React or the editor.
  const source = app.match(/\nfunction editableResizeBounds\([\s\S]*?\n\}/)?.[0];
  assert.ok(source);
  const ts = transpileModule('const GRID = 16; const CANVAS_LIMITS = { MAX: 20000 };' + source + '\neditableResizeBounds;', {
    compilerOptions: { target: ScriptTarget.ES2020 },
  }).outputText;
  const getBounds = runInNewContext(ts);
  const legacy = [{ id: 'legacy', gx: 249, gy: 2, gw: 5, gh: 8 }];
  const bounds = getBounds(legacy, 240, 240);
  assert.equal(bounds.columns, 254);
  const resized = computeEdgeShift(legacy, 'legacy', 'right', 2, bounds.columns, bounds.rows, false, 1);
  assert.equal(resized.next[0].gw, 5);
  assert.equal(getBounds([{ ...legacy[0], gx: -2 }], 240, 240), null);
  assert.equal(getBounds([{ ...legacy[0], gx: 1300 }], 240, 240), null);
});

test('resize gesture draft is viewport-only and only an uncancelled pointer end can commit it', () => {
  // Static wiring contract; browser gesture tests cover real pointer sequencing separately.
  assert.match(app, /useVisibleTiles\(displayItems,/);
  assert.match(app, /function onStagePointerMove\([\s\S]*?updateResizeDraft\(edit, point\);[\s\S]*?setResizeDraft\(/);
  assert.match(app, /if \(!cancelled && edit\.board === boardRef\.current && itemsRef\.current === edit\.base\) \{[\s\S]*?setItemsUndo\(current => current === edit\.base \? edit\.draft : current\)/);
  assert.match(app, /onPointerCancel=\{event => endStagePointer\(event, true\)\}/);
  assert.match(app, /if \(e\.key === 'Escape'\) \{\n\s*clearStageGestures\(\)/);
});

test('196×82 HUD threshold reserves both groups and hides controls on a 169px selected tile', () => {
  const values = app.match(/const TILE_HUD_INSET = [\s\S]*?const TILE_HUD_GAP = \d+;/)?.[0];
  const functionText = app.match(/\nfunction tileHudFits\([\s\S]*?\n\}/)?.[0];
  assert.ok(values && functionText);
  const ts = transpileModule(values + functionText + '\ntileHudFits;', {
    compilerOptions: { target: ScriptTarget.ES2020 },
  }).outputText;
  const fits = runInNewContext(ts);
  assert.equal(fits(169, 169, 0), false);
  assert.equal(fits(195, 164, 0), false);
  assert.equal(fits(196, 81, 0), false);
  assert.equal(fits(196, 82, 0), true);
  assert.equal(fits(196, 82, 1), false);
  assert.equal(fits(198, 84, 1), true);
  assert.match(app, /\{!compactHud && !swapPicking && \(selected \|\| hovered\) && <>/);
  assert.match(app, /moveMode = !compactHud && !swapPicking/);
  assert.match(app, /selected && canResize && !swapPicking && !moveMode && !panMode/);
});

test('compact swap has a dock action and uses indexed stage target selection independently of HUD', () => {
  assert.match(app, /onClick=\{toggleCompactSwap\} aria-pressed=\{!!compactSwapId\}/);
  assert.match(app, /if \(compactSwapId\) completeCompactSwap\(targetId\)/);
  assert.match(app, /function completeCompactSwap\([\s\S]*?swapTiles\(sourceId, targetId\)/);
  assert.match(app, /kind: pan \? 'pan' : 'inspect'/);
  assert.match(app, /onKeyDownCapture=\{event => \{[\s\S]*?completeCompactSwap\(id\)/);
  assert.match(app, /function clearStageGestures\([\s\S]*?setCompactSwapId\(null\)/);
});
