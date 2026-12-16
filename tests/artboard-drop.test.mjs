import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { BOARD_CARD_LIMIT, makeBoardAddLimiter } from '../src/board-beta.ts';
import { boardDropPoint, INTERNAL_BOARD_DRAG, isBoardTransfer, readBoardDrop } from '../src/artboard-drop.ts';
import { placeStyleboardTile } from '../src/placement.ts';

const payload = (values, files = []) => ({
  files, types: [...Object.keys(values), ...(files.length ? ['Files'] : [])],
  getData: type => values[type] ?? '',
});

test('one file/URL drop has one source; valid media keep selection order', () => {
  const png = new File(['image'], 'a.png', {type:'image/png'});
  const video = new File(['video'], 'b.webm', {type:'video/webm'});
  const text = new File(['note'], 'c.txt', {type:'text/plain'});
  const mixed = {'text/uri-list':'https://example.test/a','text/plain':'https://example.test/b'};
  assert.deepEqual(readBoardDrop(payload(mixed,[png,text,video])), [png,video]);
  assert.deepEqual(readBoardDrop(payload(mixed,[text])), []);
  assert.deepEqual(readBoardDrop(payload(mixed)), ['https://example.test/a']);
  assert.deepEqual(readBoardDrop(payload({...mixed,[INTERNAL_BOARD_DRAG]:'1'})), []);
  assert.equal(isBoardTransfer(['text/html']), false);
  assert.equal(isBoardTransfer(['Files']), true);
});

test('links skip URI comments, credentials, duplicates and unsafe text without interpreting HTML', () => {
  const list = '# source\r\nhttps://EXAMPLE.test\r\nhttps://example.test/\nhttp://b.test/x\rdata:,bad\nhttps://user@example.test/';
  assert.deepEqual(readBoardDrop(payload({'text/uri-list': list})), ['https://example.test/', 'http://b.test/x']);
  assert.deepEqual(readBoardDrop(payload({'text/plain':' https://example.test/x '})), ['https://example.test/x']);
  for (const raw of ['<a href="https://example.test">', 'hello', 'javascript:1', 'file:///bad', 'https://a.test/x y',
    'https://name:pw@example.test', 'https://a.test/\nhttps://b.test/', 'blob:https://example.test/a']) {
    assert.deepEqual(readBoardDrop(payload({'text/plain':raw})), []);
  }
});

test('a zoomed and panned stage clips to the actual pixel canvas; grid snapping waits for dimensions', () => {
  const camera = {tx:-25,ty:13,scale:.5}, canvas = {w:400,h:200};
  const point = (x,y) => boardDropPoint({x,y}, camera, canvas, 16);
  assert.deepEqual(point(57,53), {x:10.25,y:5});
  assert.deepEqual(point(-25,13), {x:0,y:0});
  assert.equal(point(175,24), null);
  assert.equal(point(174,113), null);
  assert.equal(point(0,12.9), null);
  assert.equal(point(-25.01,13), null);
});

test('Styleboard drop finds the nearest free centre with gutters, including packed edges and holes', () => {
  let seed = 53;
  const rand = limit => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit);
  for (let trial = 0; trial < 400; trial++) {
    const w = 3 + rand(16), h = 3 + rand(16), gap = rand(3);
    const items = Array.from({length:rand(12)}, () => {
      const gx = rand(w), gy = rand(h);
      return {gx, gy, gw:1 + rand(w-gx), gh:1 + rand(h-gy)};
    });
    const gw = 1 + rand(w), gh = 1 + rand(h);
    const target = { x:rand(w*4)/4, y:rand(h*4)/4 };
    const valid = (x,y) => items.every(r => x+gw+gap<=r.gx || r.gx+r.gw+gap<=x || y+gh+gap<=r.gy || r.gy+r.gh+gap<=y);
    const score = (x,y) => (x+gw/2-target.x)**2 + (y+gh/2-target.y)**2;
    let best = Infinity;
    for (let x=0; x<=w-gw; x++) for (let y=0; y<=h-gh; y++) if (valid(x,y)) best = Math.min(best,score(x,y));
    const pos = placeStyleboardTile(items,gw,gh,w,h,gap,target);
    if (!pos) assert.equal(best,Infinity);
    else {
      assert.ok(pos.gx>=0 && pos.gx+gw<=w && pos.gy>=0 && pos.gy+gh<=h && valid(pos.gx,pos.gy));
      assert.equal(score(pos.gx,pos.gy),best);
    }
  }
});

test('queued drop stops at 100 cards and abandons remaining entries on board switch or workspace close', async () => {
  const app = readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const source = app.slice(app.indexOf('  function beginBoardAdd()'), app.indexOf('  async function pasteLinkFromClipboard()')) +
    app.slice(app.indexOf('  async function addBoardEntries('), app.indexOf('  function shuffleFill()')) + '\naddBoardEntries;';
  const compiled = transpileModule(source,{compilerOptions:{target:ScriptTarget.ES2020}}).outputText;
  const point = {x:4,y:9};
  for (const stop of ['capacity','board','closed']) {
    const itemsRef = {current:Array(stop==='capacity' ? BOARD_CARD_LIMIT-1 : 0)};
    const boardRef = {current:'moodboard'}, boardSelectionEpochRef = {current:0}, workspaceLive = {current:true};
    const calls = [];
    async function add(value,lease,drop) {
      assert.equal(drop,point);
      assert.equal(lease.canWrite(),true);
      calls.push(value);
      if (stop==='board') boardSelectionEpochRef.current++;
      if (stop==='closed') workspaceLive.current = false;
      if (lease.canWrite()) itemsRef.current.push(value);
      lease.release();
    }
    const queue = runInNewContext(compiled, {workspaceLive,boardRef,boardSelectionEpochRef,itemsRef,
      reserveBoardAdd:{current:makeBoardAddLimiter()}, showToast(){}, addUrl:add, addMediaBlob:add});
    const inputs = stop==='board' ? ['https://a.test','https://b.test'] : [new File(['data'],'a.png'),'https://b.test'];
    await queue(inputs,point);
    assert.deepEqual(calls,[inputs[0]]);
    assert.equal(itemsRef.current.length,stop==='capacity' ? BOARD_CARD_LIMIT : 0);
  }
});
