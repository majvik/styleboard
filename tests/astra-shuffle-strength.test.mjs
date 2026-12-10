import test from 'node:test';
import assert from 'node:assert/strict';
import { shuffleTilesByStrength } from '../src/shuffle.ts';

const rectangles = tiles => tiles.map(({ gx, gy, gw, gh }) => [gx, gy, gw, gh].join(',')).sort();

function fixture(columns, rows) {
  return Array.from({ length: columns * rows }, (_, i) => ({
    id: 'm' + i,
    gx: (i % columns) * 5,
    gy: Math.floor(i / columns) * 4,
    gw: 2 + i % 4,
    gh: 1 + i % 4,
    media: { reference: 'mock-' + i },
  }));
}

function measure(before, after) {
  let count = 0, distance = 0, max = 0;
  after.forEach((tile, i) => {
    const from = before[i];
    assert.equal(tile.id, from.id);
    assert.equal(tile.media, from.media);
    const d = Math.abs(tile.gx + tile.gw / 2 - from.gx - from.gw / 2)
      + Math.abs(tile.gy + tile.gh / 2 - from.gy - from.gh / 2);
    if (d > 0) count++;
    max = Math.max(max, d);
    distance += d;
  });
  return { count, distance, max };
}

for (const [columns, rows] of [[6, 3], [32, 24]]) {
  test('strength moves more tiles and travels farther on ' + columns * rows + ' mixed slots', () => {
    const source = fixture(columns, rows), width = columns * 5, height = rows * 4;
    for (const seed of [1, 34738, 0x811c9dc5]) {
      const expectedSlots = rectangles(source);
      let previous = { count: -1, distance: -1, max: -1 };
      for (const strength of [0, 20, 50, 80, 100]) {
        const output = shuffleTilesByStrength(source, width, height, strength, seed);
        assert.ok(output);
        assert.deepEqual(output, shuffleTilesByStrength(source, width, height, strength, seed));
        assert.deepEqual(rectangles(output), expectedSlots);
        if (!strength) assert.equal(output, source);
        const metrics = measure(source, output);
        assert.ok(metrics.count > previous.count, JSON.stringify({ strength, metrics, previous }));
        assert.ok(metrics.distance > previous.distance, JSON.stringify({ strength, metrics, previous }));
        assert.ok(metrics.max >= previous.max, JSON.stringify({ strength, metrics, previous }));
        previous = metrics;
      }
    }
  });
}

test('preserves a tightly tiled integer board and refuses bad geometry rather than repacking it', () => {
  const tiles = [
    { id: 'a', gx: 0, gy: 0, gw: 3, gh: 2 },
    { id: 'b', gx: 3, gy: 0, gw: 1, gh: 1 },
    { id: 'c', gx: 3, gy: 1, gw: 1, gh: 1 },
  ];
  const all = shuffleTilesByStrength(tiles, 4, 2, 100);
  assert.ok(all);
  assert.deepEqual(rectangles(all), rectangles(tiles));
  assert.equal(measure(tiles, all).count, 3);
  assert.equal(measure(tiles, shuffleTilesByStrength(tiles, 4, 2, 30)).count, 2);
  assert.notDeepEqual(shuffleTilesByStrength(all, 4, 2, 100), tiles);
  const overlap = [tiles[0], { ...tiles[1], gx: 2 }, tiles[2]];
  assert.equal(shuffleTilesByStrength(overlap, 4, 2, 100), null);
  assert.equal(shuffleTilesByStrength(tiles, 3, 2, 100), null);
  assert.equal(shuffleTilesByStrength(tiles, 4, 2, 0), tiles);
  const single = tiles.slice(0, 1);
  assert.equal(shuffleTilesByStrength(single, 4, 2, 100), single);
});

test('every positive slider step is cumulative on a dense 4,096-slot board', () => {
  const source = Array.from({ length: 4096 }, (_, i) => ({
    id: 'd' + i, gx: i % 64, gy: Math.floor(i / 64), gw: 1, gh: 1,
  }));
  let before = { count: 0, distance: 0 };
  const expectedSlots = rectangles(source);
  for (let strength = 10; strength <= 100; strength += 10) {
    const out = shuffleTilesByStrength(source, 64, 64, strength);
    assert.ok(out);
    assert.deepEqual(rectangles(out), expectedSlots);
    const stats = measure(source, out);
    assert.ok(stats.count > before.count);
    assert.ok(stats.distance >= before.distance);
    before = stats;
  }
  assert.equal(before.count, source.length);
});
