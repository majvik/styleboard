import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {idleImagePreviewCost, makeLocalMediaPreviewPool} from '../src/local-media-preview.ts';

function fixture(read, payload = new Blob(['exact original PNG, GIF or JPEG bytes'], {type:'image/png'})) {
  const reads = [], made = [], revoked = [];
  const urls = {
    createObjectURL(blob) { assert.equal(blob, payload); made.push('blob:test-' + (made.length + 1)); return made.at(-1); },
    revokeObjectURL(value) { revoked.push(value); },
  };
  const pool = makeLocalMediaPreviewPool(id => {
    reads.push(id);
    return read ? read(id, payload) : Promise.resolve(payload);
  }, urls);
  return {pool, reads, made, revoked, payload};
}
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const small=idleImagePreviewCost('image',1000,800);

test('local previews reuse one original Blob and one stable URL across two tiles and a viewport revisit', async () => {
  const {pool,reads,made,revoked}=fixture();
  const a=pool.retain('same-id',small), b=pool.retain('same-id',small);
  assert.equal(await a.source, await b.source);
  a.release();
  assert.deepEqual(revoked, []);
  b.release();
  b.release();
  const c=pool.retain('same-id',small);
  assert.equal(await c.source, made[0]);
  c.release();
  assert.deepEqual(reads,['same-id']);
  pool.clear();
  assert.deepEqual(revoked,made);
});

test('idle image reuse is bounded by count and predicted decoded bytes plus encoded bytes', async () => {
  const {pool,made,revoked}=fixture();
  const active=pool.retain('still-visible',small);
  await active.source;
  for (let i=0;i<25;i++) {
    const lease=pool.retain('size-lru-'+i,8_000_000);
    await lease.source;
    lease.release();
  }
  assert.equal(made.length-revoked.length,5); // 4 recently used + 1 still active
  assert.ok(!revoked.includes(await active.source));
  pool.clear();
  assert.equal(new Set(revoked).size,made.length);
  for (let i=0;i<22;i++) {
    const lease=pool.retain('count-lru-'+i,200);
    await lease.source;
    lease.release();
  }
  assert.equal(made.length-revoked.length,16);
  pool.clear();
});

test('videos, unknown dimensions, and giant images are never retained off-screen', async () => {
  const {pool,reads,revoked,made}=fixture();
  const cases=[['video', idleImagePreviewCost('video',400,300)],
    ['unknown',idleImagePreviewCost('image')],['giant',idleImagePreviewCost('image',12000,12000)]];
  for (const [id,cost] of cases) {
    const first=pool.retain(id,cost);
    const source=await first.source; first.release();
    assert.ok(revoked.includes(source));
    const next=pool.retain(id,cost);
    assert.notEqual(await next.source,source);
    next.release();
  }
  assert.equal(reads.length,6);
  assert.deepEqual(revoked,made);
});

test('fast scrolling drops unscheduled reads and selected tiles jump past pending previews', async () => {
  const pending=new Map();
  const {pool,reads,made,revoked}=fixture((id,payload)=>new Promise(resolve=>pending.set(id,()=>resolve(payload))));
  const passive=Array.from({length:45},(_,i)=>pool.retain('old-'+i,small));
  await settle();
  assert.equal(reads.length,8);
  passive.forEach(lease=>lease.release());
  const replacement=Array.from({length:12},(_,i)=>pool.retain('next-'+i,small));
  replacement.at(-1).prioritize();
  pending.get('old-0')();
  await settle();
  assert.equal(reads[8], 'next-11');
  assert.equal(made.length,0); // departed in-flight tile never created a blob URL
  for(const done of pending.values()) done();
  await settle();
  assert.ok(reads.every(id=>!id.startsWith('old-') || +id.slice(4)<8));
  pool.clear();
  for(const done of pending.values()) done();
  await settle();
  assert.ok((await Promise.all(passive.map(x=>x.source))).every(x=>x===null));
  assert.deepEqual(revoked,made);
});

test('cleared and failed loads cannot leak a URL and the same pool may be reused after React StrictMode cleanup', async () => {
  const pending=[];
  const {pool,made,revoked}=fixture((id,payload)=>new Promise((resolve,reject)=>pending.push({resolve,reject,payload,id})));
  const old=pool.retain('id',small);
  await settle();
  pool.clear();
  const broken=pool.retain('id',small);
  await settle();
  pending[0].resolve(pending[0].payload);
  pending[1].reject(new Error('IDB failure'));
  assert.equal(await old.source,null);
  assert.equal(await broken.source,null);
  assert.equal(made.length,0);
  const again=pool.retain('id',small);
  await settle();
  pending[2].resolve(pending[2].payload);
  assert.equal(await again.source,'blob:test-1');
  pool.clear();
  assert.deepEqual(revoked,made);
});

test('App keeps the preview cache scoped, passive placeholders static, and originals on export/clipboard paths', () => {
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  assert.match(app,/makeLocalMediaPreviewPool\(id => idbGetBlob\(id, mediaScope\)\), \[mediaScope\]\)/);
  assert.match(app,/localLease.current === lease\) setIdbSource/);
  assert.match(app,/mediaAllowed=\{mediaTileIds.has\(it.id\)\}\s*localPreviewPool=\{localPreviewPool\}/);
  assert.match(app,/<Skeleton animate=\{selected \|\| mediaActive\} \/>/);
  assert.match(app,/\{animate && <Spinner/);
  assert.match(app,/return await copyTileMedia|await copyTileMedia\(\{/);
  assert.match(app,/url, resolveLocalBlob: isIdbUrl\(url\) \? \(\) => idbGetBlob/);
  assert.match(app,/const resolvedSrc = localMedia \? currentIdbSource\?\.src \?\? null : item.url/);
});
