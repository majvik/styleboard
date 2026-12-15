import test from 'node:test';
import assert from 'node:assert/strict';
import { collectTileMediaBudget, planTileMedia, wantsAutoplay } from '../src/tile-media.ts';

const viewport = { width: 1000, height: 600, top: 0 };
const camera = { scale: 1, tx: 0, ty: 0 };
const kind = item => item.kind;
const tile = (id, kind, gx, gy, gw, gh) => ({ id, kind, gx, gy, gw, gh });

test('large scene caps images, iframes and default autoplay separately including manual playback', () => {
  const items = [
    ...Array.from({ length: 300 }, (_, i) => tile('img-' + i, 'image', 20, 20, 40, 40)),
    ...Array.from({ length: 90 }, (_, i) => tile('site-' + i, 'site', 20, 20, 140, 80)),
    ...Array.from({ length: 40 }, (_, i) => tile('vid-' + i, 'video', 20, 20, 200, 200)),
  ];
  const ids = [...collectTileMediaBudget(items, camera, 1, viewport, kind, 'img-299', 'vid-39')];
  assert.equal(ids.filter(id => id.startsWith('img-')).length, 65);
  assert.equal(ids.filter(id => id.startsWith('site-')).length, 4);
  assert.deepEqual(ids.filter(id => id.startsWith('vid-')), ['vid-39','vid-0']);
  assert.ok(ids.includes('img-299'));
  assert.ok(ids.includes('img-0'));
});

test('same board culls offscreen and tiny passive media yet pins selection and playback', () => {
  const items = [
    tile('visible', 'image', 50, 50, 100, 100),
    tile('offscreen', 'image', 1200, 10, 100, 100),
    tile('sliver', 'image', 999, 300, 100, 100),
    tile('active', 'video', 2000, 10, 100, 100),
    tile('selected', 'site', 2000, 10, 100, 100),
  ];
  assert.deepEqual(
    [...collectTileMediaBudget(items, camera, 1, viewport, kind, 'selected', 'active')].sort(),
    ['active', 'selected', 'visible'],
  );
  assert.equal(collectTileMediaBudget(items, { ...camera, scale: 0.1 }, 1, viewport, kind, null).size, 0);
});

test('site contention favors the more visible preview and respects viewport transform', () => {
  const items = [
    ...Array.from({ length: 4 }, (_, i) => tile('near-' + i, 'site', 20 * i, 20, 96, 64)),
    tile('full', 'site', 200, 200, 300, 180),
    tile('hidden-by-camera', 'site', 200, 610, 300, 180),
  ];
  const ids = collectTileMediaBudget(items, camera, 1, { ...viewport, top: 10 }, kind, null);
  assert.equal(ids.size, 4);
  assert.ok(ids.has('full'));
  assert.ok(!ids.has('hidden-by-camera'));
});

test('an unmeasured viewport still keeps selected and active media and handles invalid scale', () => {
  const items = [
    tile('passive', 'image', 10, 10, 100, 100),
    tile('selected', 'image', 10, 10, 400, 400),
    tile('active', 'video', 10, 10, 400, 400),
  ];
  assert.deepEqual(
    [...collectTileMediaBudget(items, { ...camera, scale: 0 }, 1, { width: 0, height: 0, top: 0 }, kind, 'selected', 'active')],
    ['selected', 'active'],
  );
});

test('editor defaults ON for legacy/new cards without touching stored OFF, frames, or geometry', () => {
  const tiles = Array.from({length: 100}, (_,i) => ({
    ...tile('card-'+i, i % 2 ? 'site' : 'video', 0, 0, 150 + i, 100),
    ...(i >= 96 ? {playback:{autoplay:false}} : i >= 94 ? {playback:{position:2}} : {}),
  }));
  const before = structuredClone(tiles);
  assert.equal(wantsAutoplay({}),true);
  assert.equal(wantsAutoplay({playback:{position:1}}),true);
  assert.equal(wantsAutoplay({playback:{autoplay:false}}),false);
  const plan = planTileMedia(tiles,camera,1,viewport,kind,'card-0');
  assert.equal(plan.hasDemand,true);
  for (const [level,count] of [[0,6],[1,3],[2,0],['suspended',0],[1,3],[0,6]]) {
    const {mediaTileIds,autoplayTileIds} = plan.allocate(level);
    assert.equal(autoplayTileIds.size,count);
    assert.equal(autoplayTileIds.has('card-0'),count>0);
    assert.equal(autoplayTileIds.has('card-95'),count>0);
    assert.equal(autoplayTileIds.has('card-94'),count===6);
    assert.ok(mediaTileIds.has('card-0'),'controls remain mounted despite suspension');
    for (const id of autoplayTileIds) assert.notEqual(tiles[+id.slice(5)].playback?.autoplay,false);
  }
  assert.deepEqual(tiles,before);
});

test('manual video or interactive site keeps its slot; disabled cards and tiny or invisible previews do not compete', () => {
  const cards = [
    tile('manual','video',0,20,200,120), tile('site','site',0,200,110,110),
    {...tile('disabled','site',0,10,120,110),playback:{autoplay:false}},
    tile('tiny','site',0,10,20,80), tile('far','video',2000,0,200,110),
  ];
  const manual = planTileMedia(cards,camera,1,viewport,kind,null,'manual');
  assert.deepEqual([...manual.allocate(2).mediaTileIds],['manual']);
  assert.deepEqual([...manual.allocate(1).autoplayTileIds],['site']);
  const active = planTileMedia(cards,camera,1,viewport,kind,null,'site');
  assert.deepEqual([...active.allocate(2).autoplayTileIds],['site']);
  assert.equal(active.allocate('suspended').autoplayTileIds.size,0);
  assert.equal(planTileMedia(cards.slice(2),camera,1,viewport,kind,null).hasDemand,false);
});

test('near ties keep the current decoder; a much larger candidate or explicit focus wins', () => {
  const cards = [tile('incumbent','video',0,0,100,100),tile('other','video',200,0,110,100)];
  const winner = selected => [...planTileMedia(cards,camera,1,viewport,kind,selected,null,
    new Set(['incumbent'])).allocate(1).autoplayTileIds];
  assert.deepEqual(winner(null),['incumbent']);
  assert.deepEqual(winner('other'),['other']);
  cards[1].gw = 120;
  assert.deepEqual(winner(null),['other']);
});

test('warn only on load-induced suspension, not normal limits, manual pins or low motion', () => {
  const many = Array.from({length:5}, (_,i) => tile('v'+i,'video',1,1,160,100));
  const plan = planTileMedia(many,camera,1,viewport,kind,null);
  assert.equal(plan.allocate(0).throttled,false);
  assert.equal(plan.allocate(1).throttled,true);
  assert.equal(plan.allocate(2).throttled,true);
  assert.equal(plan.allocate('suspended').throttled,false);
  const single = many.slice(0,1);
  assert.equal(planTileMedia(single,camera,1,viewport,kind,null).allocate(1).throttled,false);
  assert.equal(planTileMedia(single,camera,1,viewport,kind,null,'v0').allocate(2).throttled,false);
  single[0].playback = {autoplay:false};
  assert.equal(planTileMedia(single,camera,1,viewport,kind,null).allocate(2).throttled,false);
});
