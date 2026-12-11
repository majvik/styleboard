import test from 'node:test';
import assert from 'node:assert/strict';
import { sameTileGeometry, shuffleMoodboardToFill } from '../src/shuffle.ts';
import { partitionMoodboardShuffleSlots } from '../src/mood-layout.ts';

function fill(tiles, cols, rows, strength) {
  return shuffleMoodboardToFill(tiles, cols, rows, strength, partitionMoodboardShuffleSlots);
}

function assertFilled(result, before, cols, rows) {
  assert.ok(result);
  assert.equal(result.length, before.length);
  const coverage = new Uint8Array(cols * rows);
  for (let i = 0; i < result.length; i++) {
    const { id, gx, gy, gw, gh, media } = result[i];
    assert.equal(id, before[i].id);
    assert.equal(media, before[i].media);
    assert.ok([gx, gy, gw, gh].every(Number.isInteger));
    assert.ok(gx >= 0 && gy >= 0 && gw > 0 && gh > 0 && gx + gw <= cols && gy + gh <= rows);
    for (let y = gy; y < gy + gh; y++) for (let x = gx; x < gx + gw; x++) {
      if (coverage[y * cols + x]++) throw new Error('Shuffle produced overlap at ' + x + ',' + y);
    }
  }
  assert.ok(coverage.every(cell => cell === 1), 'Shuffle left an uncovered cell');
}

test('full integer tiling is exact across thin, square, and irregular boards', () => {
  for (const [width, height, count] of [[1, 25, 9], [25, 1, 12], [3, 5, 9], [16, 9, 17], [43, 29, 71]]) {
    const before = Array.from({ length: count }, (_, i) => Object.freeze({
      id: 'm' + i, gx: i % 2, gy: 2, gw: 1, gh: 1, media: { url: 'fixture:' + i },
    }));
    assert.equal(fill(before, width, height, 0), before);
    for (const strength of [1, 40, 75, 100]) {
      const result = fill(before, width, height, strength);
      assertFilled(result, before, width, height);
      assert.deepEqual(result, fill(before, width, height, strength));
    }
  }
});

test('a saturated grid still fills malformed input, then has no further geometry change available', () => {
  const tiles = Array.from({ length: 60 }, (_, i) => ({ id: 'u' + i, gx: 0, gy: 0, gw: 1, gh: 1 }));
  const result = fill(tiles, 10, 6, 40);
  assertFilled(result, tiles, 10, 6);
  assert.equal(fill(result, 10, 6, 100), result);
  assert.equal(fill(tiles, 9, 6, 100), null);
  assert.equal(fill([tiles[0], tiles[0]], 10, 6, 100), null);
});

test('a mere ID exchange has identical slot geometry and is not the selected Shuffle result', () => {
  const source = [{ id: 'a', gx: 0, gy: 0, gw: 4, gh: 4 }, { id: 'b', gx: 4, gy: 0, gw: 4, gh: 4 }];
  const exchanged = [{ ...source[1], gx: 0 }, { ...source[0], gx: 4 }];
  assert.equal(sameTileGeometry(source, exchanged), true);
  assert.equal(sameTileGeometry(source, fill(source, 8, 4, 40)), false);
});

test('large Shuffle fills every cell and reaches the measured target without dropping items', () => {
  const width = 1024, height = 1152, columns = 64, rows = 72;
  const before = Array.from({ length: columns * rows }, (_, i) => ({
    id: 'm' + i, gx: (i % columns) * 16, gy: Math.floor(i / columns) * 16, gw: 16, gh: 16,
    media: { url: 'fixture:' + i },
  }));
  const after = fill(before, width, height, 40);
  assertFilled(after, before, width, height);
  assert.equal(sameTileGeometry(before, after), false);
  const mean = after.reduce((sum, item, i) => {
    const old = before[i];
    return sum + Math.hypot(item.gx + item.gw / 2 - old.gx - old.gw / 2, item.gy + item.gh / 2 - old.gy - old.gh / 2);
  }, 0) / (before.length * Math.hypot(width, height));
  assert.ok(Math.abs(mean - 0.29) < 0.015, String(mean));
});

test('tiny movable mosaics use one-cell seams only when the preferred floor blocks a reshape', () => {
  for (const [width, height, count] of [[1, 4, 2], [4, 1, 2], [2, 4, 2], [4, 2, 4], [5, 2, 5]]) {
    const before = partitionMoodboardShuffleSlots(width, height, count, { strength: 0, seed: 1234 })
      .map((rect, index) => ({ ...rect, id: 'm' + index }));
    const after = fill(before, width, height, 40);
    assertFilled(after, before, width, height);
    assert.equal(sameTileGeometry(before, after), false);
    assert.equal(fill(before, width, height, 0), before);
  }
});
