import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createSourceFile, forEachChild, isFunctionDeclaration, ScriptTarget, transpileModule } from 'typescript';
import { CANVAS_RATIO, MAX_ARTBOARD_SIDE, containingCanvas, proportionalSize, validCanvasSize } from '../src/editor-artboard.ts';
import { partitionMoodboardShuffleSlots } from '../src/mood-layout.ts';
import { placeTile } from '../src/placement.ts';
import { shuffleMoodboardToFill } from '../src/shuffle.ts';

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
    validCanvasSize, partitionMoodboardShuffleSlots, placeTile, shuffleMoodboardToFill,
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
      GRID: 16, validCanvasSize, shuffleMoodboardToFill, partitionMoodboardShuffleSlots, ...state,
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

function assertFilled(before, after, canvas) {
  const cols = Math.floor(canvas.w / 16), rows = Math.floor(canvas.h / 16);
  assertSafe(before, after, cols, rows);
  assert.equal(after.reduce((sum, item) => sum + item.gw * item.gh, 0), cols * rows);
}

function fixture(cols, rows) {
  return Array.from({ length: cols * rows }, (_, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    const left = Math.floor(col * 240 / cols), top = Math.floor(row * 135 / rows);
    return tile('m' + i, left, top, Math.floor((col + 1) * 240 / cols) - left, Math.floor((row + 1) * 135 / rows) - top);
  });
}

function meanTravel(before, after, canvas) {
  return after.reduce((sum, next, i) => {
    const old = before[i];
    return sum + Math.hypot(next.gx + next.gw / 2 - old.gx - old.gw / 2, next.gy + next.gh / 2 - old.gy - old.gh / 2);
  }, 0) / (before.length * Math.hypot(Math.floor(canvas.w / 16), Math.floor(canvas.h / 16)));
}

test('actual Moodboard Shuffle fills the board and grades measured center travel from the same input', () => {
  const { shuffleMoodboard } = load();
  const levels = [[10, 0.0725], [25, 0.18125], [40, 0.29], [50, 0.31333], [70, 0.36], [75, 0.37167], [100, 0.43]];
  for (const [cols, rows] of [[4, 2], [6, 4], [16, 8]]) {
    const before = fixture(cols, rows);
    const geometry = slots(before);
    assert.equal(shuffleMoodboard(before, mood, 0), before);
    let previous = -1;
    for (const [strength, target] of levels) {
      const after = shuffleMoodboard(before, mood, strength);
      assertFilled(before, after, mood);
      assert.notDeepEqual(slots(after), geometry); // not just an exchange of existing slots
      assert.ok(after.some((item, index) => item.gw !== before[index].gw || item.gh !== before[index].gh));
      const actual = meanTravel(before, after, mood);
      assert.ok(actual >= previous - 1e-8, JSON.stringify({ n: before.length, strength, actual, previous }));
      assert.ok(Math.abs(actual - target) < (before.length === 8 ? 0.045 : 0.024),
        JSON.stringify({ n: before.length, strength, actual, target }));
      previous = actual;
    }
  }
});

test('each positive Shuffle fills a previously sparse maximum artboard without changing its size', () => {
  const size = Object.freeze({ w: 65536, h: 36864 });
  const before = [tile('near', 0, 100, 2, 2), tile('far', 1000, 100, 2, 2)];
  const { shuffleMoodboard } = load();
  assert.equal(shuffleMoodboard(before, size, 0), before);
  let previous = -1;
  for (const strength of [10, 40, 100]) {
    const after = shuffleMoodboard(before, size, strength);
    assertFilled(before, after, size);
    const travel = meanTravel(before, after, size);
    assert.ok(travel >= previous - 1e-8);
    previous = travel;
    assert.equal(Math.max(...after.map(tile => (tile.gx + tile.gw) * 16)), 65536);
    assert.equal(Math.max(...after.map(tile => (tile.gy + tile.gh) * 16)), 36864);
  }
  assert.deepEqual(size, { w: 65536, h: 36864 });
});

test('Shuffle repairs legacy, overlapping and out-of-artboard positions into the actual saved artboard', () => {
  const before = [
    tile('negative', -2, 0), tile('overlapping', 2, 1),
    tile('fractional', 34.5, 0), tile('past-edge', 249, 122),
  ];
  const { shuffleMoodboard } = load();
  assert.equal(shuffleMoodboard(before, mood, 0), before);
  const after = shuffleMoodboard(before, mood, 40);
  assertFilled(before, after, mood);
  assert.deepEqual(Array.from(after), Array.from(shuffleMoodboard(before, mood, 40)));
  assert.equal(shuffleMoodboard([before[0], before[0]], mood, 40), null);
});

test('one card fills all available integer grid cells; a non-aligned pixel fringe is not stored as fake geometry', () => {
  const size = Object.freeze({ w: 1920, h: 1080 });
  const before = [tile('a', 10, 10, 10, 10)];
  const { shuffleMoodboard } = load();
  const after = shuffleMoodboard(before, size, 1);
  assertFilled(before, after, size);
  assert.deepEqual(Array.from(after, x => [x.gx, x.gy, x.gw, x.gh]), [[0, 0, 120, 67]]);
  assert.equal(after[0].gh * 16, 1072);
  assert.equal(size.h - after[0].gh * 16, 8);
  assert.equal(shuffleMoodboard(after, size, 100), after);
  const empty = [];
  assert.equal(shuffleMoodboard(empty, size, 40), empty);
});

test('repeated positive Shuffle makes another real geometry change without opening holes', () => {
  const before = fixture(6, 4);
  const { shuffleMoodboard } = load();
  const first = shuffleMoodboard(before, mood, 40);
  const second = shuffleMoodboard(first, mood, 40);
  assertFilled(before, first, mood);
  assertFilled(first, second, mood);
  assert.notDeepEqual(slots(first), slots(before));
  assert.notDeepEqual(slots(second), slots(first));
  assert.ok(second.some((item, index) => item.gw !== first[index].gw || item.gh !== first[index].gh));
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

test('editor wires one resolved visual tile extent to the body and HUD without moving the stored origin', () => {
  assert.match(source, /board === 'moodboard'\s*\? \{ gridWidth: W, gridHeight: H, pixelWidth: canvasW, pixelHeight: canvasH \}/);
  assert.match(source, /const \{ width, height \} = getTileDisplayExtent\(it\);[\s\S]*?item=\{it\}\s*mediaScope=\{mediaScope\}\s*playbackSession=\{playbackSession\}\s*displayWidth=\{width\}\s*displayHeight=\{height\}/);
  assert.match(source, /tileHudFits\(width \* scale, height \* scale,/);
  assert.match(source, /const left = item\.gx \* GRID;\s*const top = item\.gy \* GRID;\s*const width = displayWidth;\s*const height = displayHeight;/);
});
