import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { placeStyleboardTile, placeTile } from '../src/placement.ts';
import { artboardStartCamera } from '../src/editor-overlays.ts';
import { worldToScreen } from '../src/viewport-engine.ts';
import { createSourceFile, forEachChild, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { runInNewContext } from 'node:vm';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const parsed = createSourceFile('App.tsx', app, ScriptTarget.Latest, true);

test('empty Styleboard seeds the requested media at the left edge, retaining vertical placement', () => {
  for (const [gw, gh] of [[48, 36], [90, 68], [36, 90], [240, 240]]) {
    const center = placeTile([], gw, gh, 240, 240, 1);
    const first = placeStyleboardTile([], gw, gh, 240, 240, 1);
    assert.deepEqual(first, { gx: 0, gy: center.gy });
  }
  assert.equal(placeStyleboardTile([], 241, 1, 240, 240, 1), null);
  const items = Object.freeze([Object.freeze({ gx: 120, gy: 120, gw: 48, gh: 36 })]);
  assert.deepEqual(placeStyleboardTile(items, 48, 36, 240, 240, 1), placeTile(items, 48, 36, 240, 240, 1));
  assert.equal(items[0].gx, 120);
});

test('both Styleboard URL and file/clipboard insert paths use the same seed policy', () => {
  const functions = new Map();
  function visit(n) {
    if (isFunctionDeclaration(n) && n.name) functions.set(n.name.text, n.getText(parsed));
    forEachChild(n, visit);
  }
  visit(parsed);
  assert.match(functions.get('planBoardAdd'), /insertStyleboard\(base, candidate, w, h, GUTTER, drop\)/);
  assert.match(functions.get('planBoardAdd'), /candidate\.board === 'moodboard'[\s\S]*reflowMoodboard\(/);
  assert.match(functions.get('commitBoardAdd'), /planBoardAdd\(base, candidate, drop\)/);
  for (const name of ['addUrl', 'addMediaBlob']) assert.match(functions.get(name), /commitBoardAdd\(lease,/);
  const code = transpileModule(functions.get('resetView') + '\nresetView();',{compilerOptions:{target:ScriptTarget.ES2020}}).outputText;
  const frame = { x: 12, y: 120, width: 1200, height: 600 };
  for (const [board, items, coarse, left, phone] of [
    ['styleboard', [{gx:0,gy:0}], false, true, false], ['styleboard', [], false, true, false], ['styleboard', [{gx:0}], true, true, false],
    ['styleboard', [{gx:95}], false, false, false], ['moodboard', [{gx:0}], true, false, false],
    ['styleboard', [], true, true, true], ['styleboard', [{gx:0}], true, true, true],
    ['styleboard', [{gx:95}], true, false, true], ['moodboard', [{gx:0}], true, false, true],
  ]) {
    let result;
    runInNewContext(code, {
      measureChromeFrame: () => frame, tagsInset:44, items, board, initializedCameraRef:{current:{styleboard:false}},
      initialStyleboardEmptyRef:{current:false}, canvasW:3840, canvasH:3840, artboardStartCamera,
      window: { matchMedia: query => ({ matches: query === '(max-width: 600px)' ? phone : coarse }) }, setCam: next => { result = next; },
    });
    const scale = coarse ? .42 : 1;
    const targetX = left && phone ? 0 : frame.x + (left ? 0 : frame.width/2);
    assert.equal(result.scale, scale);
    assert.equal(worldToScreen({ x:left ? 0 : 1920, y:1920 }, result).x, targetX);
    if (items[0]?.gy === 0) assert.equal(result.ty,frame.y+44);
    else assert.equal(worldToScreen({ x:0, y:1920 }, result).y, frame.y + frame.height/2);
  }
});
