import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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
  assert.equal(declarations('.sb-editor-top').get('inset-block-start'), 'var(--sb-command-top)');
  assert.match(declarations('.sb-app').get('--sb-command-top'), /safe-area-inset-top/);
  assert.match(declarations('.sb-editor-bottom').get('inset-block-end'), /safe-area-inset-bottom/);
  assert.equal(declarations('.sb-toolbar-material .lg-toolbar', 'max-height: 480px').get('overflow-y'), 'auto');
  assert.match(declarations('.sb-media-popover').get('--sb-popover-gutter'), /safe-area-inset-right/);
  assert.match(declarations('.sb-media-popover').get('--sb-popover-start'), /safe-area-inset-left/);
});

test('the playback load strip is a bottom-left status, not a modal or a measured percentage', () => {
  const strip = declarations('.sb-autoplay-strip');
  assert.match(strip.get('inset-block-end'), /--sb-frame-bottom-edge/);
  assert.match(strip.get('inset-inline-start'), /--sb-safe-start/);
  assert.equal(strip.get('border-block-start'), '2px solid #c5a65d');
  assert.equal(strip.get('pointer-events'), 'none');
  assert.equal(declarations('.sb-autoplay-link').get('pointer-events'), 'auto');
  assert.doesNotMatch(readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'), /\.sb-autoplay-link:focus-visible/);
  const markup = app.slice(app.indexOf('{showAutoplayNotice &&'), app.indexOf('/* Keep the tablet artboard'));
  assert.match(markup, /role="status"[\s\S]*?<button type="button"/);
  assert.match(markup, /disableAll\(disable\)/);
  assert.match(markup, /Enable Autoplay/);
  assert.doesNotMatch(markup, /<Glass|<CompactButton|Dismiss Autoplay|progressbar/);
  assert.match(app, /showAutoplayNotice = autoplayPolicy\.showNotice && settingsRole !== 'review'/);
  assert.doesNotMatch(app, /sb-autoplay-notice|sb-autoplay-warning/);
  assert.match(readFileSync(new URL('../src/useVisibleTiles.ts', import.meta.url), 'utf8'),
    /useMediaPressure\(.*,\s*sceneKey\)/);
  assert.match(readFileSync(new URL('../src/useMediaPressure.ts', import.meta.url), 'utf8'),
    /watchMediaPressure\(enabled, motionQuery\(\), setBudget\), \[enabled, sceneKey\]/);
});

test('toolbar and dock preserve original controls and order, with keyboard Reset view', () => {
  const toolbar = app.slice(app.indexOf('aria-label="Workspace controls"'), app.indexOf('aria-label="Board tools"'));
  const dock = app.slice(app.indexOf('aria-label="Board tools"'), app.indexOf('ref={containerRef}', app.indexOf('aria-label="Board tools"')));
  for (const [section, labels] of [
    [toolbar, ['aria-label="Boards"', 'aria-label="Canvas width"', 'aria-label="Recalc canvas size"', 'aria-label="Canvas zoom"']],
    [dock, ['Add media', 'Paste link from clipboard', "'Shuffle'", 'Shuffle intensity', 'onClick={exportApprovedDesign}', '>Reset view<', '>Save<']],
  ]) {
    let last = -1;
    for (const label of labels) {
      const match = section.indexOf(label);
      assert.ok(match > last, label + ' present and in original order');
      last = match;
    }
  }
  assert.doesNotMatch(dock, /Fit board|Fit selection|Swap selected|Collect/);
  assert.doesNotMatch(toolbar, /label: 'Board storage'/);
  assert.match(app, /sb-shell-corner-right[\s\S]*?aria-label="Settings"/);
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

test('the closed Board storage rehearsal never paints, but the live Glisse dialog keeps its normal interaction', () => {
  const selector = '.sb-setup-modal.lg-dialog[data-ahead]:not([open])';
  const require = createRequire(import.meta.url);
  const vendor = postcss.parse(readFileSync(require.resolve('glisse/styles.css'), 'utf8'));
  let rehearsal;
  vendor.walkRules(rule => {
    if (rule.selector === ':is(.lg-sheet, .lg-dialog)[data-ahead]:not([open])') rehearsal = rule;
  });
  assert.ok(rehearsal, 'the installed vendor exposes a closed-only rehearsal');
  const vendorDisplay = rehearsal.nodes.find(node => node.prop === 'display')?.value;
  const vendorOpacity = rehearsal.nodes.find(node => node.prop === 'opacity')?.value;
  const guard = declarations(selector);
  assert.equal(vendorDisplay, 'block');
  assert.equal(vendorOpacity, '0.01');
  assert.equal(guard.get('opacity'), '0');
  assert.equal(guard.get('pointer-events'), 'none');
  assert.equal(guard.has('display'), false, 'the hidden rehearsal remains measurable');
  const dialog = readFileSync(new URL('../src/BoardStorageDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /<Modal className="sb-setup-modal" data-glisse-refraction="off" open=\{open\} onOpenChange=/);
  assert.match(app, /setupGuideOpen && cloudPass && <BoardStorageDialog open password=\{cloudPass\}/);
  const vendorJS = readFileSync(new URL(import.meta.resolve('glisse')), 'utf8');
  assert.match(vendorJS, /const REFRACTION = "data-glisse-refraction"/);
  assert.match(vendorJS, /const flat = .*closest.*getAttribute\(REFRACTION\) === "off"/);
  assert.match(vendorJS, /const behind = \(\) => bendsBackdrop && !flat\(element\).*findBackdrop\(element\)/);
  assert.match(dialog, /onClick=\{onClose\}>Back to board/);
  css.walkRules(rule => {
    if (rule.selector?.includes('.sb-setup-modal') && rule.nodes.some(node =>
      node.type === 'decl' && node.prop === 'opacity' && node.value === '0')) {
      assert.equal(rule.selector, selector);
    }
  });
  assert.match(app, /<div className="sb-skeleton absolute inset-0 grid place-items-center" aria-hidden=\{!animate \|\| undefined\}>\s*\{animate && <Spinner size="lg" aria-label="Loading item"/);
  assert.match(app, /!loaded[\s\S]*?<Skeleton animate=\{selected \|\| mediaActive\} \/>/);
  assert.equal(declarations('.sb-skeleton').has('animation'), false);
  assert.equal(declarations('.sb-toolbar-material.lg-glass').get('--lg-blur'), '5px');
});
