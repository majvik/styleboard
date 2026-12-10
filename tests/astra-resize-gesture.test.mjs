import test from 'node:test';
import assert from 'node:assert/strict';
import { computeEdgeShift, computeResizeDraft } from '../src/resize.ts';

const tile = (id, gx, gy, gw, gh) => Object.freeze({ id, gx, gy, gw, gh });
const connected = Object.freeze([
  tile('A', 0, 0, 4, 4),
  tile('B', 4, 0, 4, 2),
  tile('C', 4, 2, 4, 2),
  tile('D', 0, 4, 4, 4),
  tile('E', 4, 4, 4, 4),
]);
const frame = (dx, dy) => computeResizeDraft(connected, 'A', 'right', 'down', dx, dy, 8, 8, true, 0);
const shift = (items, edge, delta) => computeEdgeShift(items, 'A', edge, delta, 8, 8, true, 0).next;

function assertGeometry(tiles, W, H, gap = 0) {
  tiles.forEach((a, i) => {
    assert.ok([a.gx, a.gy, a.gw, a.gh].every(Number.isInteger));
    assert.ok(a.gx >= 0 && a.gy >= 0 && a.gw >= 1 && a.gh >= 1 && a.gx + a.gw <= W && a.gy + a.gh <= H);
    for (const b of tiles.slice(i + 1)) {
      assert.ok(a.gx + a.gw + gap <= b.gx || b.gx + b.gw + gap <= a.gx ||
        a.gy + a.gh + gap <= b.gy || b.gy + b.gh + gap <= a.gy, a.id + '/' + b.id);
    }
  });
}

test('returning a connected corner to origin restores every T-junction tile', () => {
  const away = frame(2, 1);
  assert.equal(away.appliedX, 2);
  assert.equal(away.appliedY, 1);
  assert.notDeepEqual(away.next, connected);
  assertGeometry(away.next, 8, 8);
  const oldIncrementalReturn = shift(shift(away.next, 'right', -2), 'down', -1);
  assert.deepEqual(oldIncrementalReturn[0], connected[0]);
  assert.notDeepEqual(oldIncrementalReturn, connected);
  assert.equal(oldIncrementalReturn[2].gh, 3);
  assert.equal(oldIncrementalReturn[4].gy, 5);
  assert.equal(frame(0, 0).next, connected);
});

test('absolute previews are deterministic and independent of intermediate or repeated frames', () => {
  const expected = frame(2, 1);
  frame(-3, 3);
  frame(1, 0);
  frame(2, 1);
  frame(-1, -3);
  frame(0, 0);
  const actual = frame(2, 1);
  assert.deepEqual(actual, expected);
  assert.deepEqual(actual.next, shift(shift(connected, 'right', 2), 'down', 1));
  assert.deepEqual(connected.map(({gx, gy, gw, gh}) => [gx, gy, gw, gh]), [
    [0, 0, 4, 4], [4, 0, 4, 2], [4, 2, 4, 2], [0, 4, 4, 4], [4, 4, 4, 4],
  ]);
});

test('absolute requests clamp to legal bounds and tile sizes on both axes', () => {
  for (const dx of [-999, 999]) for (const dy of [-999, 999]) {
    const { next, appliedX, appliedY } = frame(dx, dy);
    assert.ok(Math.abs(appliedX) < 8 && Math.abs(appliedY) < 8);
    assertGeometry(next, 8, 8);
  }
  assert.equal(frame(NaN, Infinity).next, connected);
});

test('styleboard gutter, denied moves and omitted axes retain legacy limits', () => {
  const style = [
    tile('A', 2, 1, 3, 2),
    tile('B', 6, 1, 2, 2),
  ];
  const denied = computeResizeDraft(style, 'A', 'right', null, 2, 99, 10, 8, false, 1);
  assert.equal(denied.next, style);
  assert.equal(denied.appliedX, 0);
  assert.equal(denied.appliedY, 0);
  const moved = computeResizeDraft(style, 'A', null, 'down', 99, 2, 10, 8, false, 1);
  assert.equal(moved.appliedX, 0);
  assert.equal(moved.appliedY, 2);
  assertGeometry(moved.next, 10, 8, 1);
  assert.equal(moved.next[1], style[1]);
  assert.equal(computeResizeDraft(style, 'missing', 'right', 'down', 4, 4, 10, 8, false, 1).next, style);
});
