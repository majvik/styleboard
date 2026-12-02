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
