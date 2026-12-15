import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { createPlaybackSession } from '../src/playback-session.ts';
import { playbackFields } from '../src/media-playback.ts';

const sample = {id:'item',kind:'video',url:'idb://media',gx:7,approved:false};
const image = new Blob(['frame bytes'],{type:'image/webp'});
function session({initial=sample, write=async()=>{}}={}) {
  let card = initial;
  const events=[];
  const idb = [];
  const controls = createPlaybackSession('test', {
    current:id=>card?.id===id?card:undefined,
    writeBlob:async(id,key,blob)=>{await write();idb.push({id,key,blob});},
    apply:(row,playback,manual)=>{events.push(manual?'manual':'capture'); card={...row,playback};},
    notify:()=>events.push('preview-error'),
  });
  return {controls,events,idb,card:()=>card,replace:next=>{card=next;}};
}
test('in-flight capture preserves edits and queued toggle; no-op samples do not re-add the same image', async()=>{
  const h=session();
  const first=h.controls.update(sample,{position:7.25,frame:image});
  h.replace({...sample,gx:9,approved:true});
  await Promise.all([first,h.controls.update(sample,{autoplay:true})]);
  const saved=h.card();
  assert.equal(saved.gx,9);
  assert.equal(saved.approved,true);
  assert.equal(saved.playback.position,7.25);
  assert.equal(saved.playback.autoplay,true);
  assert.match(saved.playback.frame.url,/^idb:\/\/frame-/);
  await h.controls.update(saved,{position:7.25,frame:image});
  assert.equal(h.card(),saved);
  assert.equal(h.idb.length,1);
  assert.deepEqual(h.events,['capture','manual']);
});
test('a late write cannot update another workspace, replacement media or deleted card', async()=>{
  for (const kind of ['retired','replaced','deleted']) {
    const started=Promise.withResolvers(), end=Promise.withResolvers();
    const h=session({write:()=>{started.resolve();return end.promise;}});
    const save=h.controls.update(sample,{position:8,frame:image});
    await started.promise;
    if (kind==='retired') h.controls.retire();
    if (kind==='replaced') h.replace({...sample,url:'other-url'});
    if (kind==='deleted') h.replace(undefined);
    end.resolve();
    await save;
    assert.deepEqual(h.events,[]);
    assert.equal(h.card()?.playback,undefined);
  }
});
test('Save waits for a final encode after the video unmounted; switching workspaces kills the old queue', async()=>{
  const h=session();
  const gate=Promise.withResolvers();
  let callback;
  const release=h.controls.register(()=>callback??=gate.promise.then(()=>h.controls.update(sample,{frame:image,position:4})));
  release();
  let saved=false;
  const next=h.controls.flush().then(ok=>{saved=ok;});
  await new Promise(r=>setImmediate(r));
  assert.equal(saved,false);
  gate.resolve();
  await next;
  assert.equal(saved,true);
  assert.equal(h.card().playback.position,4);
  h.controls.retire();
  assert.equal(await h.controls.flush(),false);
});
test('a failed IDB preview preserves the prior good frame and stores time only',async()=>{
  const old={url:'idb://previous',digest:'a'.repeat(64)};
  const h=session({initial:{...sample,playback:{frame:old}},write:()=>{throw Error('quota');}});
  await h.controls.update(sample,{position:3,frame:image});
  assert.equal(h.card().playback.frame,old);
  assert.equal(h.card().playback.position,3);
  assert.deepEqual(h.events,['preview-error','capture']);
});
test('actual Undo/Redo merges latest same-source playback, drops deleted or retired frame keys',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const source=app.slice(app.indexOf('  function restorePlayback('),app.indexOf('  function undoLast()'));
  const retired={...sample,playback:{autoplay:true,position:4,frame:{mediaKey:'retired'}}};
  const latest={...sample,gx:16,playback:{autoplay:false,position:8,frame:{mediaKey:'new'}}};
  const itemsRef={current:[latest]};
  const restore=runInNewContext(ts.transpile(source+'\nrestorePlayback;', {target:ts.ScriptTarget.ES2022}),{itemsRef,playbackFields});
  assert.equal(restore([retired])[0].playback,latest.playback);
  itemsRef.current=[];
  assert.deepEqual(restore([retired])[0].playback,{autoplay:true,position:4});
  itemsRef.current=[{...latest,mediaKey:'different'}];
  assert.equal(restore([retired])[0].playback.frame,undefined);
});
