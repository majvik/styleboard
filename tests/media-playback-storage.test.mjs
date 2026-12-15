import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { persistPlayback, putPlaybackBlob, MAX_FRAME_BYTES } from '../src/media-playback.ts';
import { buildHostedSave, hostedSaveAcknowledged, makeHostedDraft, hostedBackupReferences } from '../src/hosted-workspace.ts';
import { prepareProjectShare } from '../src/project-share.ts';
import { createHostedWorkspace } from '../netlify/lib/hosted-workspace.mjs';

const image = value => new Blob([value], {type:'image/webp'});
const item = (playback,kind='video') => ({ id:'one',kind,url:'https://demo.example/item',gx:0,gy:0,gw:4,gh:2,approved:false,playback });
const boards = (items=[]) => ({moodboard:{width:3840,height:2160,items},styleboard:{width:3840,height:3840,items:[]}});
const first = workspace => workspace.boards.moodboard.items[0];
const frame = workspace => first(workspace).playback.frame;

test('playback: changed bytes only, stable previous still on unavailable capture, isolated position and bounded metadata',async()=>{
  const rows=new Map();
  const put=async(id,blob)=>{assert.equal(rows.has(id),false);rows.set(id,blob);};
  const a=await persistPlayback('one',undefined,{position:1.5242,autoplay:true,frame:image('one')},put);
  assert.equal(a.position,1.524);
  assert.match(a.frame.url,/^idb:\/\/frame-[a-f0-9]{24}-[a-f0-9]{64}$/);
  assert.equal(await persistPlayback('one',a,{position:1.524,frame:image('one')},put),a);
  assert.equal(await persistPlayback('one',a,{position:NaN,x:-1,y:Infinity,frame:image(new Uint8Array(MAX_FRAME_BYTES+1))},put),a);
  const b=await persistPlayback('one',a,{position:3,frame:null,autoplay:false},put);
  assert.equal(b.frame,a.frame);assert.equal(b.position,3);assert.equal(b.autoplay,false);
  await assert.rejects(persistPlayback('one',b,{frame:image('two')},async()=>{throw Error('quota');}),/quota/);
  assert.equal(b.frame,a.frame);
  const c=await persistPlayback('one',b,{frame:image('two')},put);
  const d=await persistPlayback('different',undefined,{frame:image('two'),x:8.7,y:120.1},put);
  assert.notEqual(c.frame.url,d.frame.url);assert.equal(c.frame.digest,d.frame.digest);
  assert.deepEqual([d.x,d.y],[9,120]);assert.equal(rows.size,3);
  assert.doesNotMatch(JSON.stringify(d),/data:|blob:|base64/);
});

test('playback: bounded per-card IDB history; originals and other cards are not GC targets',async t=>{
  const original=globalThis.IDBKeyRange;
  globalThis.IDBKeyRange={bound:(min,max)=>({min,max})};
  t.after(()=>{if(original)globalThis.IDBKeyRange=original;else delete globalThis.IDBKeyRange;});
  const records=new Map([['original',{id:'original',blob:image('private source')}]]);
  const open=async()=>({close(){},transaction(){
    const tx={objectStore:()=>({
      getAll({min,max}){
        const request={result:[...records.values()].filter(r=>r.id>=min&&r.id<=max)};
        queueMicrotask(()=>{request.onsuccess();tx.oncomplete();});
        return request;
      },
      delete:key=>records.delete(key),put:row=>records.set(row.id,row),
    })};
    return tx;
  }});
  const put=(id,blob)=>putPlaybackBlob(open,'assets',id,blob);
  const site=await persistPlayback('site',undefined,{frame:image('site')},put);
  let current;
  for(let n=0;n<12;n++)current=await persistPlayback('movie',current,{frame:image(String(n))},put);
  assert.equal(records.size,5);
  assert.ok(records.has('original'));assert.ok(records.has(site.frame.url.slice(6)));
  assert.equal(await records.get(current.frame.url.slice(6)).blob.text(),'11');
});

function fixture(t) {
  const sql=new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('../docs/sql/hosted-workspace.sql',import.meta.url),'utf8'));
  sql.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run('w',JSON.stringify(boards()));
  const objects=new Map(),deleted=[],reads=[];
  const origin='https://owner.example';
  const env={STYLEBOARD_HOSTED_ORIGIN:origin,STYLEBOARD_HOSTED_WORKSPACE_ID:'w',
    STYLEBOARD_HOSTED_SESSION_SECRET:'storage-tests-only-never-a-real-token',WRITE_PASSWORD:'test-only'};
  const r2={
    write(key,type,bytes){objects.set(key,{type,bytes});return 'https://private.example/put';},
    head:key=>objects.get(key),
    read(key){reads.push(key);return 'https://private.example/owner-only';},
    retireFrames(keys){deleted.push(...keys);for(const key of keys)objects.delete(key);},
  };
  const db={query:async(q,p)=>sql.prepare(q).all(...p)};
  const handler=createHostedWorkspace({env,db,r2});
  const ask=(op,cookie,payload,token)=>handler(new Request(origin+'/.netlify/functions/hosted-workspace?op='+op,{
    method:payload?'POST':'GET',headers:{origin,'content-type':'application/json',...(cookie?{cookie}:{}),
      ...(token?{authorization:'Bearer '+token}:{})},...(payload?{body:JSON.stringify(payload)}:{}),
  }),{ip:'198.51.100.11'});
  const login=async()=> (await ask('unlock',null,{password:env.WRITE_PASSWORD})).headers.get('set-cookie').split(';')[0];
  return {r2,db,sql,objects,deleted,reads,ask,login};
}

test('playback: owner Save → reload → update, stale-key race and retries, no preview in Review, backup or project sharing',async t=>{
  const s=fixture(t),cookie=await s.login();
  const blobs=new Map(),cache=new Map();
  const put=async(id,blob)=>blobs.set(id,blob);
  const stage=async(blob,frameDigest)=>{
    const res=await s.ask('upload',cookie,{type:blob.type,bytes:blob.size,frameDigest});
    assert.equal(res.status,200);return (await res.json()).mediaKey;
  };
  const initial=await persistPlayback('one',undefined,{frame:image('a'),autoplay:true,x:9,y:11},put);
  const raw=boards([item(initial,'site')]);
  const send=()=>buildHostedSave(raw,id=>blobs.get(id),stage,cache);
  const payload=await send();
  assert.deepEqual(await send(),payload);assert.equal(s.objects.size,1);
  assert.doesNotMatch(JSON.stringify(payload),/idb:|https:\/\/private|blob:|base64/);
  const save=(baseRevision,boards)=>s.ask('save',cookie,{baseRevision,boards});
  const result=await save(0,payload);
  assert.equal(result.status,200);
  const saved=(await result.json()).workspace;
  assert.ok(hostedSaveAcknowledged(saved,'w',0,payload));
  const damaged=structuredClone(saved);delete first(damaged).playback;
  assert.equal(hostedSaveAcknowledged(damaged,'w',0,payload),false);
  const opened=(await (await s.ask('workspace',cookie)).json()).workspace;
  assert.deepEqual([first(opened).playback.autoplay,first(opened).playback.x,first(opened).playback.y],[true,9,11]);
  const old=frame(opened);
  assert.equal(old.mediaKey,frame(saved).mediaKey);
  assert.match(old.url,/^\/\.netlify\/functions\/hosted-workspace\?op=media&/);
  const op=old.url.split('?op=')[1];
  assert.equal((await s.ask(op)).status,401);
  assert.equal((await s.ask(op,cookie)).status,302);assert.deepEqual(s.reads,[old.mediaKey]);
  const review=await (await s.ask('publish-review',cookie,{includePrivateMedia:true,revision:1})).json();
  const reviewData=await s.ask('review-read',null,null,review.readKey);
  assert.equal(reviewData.status,200);assert.doesNotMatch(await reviewData.text(),/playback|frames\/|mediaKey|owner-only/);
  assert.equal((await s.ask(op,null,null,review.readKey)).status,401);
  const backup=hostedBackupReferences(opened.boards.moodboard.items);
  assert.doesNotMatch(JSON.stringify(backup),/frames\/|mediaKey|\.netlify\/functions/);
  assert.equal(backup[0].playback.y,11);
  const share=prepareProjectShare('Project',[{name:'Workspace',boards:opened.boards}],16);
  assert.doesNotMatch(JSON.stringify(share),/playback|frames\/|mediaKey/);
  const memory=new Map(),data={getItem:k=>memory.get(k)??null,setItem:(k,v)=>memory.set(k,v),removeItem:k=>memory.delete(k)};
  const draft=makeHostedDraft(data,{workspace:opened});
  const dirty=structuredClone(first(opened));dirty.playback.frame.url='https://private.example/secret-signed';dirty.gx=1;
  draft.storage.setItem('styleboard:moodboard',JSON.stringify([dirty]));
  assert.doesNotMatch(JSON.stringify([...memory]),/secret-signed|\.netlify\/functions/);
  const recovered=makeHostedDraft(data,{workspace:opened});
  assert.equal(JSON.parse(recovered.storage.getItem('styleboard:moodboard'))[0].playback.frame.url,old.url);
  const next=await persistPlayback('one',initial,{frame:image('b'),y:44},put);
  const nextBoards=boards([item(next,'site')]);
  const evicted=await buildHostedSave(nextBoards,async()=>null,stage,new Map(),opened);
  assert.equal(evicted.moodboard.items[0].playback.frame.mediaKey,old.mediaKey);
  const prepared=await buildHostedSave(nextBoards,id=>blobs.get(id),stage,cache,opened);
  assert.equal((await save(0,prepared)).status,409);assert.deepEqual(s.deleted,[]);
  const updated=await save(1,prepared);
  assert.equal(updated.status,200);assert.deepEqual(s.deleted,[old.mediaKey]);
  assert.equal((await s.ask(op,cookie)).status,404);
  const latest=(await updated.json()).workspace;
  assert.equal((await save(2,payload)).status,409);
  const undo=await buildHostedSave(opened.boards,async()=>null,stage,cache,latest);
  assert.equal(undo.moodboard.items[0].playback.frame.mediaKey,frame(latest).mediaKey);
  s.r2.retireFrames=()=>{throw Error('offline');};
  assert.equal((await save(2,boards())).status,200);
});

test('playback: validate MIME, bytes, original/preview separation and workspace scope independently on upload and Save',async t=>{
  const s=fixture(t),cookie=await s.login();
  const digest='a'.repeat(64),body={frameDigest:digest,type:'image/webp',bytes:12};
  for(const entry of [{...body,type:'video/mp4'},{...body,bytes:MAX_FRAME_BYTES+1},{...body,frameDigest:'garbage'}])
    assert.equal((await s.ask('upload',cookie,entry)).status,400);
  const {mediaKey}=await (await s.ask('upload',cookie,body)).json();
  const save=card=>s.ask('save',cookie,{baseRevision:0,boards:boards([card])});
  const sample=item({frame:{url:'',mediaKey,digest}});
  const bad=[mediaKey.replace('hosted/w/','hosted/other/'),'hosted/w/'+crypto.randomUUID()];
  for(const key of bad)assert.equal((await save(item({frame:{url:'',mediaKey:key,digest}}))).status,400);
  assert.equal((await save({...sample,mediaKey})).status,400);
  assert.equal((await save(item({frame:{url:'https://private.example',mediaKey,digest}}))).status,400);
  s.objects.set(mediaKey,{type:'video/mp4',bytes:50});
  assert.equal((await save(sample)).status,400);
  s.objects.set(mediaKey,{type:'image/webp',bytes:MAX_FRAME_BYTES+1});
  assert.equal((await save(sample)).status,400);assert.deepEqual(s.deleted,[]);
});
