import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MAX_ARTBOARD_SIDE, canvasFromCloud, canvasToCloud, containingCanvas, fitsCanvas,
  mergeCanvasSizes, needsModernArtboard, proportionalSize, validCanvasSize } from '../src/editor-artboard.ts';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

test('existing controls accept the inclusive exact 65,536 px long side and original ratios', () => {
  assert.equal(MAX_ARTBOARD_SIDE, 65_536);
  const mood = proportionalSize('moodboard', 4096);
  assert.deepEqual(mood, { w: 65536, h: 36864 });
  assert.equal(validCanvasSize('moodboard', mood), true);
  assert.equal(validCanvasSize('moodboard', { w: 65536, h: 65536 }), false);
  assert.equal(validCanvasSize('styleboard', { w: 65536, h: 65536 }), true);
  assert.equal(validCanvasSize('styleboard', { w: 65537, h: 65537 }), false);
  assert.equal(validCanvasSize('styleboard', { w: 1919, h: 1919 }), false);
});

test('legacy bounds can be enclosed for a full explicit save without moving or dropping items', () => {
  const size = { w: 3840, h: 2160 };
  const items = Object.freeze([Object.freeze({ gx: 3000, gy: 1100, gw: 4, gh: 4 })]);
  assert.equal(fitsCanvas(size, items), false);
  const enlarged = containingCanvas('moodboard', size, items);
  assert.deepEqual(enlarged, { w: 48064, h: 27036 });
  assert.equal(fitsCanvas(enlarged, items), true);
  assert.deepEqual(items, [{ gx: 3000, gy: 1100, gw: 4, gh: 4 }]);
  assert.equal(containingCanvas('moodboard', size, [{ ...items[0], gx: 4096 }]), null);
  assert.equal(containingCanvas('moodboard', size, [{ ...items[0], gx: -1 }]), null);
});

test('round trip empty dimensions and distinguish legacy metadata from an explicit change', () => {
  const base = { w: 5008, h: 2817 };
  const larger = { w: 65536, h: 36864 };
  assert.deepEqual(canvasFromCloud('moodboard', canvasToCloud(larger)), larger);
  assert.equal(canvasFromCloud('moodboard'), undefined);
  assert.equal(containingCanvas('moodboard', larger, []), larger);
  assert.equal(needsModernArtboard(base), false);
  assert.equal(needsModernArtboard(larger), true);
  assert.deepEqual(mergeCanvasSizes(base, larger, undefined), { size: larger, conflict: false });
  assert.deepEqual(mergeCanvasSizes(base, base, larger), { size: larger, conflict: false });
  assert.deepEqual(mergeCanvasSizes(base, larger, { w: 6400, h: 3600 }), { size: larger, conflict: true });
});

test('App uses the full committed model and schedules even a dimension-only edit', () => {
  const resize = app.slice(app.indexOf('function applyCanvasSize()'), app.indexOf('const containerRef ='));
  assert.match(resize, /markBoardEdit\(board\)[\s\S]*if \(layout !== current\)[\s\S]*setBoardCanvas\(board, size\)/);
  assert.match(resize, /if \(!fitsCanvas\(size, current\)\)/);
  assert.match(app, /remoteSave\(board, snapshot, passRef\.current, baseRevision, baseItems, saveOptions\(board, canvas\)\)/);
  assert.match(app, /\[board, items, itemsBoard, canvas, collaborationConflict, savingBoard, remoteReadyVersion\]/);
  assert.match(app, /sourceItems = itemsRef\.current\.map/);
  assert.match(app, /applyBoardSnapshot\(targetBoard, remoteItems, canvasFromCloud\(targetBoard, artboard\)\)/);
  assert.match(app, /overwrite: !!conflict/);
  assert.match(app, /needsModernArtboard\(sourceSize\) && options\.artboardMetadataVersion !== 1/);
  assert.doesNotMatch(app, /remoteSave(?:Now)?\([^\n]*visibleTiles/);
});

test('initial framing and Reset use the original scales without auto-fit or new gestures', () => {
  assert.match(app, /initializedCameraRef\.current\[board\][^\n]*resetView\(\)/);
  assert.match(app, /max-width: 680px\), \(pointer: coarse\)'\)\.matches \? 0\.42 : 1/);
  assert.doesNotMatch(app, /fitWorldRect|function fitBoard|function zoomToItem/);
});

test('a clipboard fallback reports success strictly on an actual URL write', () => {
  assert.match(app, /const result = await copyTileLink\(url\);\s*if \(result === 'url'\) notify\('Link copied'/);
  assert.doesNotMatch(app, /if \(await copyTileLink/);
});

test('reopening a board waits for any in-flight save and never uses stale pending state', () => {
  const load = app.slice(app.indexOf('const loadAfterWrites ='), app.indexOf('[board]);', app.indexOf('const loadAfterWrites =')));
  assert.match(load, /while \(isCurrent\(\)\)[\s\S]*?boardSaveRequestsRef\.current\[requestedBoard\][\s\S]*?await new Promise/);
  assert.match(load, /const data = await remoteLoad\(requestedBoard\);\s*if \(!isCurrent\(\)\) return null;\s*\/\/[^\n]+\s*if \(!boardSaveRequestsRef\.current\[requestedBoard\]\) return data;/);
  assert.match(load, /pendingOnEntry && hasPendingLocalBoard\(requestedBoard\)/);
  assert.match(load, /active = false; cancelWait\?\.\(\)/);
  assert.match(app, /function finishBoardRequest[\s\S]*?for \(const complete of boardSaveSettledRef\.current\[targetBoard\]\) complete\(\)/);
});

test('enlarging an occupied board keeps its camera when no items are repacked', () => {
  const resize = app.slice(app.indexOf('function applyCanvasSize()'), app.indexOf('const containerRef ='));
  assert.match(resize, /let layout: SBItem\[\] \| null = current;\s*\/\/[^\n]+\s*if \(!fitsCanvas\(size, current\)\)/);
  assert.match(resize, /setBoardCanvas\(board, size\);\s*if \(!current\.length \|\| layout !== current\) \{[\s\S]*?setCam/);
  assert.doesNotMatch(resize, /if \(board === 'moodboard' \|\| !current\.length/);
});
