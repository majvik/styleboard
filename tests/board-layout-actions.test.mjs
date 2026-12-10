import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createSourceFile, forEachChild, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { CANVAS_RATIO, MAX_ARTBOARD_SIDE, containingCanvas, proportionalSize, validCanvasSize } from '../src/editor-artboard.ts';
import { layoutLargeMoodboard, reseedDenseMoodboard } from '../src/mood-layout.ts';
import { placeTile } from '../src/placement.ts';
import { hasTileGaps, sameTileGeometry, shuffleTilesByStrength } from '../src/shuffle.ts';

const source = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const parsed = createSourceFile('App.tsx', source, ScriptTarget.Latest, true);
const names = new Set([
  'readShuffleIntensity', 'shuffleMoodboard', 'shuffleFill', 'collectStyleboard', 'collectCompute', 'collectFill',
  'getBBoxTight', 'growTileEdge', 'repackLikeAuto', 'runHeavy',
]);
const definitions = [];
function visit(node) {
  if (isFunctionDeclaration(node) && names.has(node.name?.text)) definitions.push(node.getText(parsed));
  forEachChild(node, visit);
}
visit(parsed);
assert.equal(definitions.length, names.size);
const exported = Array.from(names).join(',');
const js = transpileModule(definitions.join('\n') + '\n({' + exported + '});', {
  compilerOptions: { target: ScriptTarget.ES2020 },
}).outputText;

function load(state = {}) {
  return runInNewContext(js, {
    GRID: 16, GUTTER: 1, CANVAS_RATIO, MAX_ARTBOARD_SIDE, containingCanvas, proportionalSize,
    validCanvasSize, layoutLargeMoodboard, reseedDenseMoodboard, placeTile, hasTileGaps, sameTileGeometry, shuffleTilesByStrength, getAspect: tile => tile.natR ?? 4 / 3,
    ...state,
  });
}

const mood = Object.freeze({ w: 3840, h: 2160 });
const style = Object.freeze({ w: 3840, h: 3840 });
const largeStyle = Object.freeze({ w: MAX_ARTBOARD_SIDE, h: MAX_ARTBOARD_SIDE });
function tile(id, gx, gy, gw = 12, gh = 12) {
  return Object.freeze({ id, gx, gy, gw, gh, url: 'https://example.test/' + id,
    approved: true, natR: 1, mediaView: { zoom: 2, x: 0, y: 1 } });
}
const slots = items => Array.from(items, ({ gx, gy, gw, gh }) => [gx, gy, gw, gh].join(',')).sort();
function assertSafe(before, after, cols, rows, gap = 0) {
  assert.ok(after);
  assert.equal(after.length, before.length);
  for (let i = 0; i < after.length; i++) {
    const { gx, gy, gw, gh, ...fields } = after[i];
    const { gx: x, gy: y, gw: w, gh: h, ...expected } = before[i];
    assert.deepEqual({ ...fields }, { ...expected });
    assert.ok([gx, gy, gw, gh].every(Number.isInteger));
    assert.ok(gx >= 0 && gy >= 0 && gw > 0 && gh > 0 && gx + gw <= cols && gy + gh <= rows);
    for (const other of after.slice(i + 1)) assert.ok(
      gx + gw + gap <= other.gx || other.gx + other.gw + gap <= gx
        || gy + gh + gap <= other.gy || other.gy + other.gh + gap <= gy);
  }
}

test('actual Shuffle action uses default 40 and a typed zero is a true no-op', () => {
  const tiles = Array.from({ length: 10 }, (_, i) => tile(String(i), i * 4, 0, 4, 4));
  let output, queued = 0, transactions = 0;
  const state = {
    moodShuffleIntensity: 40, intensityDraft: null,
    canvasByBoardRef: { current: { moodboard: mood } },
    runHeavy: (label, job) => { assert.equal(label, 'shuffle'); queued++; job(); },
    setItemsUndo: update => { transactions++; output = update(tiles); }, showToast() {},
  };
  // Only inject the scheduler here; the action and geometry are App's real functions.
  const call = (action, state) => {
    const src = js.replace('async function runHeavy(', 'async function sharedRunHeavy(');
    return runInNewContext(src, {
      GRID: 16, CANVAS_RATIO, MAX_ARTBOARD_SIDE, proportionalSize, validCanvasSize, shuffleTilesByStrength,
      layoutLargeMoodboard, reseedDenseMoodboard, hasTileGaps, sameTileGeometry, getAspect: tile => tile.natR, ...state,
    })[action]();
  };
  call('shuffleFill', state);
  assert.equal(queued, 1);
  assert.notDeepEqual(slots(output), slots(tiles));
  assert.ok(output.some((item, index) => item.gw !== tiles[index].gw || item.gh !== tiles[index].gh));
  call('shuffleFill', { ...state, intensityDraft: '0' });
  assert.equal(queued, 1);
  assert.equal(transactions, 1);
  assert.match(source, /disabled: heavyBusy \|\| heavyCooldown, onSelect: shuffleFill/);
});

test('Shuffle reshapes legacy nonoverlapping slots near their positions outside the local preference', () => {
  const before = [tile('a', 210, 0), tile('b', 229, 0), tile('legacy', 249, 0)];
  assert.equal(shuffleTilesByStrength(before, 240, 135, 40), null);
  const { shuffleMoodboard } = load();
  const after = shuffleMoodboard(before, mood, 40);
  assertSafe(before, after, 261, 135);
  assert.notDeepEqual(slots(after), slots(before));
  assert.ok(after.every(item => item.gx >= 208 && item.gy >= 0 && item.gy + item.gh <= 14));
  assert.ok(after.some(item => item.gx + item.gw > 240));
  assert.equal(mood.w, 3840);
});

test('explicit positive Shuffle safely repairs overlap, negative or fractional legacy geometry', () => {
  const before = [
    tile('a', -2, 0), tile('b', 2, 1), tile('c', 34.5, 0),
    tile('d', 43, 40), tile('e', 60, 55), tile('f', 65, 75),
  ];
  const { shuffleMoodboard } = load();
  assert.equal(shuffleMoodboard(before, mood, 0), before);
  const low = shuffleMoodboard(before, mood, 20), high = shuffleMoodboard(before, mood, 100);
  assertSafe(before, low, 240, 135);
  assertSafe(before, high, 240, 135);
  assert.notDeepEqual(slots(low), slots(high));
  assert.notDeepEqual(Array.from(low, item => item.gx + ',' + item.gy), Array.from(high, item => item.gx + ',' + item.gy));
  assert.deepEqual(Array.from(low), Array.from(shuffleMoodboard(before, mood, 20)));
  assert.equal(shuffleMoodboard([before[0], tile('far', 4096, 0)], mood, 40), null);
  assert.equal(shuffleMoodboard([before[0], before[0]], mood, 40), null);
});


test('65k Moodboard reshapes a sparse near-origin pinwheel without moving its cluster', () => {
  const size = Object.freeze({ w: 65536, h: 36864 });
  const a = 100, b = 105, unit = 8;
  const from = [
    [0, 0, 2, 1], [2, 0, 1, 2], [1, 2, 2, 1], [0, 1, 1, 2], [1, 1, 1, 1],
  ].map(([x, y, w, h], i) => tile(String(i), a + x * unit, b + y * unit, w * unit, h * unit));
  assert.equal(shuffleTilesByStrength(from, 4096, 2304, 40), from);
  const { shuffleMoodboard } = load();
  const first = shuffleMoodboard(from, size, 40);
  assertSafe(from, first, a + 3 * unit, b + 3 * unit);
  assert.ok(first.every(item => item.gx >= a && item.gy >= b));
  assert.equal(first.reduce((sum, item) => sum + item.gw * item.gh, 0), 9 * unit * unit);
  assert.notDeepEqual(slots(first), slots(from));
  assert.ok(first.some((item, index) => item.gw !== from[index].gw || item.gh !== from[index].gh));
  const second = shuffleMoodboard(first, size, 40);
  assert.notDeepEqual(slots(second), slots(first));
  assert.equal(size.w, 65536);
});

test('the actual Moodboard action scales geometry strength above the 128-card threshold', () => {
  const before = Array.from({ length: 17 * 9 }, (_, i) =>
    tile(String(i), 80 + (i % 17) * 8, 70 + Math.floor(i / 17) * 6, 8, 6));
  const { shuffleMoodboard } = load();
  const low = shuffleMoodboard(before, mood, 10), high = shuffleMoodboard(before, mood, 100);
  const delta = after => after.reduce((sum, item, i) => sum + Math.abs(item.gw - before[i].gw)
    + Math.abs(item.gh - before[i].gh), 0);
  assertSafe(before, high, 216, 124);
  assert.ok(high.every(item => item.gx >= 80 && item.gy >= 70));
  assert.notDeepEqual(slots(low), slots(before));
  assert.notDeepEqual(slots(high), slots(low));
  assert.ok(delta(high) > delta(low) && delta(low) > 0);
});

test('only a packed board with no neighboring room is a saturated no-op', () => {
  const small = { w: 1792, h: 1008 };
  const make = (width, height) => Array.from({ length: width * height }, (_, i) =>
    tile(String(i), i % width, Math.floor(i / width), 1, 1));
  const { shuffleMoodboard } = load();
  const full = make(112, 63);
  assert.equal(shuffleMoodboard(full, small, 100), full);
  const compact = make(3, 2);
  const moved = shuffleMoodboard(compact, small, 100);
  assertSafe(compact, moved, 4, 3);
  assert.notDeepEqual(slots(moved), slots(compact));
  assert.ok(moved.some(item => item.gw > 1 || item.gh > 1));
});

test('dense Shuffle progresses toward historical broad movement without distorting large cards', () => {
  // Seeded local measurements of main@66a10deb at strength 100:
  // 8 cards: median travel 0.305 (0.207–0.439), 24: 0.349 (0.292–0.390),
  // 128: 0.361 (0.348–0.362), with a much more even large-board area fallback.
  const { shuffleMoodboard } = load();
  const diag = Math.hypot(240, 135);
  for (const [cols, rows] of [[4, 2], [6, 4], [16, 8]]) {
    const before = Array.from({ length: cols * rows }, (_, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      const left = Math.floor(col * 240 / cols), top = Math.floor(row * 135 / rows);
      return { ...tile('m' + i, left, top, Math.floor((col + 1) * 240 / cols) - left,
        Math.floor((row + 1) * 135 / rows) - top), natR: [0.58, 0.78, 1, 1.25, 1.5, 1.75][i % 6] };
    });
    const length = before.length;
    const footprint = new Set(slots(before));
    let previous = 0;
    for (const power of [10, 40, 70, 100]) {
      const after = shuffleMoodboard(before, mood, power);
      assertSafe(before, after, 240, 135);
      assert.equal(after.reduce((sum, item) => sum + item.gw * item.gh, 0), 240 * 135);
      assert.notDeepEqual(slots(after), slots(before));
      const travel = after.reduce((sum, tile, i) => {
        const old = before[i];
        return sum + Math.hypot(tile.gx + tile.gw / 2 - old.gx - old.gw / 2, tile.gy + tile.gh / 2 - old.gy - old.gh / 2);
      }, 0) / (diag * length);
      assert.ok(travel > previous, JSON.stringify({ length, power, travel, previous }));
      previous = travel;
      if (power !== 100) continue;
      assert.ok(travel >= 0.28 && travel <= 0.44, JSON.stringify({ length, travel }));
      assert.ok(slots(after).filter(box => !footprint.has(box)).length >= length * 0.85);
      const meanAreaDelta = after.reduce((sum, tile, i) =>
        sum + Math.abs(Math.log(tile.gw * tile.gh / (before[i].gw * before[i].gh))), 0) / length;
      assert.ok(length < 96 ? meanAreaDelta > 0.22 && meanAreaDelta < 1.08 : meanAreaDelta < 0.32,
        JSON.stringify({ length, meanAreaDelta }));
    }
  }
});

test('high Shuffle in a gapped group also reshapes unpaired cards while preserving the long divide', () => {
  const size = { w: 65536, h: 36864 };
  const before = [
    tile('left', 28, 12, 8, 8), tile('right', 36, 12, 8, 8),
    ...Array.from({ length: 10 }, (_, i) => tile('isolated' + i, 1000 + i * 18, 30, 8, 8)),
  ];
  const { shuffleMoodboard } = load();
  const low = shuffleMoodboard(before, size, 40), high = shuffleMoodboard(before, size, 100);
  assertSafe(before, high, 1180, 50);
  const resized = result => result.filter((item, index) => item.gw !== before[index].gw || item.gh !== before[index].gh).length;
  assert.ok(resized(high) > resized(low));
  assert.ok(resized(high) >= 10);
  assert.ok(high.slice(0, 2).every(item => item.gx + item.gw <= 44));
  assert.ok(high.slice(2).every(item => item.gx >= 997 && item.gw <= 11 && item.gh <= 11));
});

test('Shuffle changes sizes locally without filling a 1,000-cell intentional gap', () => {
  const size = { w: 65536, h: 36864 };
  const before = [tile('near', 0, 100, 2, 2), tile('far', 1000, 100, 2, 2)];
  const { shuffleMoodboard } = load();
  const low = shuffleMoodboard(before, size, 10), high = shuffleMoodboard(before, size, 100);
  const delta = after => after.reduce((sum, item, i) => sum + Math.abs(item.gw - before[i].gw)
    + Math.abs(item.gh - before[i].gh), 0);
  assertSafe(before, low, 1003, 104);
  assertSafe(before, high, 1003, 104);
  assert.ok(high[0].gx < 3 && high[1].gx >= 999);
  assert.ok(high.every(item => item.gw <= 3 && item.gh <= 3));
  assert.notDeepEqual(slots(low), slots(before));
  assert.notDeepEqual(slots(high), slots(low));
  assert.equal(delta(low), 1);
  assert.equal(delta(high), 2);
});

test('Collect keeps a near-origin cluster on a 65,536 px board and is idempotent on this cluster', () => {
  const before = [tile('a', 100, 100), tile('b', 126, 115)];
  const { collectStyleboard } = load();
  const after = collectStyleboard(before, largeStyle);
  assertSafe(before, after, 4096, 4096, 1);
  assert.equal(after[0].gx, before[0].gx);
  assert.equal(after[0].gy, before[0].gy);
  assert.ok(after[1].gx < 145 && after[1].gy < 135);
  assert.notEqual(after, before);
  assert.equal(collectStyleboard(after, largeStyle), after);
});

test('Collect retries from the cluster when a centered first tile splits all available space', () => {
  const before = [tile('wide', 0, 0, 180, 240), tile('tall', 190, 0, 50, 240)];
  const { collectStyleboard, repackLikeAuto } = load();
  assert.equal(repackLikeAuto(before, 240, 240), null);
  const after = collectStyleboard(before, style);
  assertSafe(before, after, 240, 240, 1);
  assert.equal(after[0].gx, 0);
  assert.equal(after[1].gx, 181);
});

test('Collect accepts supported legacy dimensions, or keeps the exact snapshot and reports failure', () => {
  const legacy = [tile('big', 0, 0, 260, 12), tile('b', 270, 37, 6, 12)];
  const { collectStyleboard } = load();
  const after = collectStyleboard(legacy, style);
  assertSafe(legacy, after, 276, 276, 1);
  assert.notEqual(after, legacy);
  const single = legacy.slice(0, 1);
  assert.equal(collectStyleboard(single, style), single);
  const crowded = [tile('a', 0, 0, 120, 240), tile('b', 120, 0, 120, 240)];
  assert.equal(collectStyleboard(crowded, style), null);
  let current = crowded, feedback;
  load({
    canvasByBoardRef: { current: { styleboard: style } },
    setItemsUndo: update => { current = update(current); },
    showToast: (message, kind) => { feedback = [message, kind]; },
  }).collectFill();
  assert.equal(current, crowded);
  assert.match(feedback[0], /previous layout was kept/);
  assert.equal(feedback[1], 'err');
});

function scheduler(selected, requestAnimationFrame = () => { throw new Error('frame unavailable'); }) {
  const timers = new Map(), errors = [];
  let id = 0, busy = false, cooldown = false;
  const boardRef = { current: selected }, boardSelectionEpochRef = { current: 0 };
  const heavyPendingRef = { current: false };
  const window = {
    requestAnimationFrame,
    setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const { runHeavy } = load({
    boardRef, boardSelectionEpochRef, heavyPendingRef, window,
    setHeavyBusy: state => { busy = state; }, setHeavyAction() {},
    setHeavyCooldown: state => { cooldown = state; },
    showToast: (_, kind) => errors.push(kind), console: { error() {} },
  });
  const flush = duration => {
    for (const [handle, timer] of timers) if (timer.delay === duration) { timers.delete(handle); timer.callback(); }
  };
  return { runHeavy, window, boardRef, boardSelectionEpochRef, heavyPendingRef, errors, flush,
    status: () => [busy, cooldown] };
}

test('both layout actions recover from a failed animation callback and deduplicate pending work', async () => {
  for (const [board, action] of [['styleboard', 'collect'], ['moodboard', 'shuffle']]) {
    const h = scheduler(board);
    let count = 0;
    const job = () => { count++; };
    const pending = h.runHeavy(action, job);
    await h.runHeavy(action, job);
    assert.deepEqual(h.status(), [true, false]);
    h.flush(50);
    await pending;
    assert.equal(count, 1);
    assert.deepEqual(h.status(), [false, true]);
    h.flush(500);
    assert.deepEqual(h.status(), [false, false]);
  }
});

test('stale layout is cancelled even after switching away and back; a timer failure does not lock both tools', async () => {
  const h = scheduler('moodboard');
  let executions = 0;
  const pending = h.runHeavy('shuffle', () => { executions++; });
  h.boardRef.current = 'styleboard';
  h.boardSelectionEpochRef.current++;
  h.boardRef.current = 'moodboard';
  h.boardSelectionEpochRef.current++;
  h.flush(50);
  await pending;
  h.flush(500);
  assert.equal(executions, 0);
  assert.match(source, /\+\+boardSelectionEpochRef\.current;\s*boardRef\.current = nextBoard;/);

  const setTimeout = h.window.setTimeout;
  h.window.setTimeout = () => { throw new Error('scheduler failed'); };
  await h.runHeavy('shuffle', () => { executions++; });
  assert.deepEqual(h.errors, ['err']);
  assert.deepEqual(h.status(), [false, false]);
  assert.equal(h.heavyPendingRef.current, false);
  h.window.setTimeout = setTimeout;
  h.boardRef.current = 'styleboard';
  const restored = h.runHeavy('collect', () => { executions++; });
  h.flush(50);
  await restored;
  h.flush(500);
  assert.equal(executions, 1);
});
