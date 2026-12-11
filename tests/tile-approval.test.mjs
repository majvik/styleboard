import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ViewportTileIndex, OVERVIEW_RECT_LIMIT } from '../src/viewport-engine.ts';

const boardView = { camera: { scale: .5, tx: -.5, ty: 0 }, cell: 1, viewport: { width: 100, height: 100 } };
const tile = (id, gx, gy, approved) => ({ id, gx, gy, gw: 2, gh: 2, approved });

test('an approved overview tile carries its true projected perimeter without changing the model', () => {
  const i = new ViewportTileIndex();
  const approved = Object.freeze(tile('approved', 0, 0, true));
  i.sync([approved, tile('not-approved', 4, 0, false)]);
  const { detail, overview } = i.scene({ ...boardView, showApproval: true });
  assert.equal(detail.length, 0);
  assert.deepEqual(overview.find(rect => rect.approval)?.approval, { x: -.5, y: 0, width: 1, height: 1 });
  assert.equal(overview.filter(rect => rect.approval).length, 1);
  assert.ok(i.scene(boardView).overview.every(rect => !rect.approval));
  assert.equal(i.pick({ x: .25, y: .5 }, boardView), approved);
});

test('a dense overview keeps its bounded bucket plan and marks only the approved tile position', () => {
  const i = new ViewportTileIndex();
  const cards = Array.from({ length: OVERVIEW_RECT_LIMIT + 10 }, (_, n) =>
    tile(String(n), (n % 90) * 2 + 1, Math.floor(n / 90) * 2, n === 15));
  i.sync(cards);
  const { overview } = i.scene({ ...boardView, showApproval: true });
  assert.ok(overview.length <= OVERVIEW_RECT_LIMIT);
  assert.deepEqual(overview.filter(rect => rect.approval).map(rect => rect.approval), [{ x: 15.5, y: .5 }]);
});

test('the green perimeter is distinct from selection and swap feedback, and is not an input target', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(css, /\.sb-tile\[data-approved="true"\]::before\s*\{[^}]*inset: 0;[^}]*border:[^;]+--sb-approved-color[^;]+;[^}]*pointer-events: none;/s);
  for (const selector of ['[data-selected="true"]::after', '[data-swap-target]::after']) {
    const index = css.indexOf(selector);
    assert.ok(index >= 0);
    assert.match(css.slice(index, css.indexOf('}', index)), /inset: var\(--sb-approval-width, 0px\)/);
  }
  assert.match(app, /data-approved=\{(?:isMoodboard && )?item\.approved \? "true" : undefined\}/);
  assert.match(app, /aria-pressed=\{item\.approved\}[^\n]*onClick=\{\(\) => onApprove\(item\.id\)\}/);
});

test('Styleboard and Moodboard use the same approval styling, not an extra outline or a corner badge', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /data-approved=\{item\.approved \? "true" : undefined\}/);
  assert.match(app, /useVisibleTiles\(displayItems,[^)]*displayEdge, true\)/);
  assert.doesNotMatch(app, /ring-emerald-500|>APPROVED</);
  assert.match(app, /disabled=\{item\.approved\} aria-label="Delete item"/);
  assert.match(app, /label: 'Export approved Styleboard references'/);
});
