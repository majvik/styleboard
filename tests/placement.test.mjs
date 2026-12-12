import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTile } from '../src/placement.ts';

test('sparse placement finds a free position whenever a grid search can', () => {
  let seed = 41;
  const rand = limit => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % limit);
  for (let trial = 0; trial < 400; trial++) {
    const w = 3 + rand(12), h = 3 + rand(12);
    const items = Array.from({length: rand(12)}, () => {
      const gx = rand(w), gy = rand(h);
      return {gx, gy, gw: 1 + rand(w-gx), gh: 1 + rand(h-gy)};
    });
    const gw = 1 + rand(w), gh = 1 + rand(h);
    const valid = (x, y) => items.every(r => x+gw+1 <= r.gx || r.gx+r.gw+1 <= x || y+gh+1 <= r.gy || r.gy+r.gh+1 <= y);
    let exists = false;
    for (let x=0; x<=w-gw; x++) for (let y=0; y<=h-gh; y++) exists ||= valid(x,y);
    const point = placeTile(items, gw, gh, w, h, 1);
    assert.equal(!!point, exists);
    if (point) {
      assert(point.gx >= 0 && point.gy >= 0 && point.gx+gw <= w && point.gy+gh <= h);
      assert(valid(point.gx, point.gy));
    }
  }
});

test('placement pruning agrees with exhaustive ranking and preserves first-candidate ties', () => {
  let state = 82341;
  const rand = n => ((state = Math.imul(state, 1664525) + 1013904223 | 0) >>> 0) % n;
  for (let i=0;i<500;i++) {
    const w=6+rand(48),h=6+rand(40),gw=1+rand(w),gh=1+rand(h),gap=rand(3);
    const items=Array.from({length:1+rand(40)},()=>{
      const gx=rand(w),gy=rand(h);
      return { gx,gy,gw:1+rand(w-gx),gh:1+rand(h-gy) };
    });
    const last=items.at(-1);
    const left=Math.min(...items.map(r=>r.gx)), right=Math.max(...items.map(r=>r.gx+r.gw));
    const top=Math.min(...items.map(r=>r.gy)), bottom=Math.max(...items.map(r=>r.gy+r.gh));
    const xCandidates=new Set([0,w-gw,last.gx,...items.flatMap(r=>[r.gx-gap-gw,r.gx+r.gw+gap]),left,right-gw]);
    let expected=null,area=Infinity,distance=Infinity;
    for (const x of xCandidates) {
      if(x<0||x>w-gw)continue;
      for (let y=0;y<=h-gh;y++) {
        if(items.some(r=> x+gw+gap > r.gx && x < r.gx+r.gw+gap && y+gh+gap > r.gy && y < r.gy+r.gh+gap))continue;
        const a=(Math.max(right,x+gw)-Math.min(left,x))*(Math.max(bottom,y+gh)-Math.min(top,y));
        const d=Math.abs(x-last.gx)+Math.abs(y-last.gy);
        if(a<area||(a===area&&d<distance)){expected={gx:x,gy:y};area=a;distance=d;}
      }
    }
    assert.deepEqual(placeTile(items,gw,gh,w,h,gap),expected,{i,w,h,gw,gh,gap});
  }
});
