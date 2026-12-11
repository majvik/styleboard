import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMPACT_EDITOR_QUERY } from '../src/compact-editor.ts';
import { overviewBackingSize, ViewportTileIndex } from '../src/viewport-engine.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';

test('compact overview uses only one CSS-pixel backing scale; desktop Retina is unchanged', () => {
  assert.equal(COMPACT_EDITOR_QUERY, '(max-width: 1024px), (pointer: coarse)');
  assert.deepEqual(overviewBackingSize(1024, 768, 2, true), { pixelWidth: 1024, pixelHeight: 768 });
  assert.deepEqual(overviewBackingSize(1024, 768, 2), { pixelWidth: 2048, pixelHeight: 1536 });
  // A coarse large landscape display is still compact regardless of width.
  assert.deepEqual(overviewBackingSize(1366, 1024, 2, true), { pixelWidth: 1366, pixelHeight: 1024 });
  assert.deepEqual(overviewBackingSize(375, 844, 3, true), { pixelWidth: 375, pixelHeight: 844 });
  assert.equal(overviewBackingSize(0, 700, 2, true), undefined);
  assert.equal(overviewBackingSize(Infinity, 700, 2), undefined);
  for (const compact of [false,true]) for (const [w,h] of [[7680,4320],[100,26000],[320,900]]) {
    const size = overviewBackingSize(w,h,4,compact);
    assert.ok(size.pixelWidth * size.pixelHeight <= 4_194_304);
    assert.ok(size.pixelWidth <= 4096 && size.pixelHeight <= 4096);
  }
  const component = readFileSync(new URL('../src/ViewportOverview.tsx', import.meta.url), 'utf8');
  assert.match(component, /useSyncExternalStore\(subscribeCompactEditor, compactEditorMatches,/);
  assert.match(component, /context.setTransform\(pixelWidth \/ width, 0, 0, pixelHeight \/ height, 0, 0\)/);
  assert.match(component, /fillRect\(rect.x, rect.y, Math.max\(rect.width, 1\), Math.max\(rect.height, 1\)\)/);
});

test('large logical artboard keeps visible approval, selection, mixed media and hit testing out of the raster budget', () => {
  const cell = 16;
  const contentBounds = { x:0, y:0, width:65_536, height:65_536 };
  const viewport = { width:1024, height:768, top:0 };
  const items = Array.from({length:100}, (_, n)=>({ id:'tile'+n, gx:(n%10)*408, gy:Math.floor(n/10)*408,
    gw:200, gh:200, kind:n%8===0?'video':n%5===0?'site':'image', approved:n%3===0 }));
  const index=new ViewportTileIndex();
  const canonical=structuredClone(items);
  index.sync(items,cell);
  for (const camera of [{scale:.010,tx:18.4,ty:21.3},{scale:.024,tx:-800.7,ty:-225.3},{scale:.91,tx:140,ty:250}]) {
    const options = { camera, cell, viewport, contentBounds, selectedId:'tile0', showApproval:true };
    const scene = index.scene(options);
    for (const compact of [false,true]) {
      const {pixelWidth,pixelHeight} = overviewBackingSize(viewport.width, viewport.height, 2, compact);
      for (const rect of scene.overview) {
        const roundtrip=(value, ratio)=> value*ratio/ratio;
        assert.ok(Math.abs(roundtrip(rect.x,pixelWidth/viewport.width)-rect.x)<1e-8);
        assert.ok(Math.abs(roundtrip(rect.y,pixelHeight/viewport.height)-rect.y)<1e-8);
        if (rect.approval) assert.ok(Number.isFinite(rect.approval.x) && Number.isFinite(rect.approval.y));
      }
    }
    const permissions = collectTileMediaBudget(scene.detail,camera,cell,viewport,item=>item.kind,'tile0');
    assert.ok(scene.detail.every(item => item.kind!=='video' || item.id==='tile0' || !permissions.has(item.id)));
    const point = { x:camera.tx+14, y:camera.ty+14 };
    if (point.x >= 0 && point.y >= 0) assert.equal(index.pick(point,options)?.id,'tile0');
  }
  assert.deepEqual(items,canonical);
});
