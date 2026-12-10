import test from 'node:test';
import assert from 'node:assert/strict';
import { placeTile } from '../src/placement.ts';
import { computeEdgeShift } from '../src/resize.ts';
import { layoutLargeMoodboard } from '../src/mood-layout.ts';

function fits(rect, item, gap) {
  return rect.gx + rect.gw + gap <= item.gx || item.gx + item.gw + gap <= rect.gx ||
    rect.gy + rect.gh + gap <= item.gy || item.gy + item.gh + gap <= rect.gy;
}

function bruteExistingCandidates(items, gw, gh, W, H, gap) {
  const last = items.at(-1), maxX = W - gw;
  const left = Math.min(...items.map(r => r.gx)), top = Math.min(...items.map(r => r.gy));
  const right = Math.max(...items.map(r => r.gx + r.gw)), bottom = Math.max(...items.map(r => r.gy + r.gh));
  const xs = new Set([0, maxX, last.gx, ...items.flatMap(r => [r.gx - gap - gw, r.gx + r.gw + gap]), left, right - gw]);
  let best = null, bestArea = Infinity, bestDistance = Infinity;
  for (const gx of xs) {
    if (gx < 0 || gx > maxX) continue;
    for (let gy = 0; gy <= H - gh; gy++) {
      if (!items.every(r => fits({ gx, gy, gw, gh }, r, gap))) continue;
      const area = (Math.max(right, gx + gw) - Math.min(left, gx)) * (Math.max(bottom, gy + gh) - Math.min(top, gy));
      const distance = Math.abs(gx - last.gx) + Math.abs(gy - last.gy);
      if (area < bestArea || (area === bestArea && distance < bestDistance)) {
        best = { gx, gy };
        bestArea = area; bestDistance = distance;
      }
    }
  }
  return best;
}

test('large placement matches brute-force geometry and stable ties', () => {
  let seed = 0x18272;
  const rand = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
  for (let i = 0; i < 24; i++) {
    const W = 67, H = 42, gw = rand(8) + 2, gh = rand(8) + 2, gap = i % 2;
    const items = Array.from({ length: 140 + i }, () => ({
      gx: rand(W - 4), gy: rand(H - 3), gw: 1 + rand(4), gh: 1 + rand(3),
    }));
    assert.deepEqual(placeTile(items, gw, gh, W, H, gap), bruteExistingCandidates(items, gw, gh, W, H, gap));
  }
  const full = Array.from({ length: 128 }, (_, n) => ({ gx: n, gy: 0, gw: 1, gh: 1 }));
  assert.equal(placeTile(full, 1, 1, 128, 1, 0), null);
});

test('large placement handles 8,000 rectangles and verifies returned fit', () => {
  const items = Array.from({ length: 8000 }, (_, n) => ({ gx: n * 2, gy: n % 15, gw: 2, gh: 1 }));
  const p = placeTile(items, 3, 5, 18000, 50, 0);
  assert.ok(p);
  assert.ok(items.every(r => fits({ ...p, gw: 3, gh: 5 }, r, 0)));
});

test('large mood partition fills capacity without overlap, preserves identity and tile payload', () => {
  const items = Array.from({ length: 5040 }, (_, n) => ({
    id: 'm' + n, gx: 0, gy: 0, gw: 1, gh: 1, aspect: (n % 11 + 1) / 5,
  }));
  const aspect = item => item.aspect;
  const out = layoutLargeMoodboard(items, 80, 63, aspect);
  assert.ok(out);
  const occ = new Uint8Array(80 * 63);
  out.forEach((r, i) => {
    assert.equal(r.id, items[i].id); assert.equal(r.aspect, items[i].aspect);
    assert.ok(r.gw >= 1 && r.gh >= 1 && r.gx >= 0 && r.gy >= 0 && r.gx + r.gw <= 80 && r.gy + r.gh <= 63);
    for (let y = r.gy; y < r.gy + r.gh; y++) for (let x = r.gx; x < r.gx + r.gw; x++) assert.equal(occ[y * 80 + x]++, 0);
  });
  assert.ok(occ.every(v => v === 1));
  assert.deepEqual(layoutLargeMoodboard(items, 80, 63, aspect), out);
  const shuffled = layoutLargeMoodboard(out, 80, 63, aspect, true);
  assert.notDeepEqual(shuffled, out);
  assert.deepEqual(shuffled.map(r => r.id), out.map(r => r.id));
  assert.equal(layoutLargeMoodboard(items, 79, 63, aspect), null);
});

test('large shared resize follows T-junction but leaves disjoint dividers and remote cards alone', () => {
  const active = { id: 'source', gx: 2, gy: 1, gw: 3, gh: 4 };
  const top = { id: 'top', gx: 5, gy: 1, gw: 4, gh: 2 };
  const bottom = { id: 'bottom', gx: 5, gy: 3, gw: 3, gh: 2 };
  const disjoint = { id: 'disjoint', gx: 5, gy: 5, gw: 2, gh: 1 };
  const distant = Array.from({ length: 200 }, (_, i) => ({ id: 'd' + i, gx: 10, gy: i, gw: 1, gh: 1 }));
  const small = [active, top, bottom, disjoint];
  const large = [...small, ...distant];
  const smallResult = computeEdgeShift(small, active.id, 'right', 2, 20, 200, true, 0);
  const largeResult = computeEdgeShift(large, active.id, 'right', 2, 20, 200, true, 0);
  assert.equal(largeResult.applied, 2);
  assert.deepEqual(largeResult.next.slice(0, 4), smallResult.next);
  assert.equal(largeResult.next[3], disjoint);
  assert.deepEqual(largeResult.next.slice(4), distant);
});
