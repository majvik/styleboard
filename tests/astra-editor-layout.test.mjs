import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postcss from 'postcss';
import { frameBetweenChrome, placeCompactTileControls } from '../src/editor-overlays.ts';

const css = postcss.parse(readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'));
const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

function declarations(selector, media) {
  const values = new Map();
  css.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return;
    if (media === undefined ? rule.parent.type !== 'root'
      : rule.parent.type !== 'atrule' || rule.parent.name !== 'media' || !rule.parent.params.includes(media)) return;
    for (const node of rule.nodes) if (node.type === 'decl') values.set(node.prop, node.value);
  });
  return values;
}

test('the measured stage is full-bleed and visible glass overlays are not flow tracks', () => {
  const shell = declarations('.sb-app');
  assert.equal(shell.get('block-size'), '100dvh');
  assert.equal(shell.has('grid-template'), false);
  for (const selector of ['.sb-canvas-viewport', '.sb-editor-chrome', '.sb-artboard-surface']) {
    assert.equal(declarations(selector).get('position'), 'absolute');
    assert.equal(declarations(selector).get('inset'), '0');
  }
  assert.equal(declarations('.sb-artboard-surface').get('contain'), 'paint');
  assert.equal(declarations('.sb-canvas-viewport').has('padding-top'), false);
  assert.equal(declarations('.sb-editor-chrome').get('pointer-events'), 'none');
  assert.equal(declarations('.sb-editor-chrome :is(.sb-toolbar-position, .sb-dock-position)').get('pointer-events'), 'auto');
  assert.doesNotMatch(app, /viewport\.top|pt-\[68px\]|canvasW <= 3840/);
  assert.match(app, /className="sb-canvas-viewport"[^>]+data-glisse-backdrop/);
  assert.doesNotMatch(app, /className="sb-artboard-surface"[^>]+data-glisse-backdrop/);
});

test('responsive overlay panels wrap without horizontal scrolling and preserve safe-area controls', () => {
  for (const selector of ['.lg-toolbar.sb-toolbar', '.lg-toolbar.sb-tool-dock']) {
    assert.equal(declarations(selector, 'max-width: 700px').get('flex-wrap'), 'wrap');
    assert.equal(declarations(selector, 'max-width: 700px').has('overflow-x'), false);
  }
  assert.match(declarations('.sb-editor-top').get('inset-block-start'), /safe-area-inset-top/);
  assert.match(declarations('.sb-editor-bottom').get('inset-block-end'), /safe-area-inset-bottom/);
  assert.equal(declarations('.sb-toolbar-material .lg-toolbar', 'max-height: 480px').get('overflow-y'), 'auto');
  assert.match(declarations('.sb-media-popover').get('--sb-popover-gutter'), /safe-area-inset-right/);
  assert.match(declarations('.sb-media-popover').get('--sb-popover-start'), /safe-area-inset-left/);
});

test('toolbar and dock preserve original controls and order, with keyboard Reset view', () => {
  const toolbar = app.slice(app.indexOf('aria-label="Workspace controls"'), app.indexOf('aria-label="Board tools"'));
  const dock = app.slice(app.indexOf('aria-label="Board tools"'), app.indexOf('ref={containerRef}', app.indexOf('aria-label="Board tools"')));
  for (const [section, labels] of [
    [toolbar, ['aria-label="Boards"', 'aria-label="Canvas width"', 'aria-label="Recalc canvas size"', 'aria-label="Canvas zoom"', "label: 'Board storage'"]],
    [dock, ['Add media', 'Paste link from clipboard', "'Collect'", "'Shuffle'", 'Shuffle intensity', 'Export approved Styleboard references', '>Reset view<', '>Save<']],
  ]) {
    let last = -1;
    for (const label of labels) {
      const match = section.indexOf(label);
      assert.ok(match > last, label + ' present and in original order');
      last = match;
    }
  }
  assert.doesNotMatch(dock, /Fit board|Fit selection|Swap selected/);
  assert.match(app, /e\.key === '0'[\s\S]{0,80}resetView\(\)/);
});

test('original compact tile actions portal in one keyboard-accessible screen overlay', () => {
  assert.match(app, /compactHud[\s\S]+?selected && compactHudAnchor && compactHudHostRef\.current && createPortal/);
  assert.match(app, /event\.key === 'Tab' && !event\.shiftKey/);
  assert.match(app, /event\.key === 'Tab' && event\.shiftKey/);
  for (const label of ['Zoom out media', 'Zoom in media', 'Reset media view', 'Pan media', 'Move tile', 'Copy media or link', 'Delete item']) {
    assert.ok(app.includes('aria-label="' + label + '"'), label);
  }
  assert.equal(declarations('.sb-compact-tile-hud').get('flex-wrap'), 'wrap');
  assert.equal(declarations('.sb-compact-tile-hud .sb-tile-hud').get('position'), 'static');
  assert.equal(declarations('.sb-compact-hud-layer').get('pointer-events'), 'none');
});

test('measured overlay fit never shifts the stage origin; compact controls stay reachable', () => {
  const stage = { left: 30, top: 20, right: 350, bottom: 620 };
  const top = { left: 40, top: 28, right: 340, bottom: 100 };
  const bottom = { left: 45, top: 535, right: 335, bottom: 607 };
  const frame = frameBetweenChrome(stage, top, bottom);
  assert.deepEqual(frame, { x: 12, y: 92, width: 296, height: 411 });
  const tile = { x: 270, y: 480, width: 4, height: 4 };
  const hud = placeCompactTileControls(tile, frame);
  assert.ok(hud.width <= frame.width);
  assert.ok(hud.x >= frame.x && hud.x + hud.width <= frame.x + frame.width);
  assert.ok(hud.y + hud.height <= tile.y, 'dock avoidance chooses above the tile');
  assert.equal(stage.top, 20, 'physical input origin is unchanged');
});

test('only media opacity is suppressed while a current resize draft is active', () => {
  assert.equal(declarations('.sb-canvas-viewport[data-resize-active] .sb-tile-media').get('transition-duration'), '0ms');
  assert.match(app, /data-resize-active=\{resizeDraft\?\.board === board && resizeDraft\.base === items/);
  assert.match(app, /function endStagePointer[\s\S]*?cancelResizeFrame\(edit\);\s*setResizeDraft\(null\)/);
  assert.match(app, /function clearStageGestures[\s\S]*?setResizeDraft\(null\)/);
});
