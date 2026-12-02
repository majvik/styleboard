import test from 'node:test';
import assert from 'node:assert/strict';
import { computeEdgeShift } from '../src/resize.ts';

const tile = (id, gx, gy, gw, gh) => ({ id, gx, gy, gw, gh });
const resize = (items, edge, delta, shared = true) =>
  computeEdgeShift(items, 'a', edge, delta, 20, 20, shared, shared ? 0 : 1);

test('a lone full-board tile resizes from a corner and stops at one cell', () => {
  const start = [tile('a', 0, 0, 20, 20)];
  const x = resize(start, 'left', 6);
  assert.deepEqual(resize(x.next, 'up', 30).next, [tile('a', 6, 19, 14, 1)]);
  assert.deepEqual(resize(x.next, 'left', -60).next, start);
});

test('a moodboard divider moves touching neighbours and leaves disconnected tiles alone', () => {
  const items = [tile('a', 0, 0, 5, 6), tile('b', 5, 0, 4, 3), tile('c', 5, 3, 5, 3), tile('d', 5, 12, 4, 4)];
  assert.deepEqual(resize(items, 'right', 9).next, [
    tile('a', 0, 0, 8, 6), tile('b', 8, 0, 1, 3), tile('c', 8, 3, 2, 3), items[3],
  ]);
});

test('styleboard expansion stops at the gutter before a neighbour', () => {
  const items = [tile('a', 0, 0, 3, 3), tile('b', 10, 0, 3, 3)];
  assert.deepEqual(resize(items, 'right', 20, false).next, [tile('a', 0, 0, 9, 3), items[1]]);
});
