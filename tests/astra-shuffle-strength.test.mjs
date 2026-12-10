import test from 'node:test';
import assert from 'node:assert/strict';
import { sameTileGeometry, shuffleTilesByStrength } from '../src/shuffle.ts';

const rectangles = tiles => tiles.map(({ gx, gy, gw, gh }) => [gx, gy, gw, gh].join(',')).sort();

function grid(columns, rows, gw, gh) {
  return Array.from({ length: columns * rows }, (_, i) => Object.freeze({
    id: 'm' + i, gx: (i % columns) * gw, gy: Math.floor(i / columns) * gh, gw, gh,
    url: 'https://example.test/' + i, crop: { zoom: 2, x: -0.5, y: 1 }, approved: i % 2 === 0,
  }));
}

function coverage(tiles, width, height) {
  const cells = new Uint8Array(width * height);
  for (const { gx, gy, gw, gh } of tiles) {
    assert.ok([gx, gy, gw, gh].every(Number.isInteger));
    assert.ok(gx >= 0 && gy >= 0 && gw >= 1 && gh >= 1 && gx + gw <= width && gy + gh <= height);
    for (let y = gy; y < gy + gh; y++) {
      for (let x = gx; x < gx + gw; x++) {
        const cell = y * width + x;
        if (cells[cell]) throw new Error('Overlapping slot at ' + x + ',' + y);
        cells[cell] = 1;
      }
    }
  }
  return cells;
}

function measure(before, after) {
  assert.equal(after.length, before.length);
  let resized = 0, dimensionDelta = 0, relocated = 0;
  after.forEach((tile, i) => {
    const from = before[i];
    assert.equal(tile.id, from.id);
    assert.equal(tile.url, from.url);
    assert.equal(tile.crop, from.crop);
    assert.equal(tile.approved, from.approved);
    const delta = Math.abs(tile.gw - from.gw) + Math.abs(tile.gh - from.gh);
    if (delta) resized++;
    if (tile.gx !== from.gx || tile.gy !== from.gy) relocated++;
    dimensionDelta += delta;
  });
  return { resized, dimensionDelta, relocated };
}

for (const [columns, rows, gw, gh] of [[6, 3, 18, 12], [32, 24, 8, 10], [64, 64, 4, 4]]) {
  test('strength changes more slot geometry on ' + columns * rows + ' covered cards', () => {
    const source = grid(columns, rows, gw, gh), width = columns * gw, height = rows * gh;
    const occupied = coverage(source, width, height);
    for (const seed of [1, 0x811c9dc5]) {
      assert.equal(shuffleTilesByStrength(source, width, height, 0, seed), source);
      let previous = { resized: 0, dimensionDelta: 0 };
      for (const strength of [10, 40, 100]) {
        const output = shuffleTilesByStrength(source, width, height, strength, seed);
        assert.ok(output);
        const metrics = measure(source, output);
        assert.ok(metrics.resized > previous.resized);
        assert.ok(metrics.dimensionDelta > previous.dimensionDelta);
        assert.ok(metrics.relocated > 0);
        // This would fail if only IDs or media were exchanged in existing slots.
        assert.notDeepEqual(rectangles(output), rectangles(source));
        assert.deepEqual(coverage(output, width, height), occupied);
        assert.deepEqual(output, shuffleTilesByStrength(source, width, height, strength, seed));
        assert.ok(output.every(tile => tile.gw >= 2 && tile.gh >= 2));
        previous = metrics;
      }
    }
  });
}

test('repeated positive Shuffle keeps changing a movable fixture, including width and height independently', () => {
  for (const [cols, rows, dimension] of [[2, 1, 'gw'], [1, 2, 'gh']]) {
    const source = grid(cols, rows, 18, 18);
    const width = cols * 18, height = rows * 18;
    const first = shuffleTilesByStrength(source, width, height, 40);
    const second = shuffleTilesByStrength(first, width, height, 40);
    assert.notDeepEqual(rectangles(first), rectangles(source));
    assert.notDeepEqual(rectangles(second), rectangles(first));
    assert.ok(first.some((tile, i) => tile[dimension] !== source[i][dimension]));
    assert.ok(second.some((tile, i) => tile[dimension] !== first[i][dimension]));
    // Equal adjacent tiles get both a size change and an exchange of order.
    assert.ok(first[0].gx > first[1].gx || first[0].gy > first[1].gy);
  }
});

test('saturated unit-cell boards remain the same object; malformed or overlapping inputs fail safely', () => {
  const source = grid(64, 64, 1, 1);
  assert.equal(shuffleTilesByStrength(source, 64, 64, 100), source);
  assert.equal(shuffleTilesByStrength(source, 63, 64, 100), null);
  const two = grid(2, 1, 4, 4);
  const overlap = [two[0], { ...two[1], gx: 2 }];
  assert.equal(shuffleTilesByStrength(overlap, 8, 4, 100), null);
  assert.equal(shuffleTilesByStrength(overlap, 8, 4, 0), overlap);
  const swapped = [
    { ...two[1], gx: two[0].gx }, { ...two[0], gx: two[1].gx },
  ];
  assert.equal(sameTileGeometry(two, swapped), true);
  assert.equal(sameTileGeometry(two, shuffleTilesByStrength(two, 8, 4, 40)), false);
});
