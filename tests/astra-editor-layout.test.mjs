import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import postcss from 'postcss';

const css = postcss.parse(readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'));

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

test('editor chrome and measured stage occupy separate shrinkable grid tracks', () => {
  const app = declarations('.sb-app');
  assert.equal(app.get('display'), 'grid');
  assert.match(app.get('grid-template'), /"toolbar"\s+auto\s+"canvas"\s+minmax\(0, 1fr\)\s+"dock"\s+auto\s+\/\s+minmax\(0, 1fr\)/);
  assert.equal(app.get('block-size'), '100dvh');
  for (const [selector, area] of [['.sb-toolbar-position', 'toolbar'], ['.sb-canvas-viewport', 'canvas'], ['.sb-dock-position', 'dock']]) {
    const rule = declarations(selector);
    assert.equal(rule.get('grid-area'), area);
    assert.notEqual(rule.get('position'), 'fixed');
  }
  const stage = declarations('.sb-canvas-viewport');
  assert.equal(stage.get('position'), 'relative');
  assert.equal(stage.get('min-block-size'), '0');
  assert.equal(stage.get('overflow'), 'hidden');
  for (const prop of ['inset', 'padding-top', 'padding-block-start']) assert.equal(stage.has(prop), false);
});

test('phone controls wrap within the shell and short steady viewports can scroll vertically', () => {
  for (const selector of ['.lg-toolbar.sb-toolbar', '.lg-toolbar.sb-tool-dock']) {
    const rule = declarations(selector, 'max-width: 700px');
    assert.equal(rule.get('flex-wrap'), 'wrap');
    assert.equal(rule.get('max-inline-size'), '100%');
    assert.equal(rule.has('overflow-x'), false);
  }
  const cap = declarations('.sb-toolbar-material.lg-glass', 'max-height: 480px');
  assert.match(cap.get('max-block-size'), /dvh/);
  assert.equal(declarations('.sb-toolbar-material .lg-toolbar', 'max-height: 480px').get('overflow-y'), 'auto');
  assert.equal(declarations('.sb-add-media-button.lg-button', 'max-width: 700px').get('min-block-size'), '44px');
});

test('menus respect both side safe areas and feedback does not consume viewport grid space', () => {
  const popover = declarations('.sb-media-popover');
  assert.equal(popover.get('position'), 'fixed');
  assert.match(popover.get('--sb-popover-gutter'), /safe-area-inset-right/);
  assert.match(popover.get('--sb-popover-start'), /safe-area-inset-left/);
  assert.match(popover.get('inset'), /clamp/);
  for (const selector of ['.sb-feedback-layer', '.sb-conflict-banner']) {
    const overlay = declarations(selector);
    assert.equal(overlay.get('grid-area'), 'canvas');
    assert.equal(overlay.get('position'), 'absolute');
  }
});

test('compact tile HUD cannot overlap or receive input on a selected tile', () => {
  assert.equal(declarations('.sb-tile[data-compact-hud="true"] .sb-tile-hud').get('display'), 'none');
  assert.equal(declarations('.sb-stage-swap-instructions').get('pointer-events'), 'none');
});