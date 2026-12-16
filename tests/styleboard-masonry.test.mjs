import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { expandStyleboard, insertStyleboard, scrollStyleboardDetail, styleboardDetailCamera, styleboardMasonry, STYLE_MIN_COLUMN } from '../src/styleboard-masonry.ts';

const card = (i, ratio = 1) => Object.freeze({
  id: 'item-' + i, gx: 2, gy: 2, gw: 8, gh: 8, natR:ratio, approved: !(i % 3),
  url: 'idb://item-' + i, mediaView: { zoom: 110, x: 2, y: 1 }, playback: { autoplay: false },
});
function check(before, after, size) {
  assert.equal(after.length, before.length);
  for (const [i, item] of after.entries()) {
    const {gx, gy, gw, gh} = item;
    assert.deepEqual(item, {...before[i], gx, gy, gw, gh});
    assert.ok([gx, gy, gw, gh].every(Number.isSafeInteger));
    assert.ok(gh >= 1 && gw >= STYLE_MIN_COLUMN);
    if (size) assert.ok(gx >= 0 && gy >= 0 && gx + gw <= size && gy + gh <= size);
    for (const b of after.slice(i + 1)) assert.ok(gx + gw + 1 <= b.gx || b.gx + b.gw + 1 <= gx ||
      gy + gh + 1 <= b.gy || b.gy + b.gh + 1 <= gy, 'one-cell gutter between every pair');
  }
}

test('Styleboard uses world-size columns, top-left ties and fills the shortest stack before starting a row', () => {
  const cards = Object.freeze(Array.from({length: 16}, (_,i) => card(i, i===1 ? 2 : 1)));
  for (const [width, count, column] of [[1920,5,320], [3840,8,448], [7680,12,624]]) {
    const next = styleboardMasonry(cards, width/16, width/16, 1);
    check(cards, next, width/16);
    assert.equal(new Set(next.map(c => c.gx)).size, count);
    assert.ok(next.every(c => c.gw*16 === column));
    assert.ok(next.slice(0,count).every((c,i) => c.gy === 0 && c.gx === i * (column/16 + 1)));
    assert.equal(next[count].gx, next[1].gx);
    assert.equal(next[count].gy, next[1].gh + 1);
    assert.equal(styleboardMasonry(next, width/16, width/16, 1), next);
  }
});

test('100-card density, narrowest and largest artboards, extreme portraits and panoramas stay in bounds', () => {
  for (const width of [120, 121, 240, 256, 4096]) for (const ratio of [.005, .1, 9/16, 1, 16/9, 100]) {
    const input = Object.freeze(Array.from({length:100}, (_,i)=>card(i,ratio)));
    check(input, styleboardMasonry(input, width, width, 1), width);
  }
  assert.equal(styleboardMasonry([card(0)], STYLE_MIN_COLUMN - 1, 120, 1), null);
});

test('expansion is projection-only, preserving source identity and moving the upper and lower stacks vertically', () => {
  const original = Object.freeze(Array.from({length:50}, (_,i)=>card(i)));
  const layout = Object.freeze(styleboardMasonry(original, 240, 240, 1).map(Object.freeze));
  const serialized = JSON.stringify(layout);
  for (const idx of [0, 7, 18, 49]) {
    const target = layout[idx];
    const detail = expandStyleboard(layout, target.id, 240, 1);
    check(layout, detail);
    assert.ok(detail[idx].gw > target.gw && detail[idx].gh > target.gh);
    assert.ok(detail.every((it,i)=> i===idx || it.gx===layout[i].gx));
    assert.ok(detail[idx].gx <= target.gx && detail[idx].gx + detail[idx].gw >= target.gx + target.gw);
    assert.ok(detail[idx].gy <= target.gy && detail[idx].gy + detail[idx].gh >= target.gy + target.gh);
    const deltas = detail.flatMap((it,i) => i !== idx && it.gx === target.gx && it.gy !== layout[i].gy
      ? [Math.abs(it.gy - layout[i].gy)] : []);
    assert.ok(Math.max(...deltas)-Math.min(...deltas) <= 1, 'clicked lane stays symmetric within grid rounding');
    if (idx === 18) {
      assert.ok(detail.some((it,i) => i !== idx && it.gy < layout[i].gy));
      assert.ok(detail.some((it,i) => i !== idx && it.gy > layout[i].gy));
    }
    assert.equal(expandStyleboard(layout, null, 240, 1), layout);
  }
  assert.equal(JSON.stringify(layout), serialized);
});

test('one equal shift covers very unequal gaps and overlapping legacy columns without moving the far lane', () => {
  const place = (i,gx,gy,gw=10,gh=8,natR=1)=>({...card(i,natR),gx,gy,gw,gh});
  const layout = [place(0,0,20,10,8,.45), place(1,0,11), place(2,0,39,15), place(3,11,8,13), place(4,20,20),
    place(5,20,33), place(6,33,45), place(7,46,19)];
  const detail = expandStyleboard(layout, layout[0].id, 120, 1);
  check(layout,detail);
  assert.equal(detail[0].gx,0,'no off-board/half-column expansion for legacy width');
  assert.equal(detail[0].gw,10);
  assert.ok(detail[1].gy<layout[1].gy);
  const delta = layout[1].gy-detail[1].gy;
  assert.equal(detail[2].gy-layout[2].gy,delta);
  assert.equal(layout[3].gy-detail[3].gy,delta);
  assert.equal(detail[4].gy-layout[4].gy,delta);
  assert.equal(detail[6],layout[6], 'no horizontal chain past gutter');
  assert.equal(detail[7],layout[7]);
});

test('3840px at 89%: stepped website detail fills two whole lanes and leaves the camera and rest of the grid in place', () => {
  const layout = styleboardMasonry(Array.from({length:80},(_,i)=>({...card(i,4/3),kind:'site'})),240,240,1);
  const world = item => ({x:item.gx*16,y:item.gy*16,width:item.gw*16,height:item.gh*16});
  for (const i of [0,1,2,7,18,79]) {
    const target=layout[i];
    const result=expandStyleboard(layout,target.id,240,1);
    check(layout,result);
    const detail=result[i];
    assert.equal(detail.gw,target.gw*2+1);
    assert.equal(detail.gx % (target.gw+1),0);
    assert.ok(detail.gx>=0 && detail.gx+detail.gw<=240);
    assert.ok(detail.gh <= Math.ceil(target.gw*1.08));
    if (i<8) assert.equal(detail.gy,0);
    assert.ok(result.every((item,j)=>i===j || item.gx===layout[j].gx));
    for (let j=0;j<layout.length;j++) {
      if (layout[j].gx + layout[j].gw <= detail.gx || layout[j].gx >= detail.gx + detail.gw) assert.equal(result[j],layout[j]);
    }
    for (const gx of [detail.gx, detail.gx+target.gw+1]) {
      const lane = result.filter((item,j)=> j!==i && item.gx===gx);
      const upper = lane.filter(c=>c.gy<detail.gy);
      const lower = lane.filter(c=>c.gy>=detail.gy+detail.gh);
      if (upper.length) assert.equal(Math.max(...upper.map(c=>c.gy+c.gh)),detail.gy-1);
      if (lower.length) assert.equal(Math.min(...lower.map(c=>c.gy)),detail.gy+detail.gh+1);
    }
    if (i>2) continue;
    const frame={x:20,y:120,width:1690,height:720}, camera={scale:.89,tx:48,ty:136};
    assert.deepEqual(styleboardDetailCamera(world(detail),world(target),frame,camera,4),camera);
  }
  // Near the visible right edge, widen left first instead of jumping the board.
  const lane = layout[2].gx;
  assert.equal(expandStyleboard(layout,layout[2].id,240,1,{left:0,right:lane+layout[2].gw})[2].gx,layout[1].gx);
  const snapshot = expandStyleboard(layout,layout[2].id,240,1,{left:0,right:240,posterAspect:4/3})[2];
  assert.ok(Math.abs(snapshot.gw/(4/3)-snapshot.gh)<=.5,'saved frames keep the detected aspect');
});

test('a very long capture retains its aspect and does not have to fit in the viewport at postage-stamp size', () => {
  const layout = styleboardMasonry(Array.from({length:100},(_,i)=>card(i,i===97 ? 1/30 : 1)), 240,240,1);
  const selected = layout[97];
  const detail = expandStyleboard(layout, selected.id, 240, 1);
  check(layout,detail);
  const world = item => ({x:item.gx*16,y:item.gy*16,width:item.gw*16,height:item.gh*16});
  const rect = world(detail[97]), anchor = world(selected);
  assert.equal(rect.width/rect.height, 1/30);
  for (const width of [320,834,1440]) {
    const frame = {x:20,y:80,width:width-40,height:560};
    const camera = styleboardDetailCamera(rect,anchor,frame,{scale:.42,tx:-700,ty:-900},4);
    assert.ok(rect.width*camera.scale >= Math.min(280,frame.width*.68));
    assert.equal(rect.y*camera.scale+camera.ty, frame.y+16);
    const end = scrollStyleboardDetail(rect,frame,camera,Infinity);
    assert.ok(Math.abs((rect.y+rect.height)*camera.scale+end-(frame.y+frame.height-16)) < .00001);
    assert.equal(scrollStyleboardDetail(rect,frame,{...camera,ty:end},-Infinity),camera.ty);
  }
});

test('a drop on a card inserts into its sequence, paste appends; filtering cannot change the persisted array', () => {
  const cards = [card(0), card(1), card(2)];
  const base = styleboardMasonry(cards, 240, 240, 1);
  const dropped = insertStyleboard(base, card(3), 240, 240, 1, {x:base[1].gx+2, y:1});
  assert.deepEqual(dropped.map(c=>c.id), [0,3,1,2].map(i => card(i).id));
  const added = insertStyleboard(base, card(3), 240, 240, 1);
  assert.equal(added.at(-1).id, card(3).id);
  const filtered = styleboardMasonry(base.filter(c => !c.approved), 240, 240, 1);
  assert.equal(filtered[0].gx, 0);
  assert.equal(base[1].gx, base[0].gw + 1);
  assert.equal(base.length,3);
});
