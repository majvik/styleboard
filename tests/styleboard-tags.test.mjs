import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanTags,tagEligible,readTags,writeTags,tagStorage,tagGroups,sameTagSource,tagRequest,tagBatch} from '../src/styleboard-tags.ts';

const card={id:'a',kind:'image',url:'idb://unique-id',approved:false};
const remote={...card,id:'b',url:'https://images.example.com/art.jpg'};
const jpeg = new Blob([Uint8Array.of(255,216,255,1,2,3,4)],{type:'image/jpeg'});
const thumbnail = 'data:image/jpeg;base64,/9j/AAAA';
const {signal}=new AbortController();

test('tags do not inherit approval filtering, and never send private, restricted, signed or non-image references', async()=>{
  assert.equal(tagEligible(card,false),true);
  assert.equal(tagEligible(remote,true),true);
  for(const item of [card,{...card,url:'data:image/jpeg;base64,/9j/'},{...remote,kind:'video'},{...remote,kind:'site'},
    {...remote,mediaKey:'hosted/asset'},{...remote,url:'https://a.r2.cloudflarestorage.com/img.jpg'},
    {...remote,url:remote.url+'?token=redacted'},{...remote,url:'https://example.test/token/foo'},{...remote,url:'http://localhost:5173'}]) {
    assert.equal(tagEligible(item,true),false);
    await assert.rejects(tagBatch([item],true,async()=>jpeg,signal));
  }
});

test('tag cache isolates scopes and content, not geometry; no source URL/id or signed query persisted',async()=>{
  const privateCard={...remote,id:'private-id',url:remote.url+'?tok=secret',version:'ver-1',mediaKey:'hosted/key'};
  const one=await tagStorage('owner', [privateCard,card]);
  const raw=writeTags(new Map([[privateCard.id,['Warm']],[card.id,['Cool']]]),one.identities);
  assert.doesNotMatch(raw+one.key,/secret|unique-id|private-id|https:|hosted|owner|ver-1/);
  const read=async (scope,c) => readTags(raw,(await tagStorage(scope,[c])).identities);
  assert.equal((await read('review',privateCard)).size,0);
  assert.equal((await read('owner',{...privateCard,version:'ver-2'})).size,0);
  assert.equal((await read('owner',{...privateCard,mediaKey:'hosted/other'})).size,0);
  assert.equal((await read('owner',{...card,url:'idb://other'})).size,0);
  assert.equal((await read('owner',{...privateCard,url:remote.url+'?tok=fresh',gx:50})).size,1);
  assert.equal(sameTagSource(card,{...card,gx:100}),true);
  assert.equal(sameTagSource(card,{...card,url:'idb://changed'}),false);
  assert.equal(readTags('{broken',one.identities).size,0);
});

test('tag values validate, case-fold and group overlapping manual and generated labels',()=>{
  assert.deepEqual(cleanTags(['Cool','cool','  Art   Deco ','Архитектура']),['cool','Art Deco','Архитектура']);
  for (const bad of ['All','https://site.test','<script>','x'.repeat(25),'sk-or-example']) assert.equal(cleanTags([bad]),undefined);
  const groups=tagGroups(new Map([['a',['Warm','Playful']],['b',['warm']]]));
  assert.deepEqual([...groups.get('warm').ids],['a','b']);
  assert.deepEqual([...groups.get('playful').ids],['a']);
});

test('failed reads keep sparse IDs, tag only successful thumbnails, no original, URL or media key on wire', async()=>{
  const cards=[card,{...card,id:'other',url:'idb://missing'},{...card,id:'b',url:'idb://third'}];
  const result=await tagBatch(cards,false,async url=>url.endsWith('missing')?null:jpeg,signal,async (s,previews)=>{
    return tagRequest(s,previews,async (url,options)=>{
      assert.equal(url,'/api?op=design-tags');
      assert.equal(options.credentials,'same-origin');
      assert.equal(options.redirect,'error');
      assert.equal(options.method,'POST');
      const body=JSON.parse(options.body);
      assert.equal(body.consent,true);
      assert.doesNotMatch(options.body,/unique-id|missing|third|idb:|mediaKey|approved/);
      assert.deepEqual(body.previews.map(p=>p.id),['R001','R003']);
      return Response.json({state:'generated',tags:{R001:['Warm'],R003:['Cool']}});
    });
  },async entries=>({previews:entries.map(({path})=>({id:'R'+path.slice(6,9),path,data:thumbnail}))}));
  assert.deepEqual([...result.rows],[['a',['Warm']],['b',['Cool']]]);
  let called=false;
  assert.equal((await tagBatch([card],false,async()=>null,signal,async()=>{called=true;})).state,'skipped');
  assert.equal(called,false);
  await assert.rejects(tagBatch(Array(25).fill(card),false,async()=>jpeg,signal));
  await assert.rejects(tagBatch([card],false,async()=>jpeg,AbortSignal.abort()));
});

test('permanently removing a local workspace removes only its own cached tags', async()=>{
  const {recordProjectAction,projectStorageKey,WORKSPACE_TAGS_KEY}=await import('../src/projects.ts');
  const id='p-'+'1'.repeat(24);
  const files=new Map();
  const storage={getItem:k=>files.get(k)??null,setItem:(k,v)=>files.set(k,v),removeItem:k=>files.delete(k)};
  recordProjectAction(storage,{kind:'new-workspace',id,name:'Tags test',at:10,projectId:null});
  const data=await tagStorage('scope',[card],id);
  assert.equal(data.key,projectStorageKey(id,WORKSPACE_TAGS_KEY));
  storage.setItem(data.key,'private');
  storage.setItem(WORKSPACE_TAGS_KEY,'other');
  recordProjectAction(storage,{kind:'delete-workspace',id});
  assert.equal(storage.getItem(data.key),null);
  assert.equal(storage.getItem(WORKSPACE_TAGS_KEY),'other');
});
