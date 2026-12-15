import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { crc32 } from 'node:zlib';
import { createHostedWorkspace } from '../netlify/lib/hosted-workspace.mjs';
import { collectStyleboardExport, styleboardArchiveEntries } from '../src/design-export.ts';
import { makeHostedOriginalResolver } from '../src/hosted-export-originals.ts';
import { makeExportZip } from '../src/export-zip.ts';

const ORIGIN='https://fixture.example';
const ACCOUNT='a'.repeat(32);
const BUCKET='private-fixture';
const R2='https://'+ACCOUNT+'.r2.cloudflarestorage.com/'+BUCKET+'/';
const API='/.netlify/functions/hosted-workspace';
const SIGN='c'.repeat(64);
const PASSWORD='offline fixture password only';
const env={STYLEBOARD_HOSTED_ORIGIN:ORIGIN,STYLEBOARD_HOSTED_WORKSPACE_ID:'editor',STYLEBOARD_HOSTED_SESSION_SECRET:'fixture key; only used in memory and never deployed',WRITE_PASSWORD:PASSWORD,CLOUDFLARE_ACCOUNT_ID:ACCOUNT,STYLEBOARD_HOSTED_R2_BUCKET:BUCKET};
const GIF=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+ymQAAAAASUVORK5CYII=', 'base64');
const card=(id,fields={})=>({id,kind:'image',url:'',gx:0,gy:0,gw:4,gh:3,approved:true,version:'immutable-'+id+'-fixture',...fields});
const key=(workspace,letter)=>'hosted/'+workspace+'/'+letter.repeat(8)+'-'+letter.repeat(4)+'-'+letter.repeat(4)+'-'+letter.repeat(4)+'-'+letter.repeat(12);
const signed=object=>R2+object+'?X-Amz-Expires=120&X-Amz-Signature='+SIGN;
const workspace=(style,mood=[])=>({styleboard:{width:3840,height:3840,items:style},moodboard:{width:3840,height:2160,items:mood}});
const schema=readFileSync(new URL('../docs/sql/hosted-workspace.sql',import.meta.url),'utf8');

async function setup(t,items=[card('original',{mediaKey:key('editor','b')})],options={}) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(schema);
  const moods=[card('not-style',{mediaKey:key('editor','f')})];
  db.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run('editor',JSON.stringify(workspace(items,moods)));
  db.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run('unassigned',JSON.stringify(workspace([card('other',{mediaKey:key('unassigned','a')})])));
  const reads=[];
  const run=createHostedWorkspace({env,db:{query:async(str,args)=>db.prepare(str).all(...args)},r2:{
    async read(source,seconds){reads.push({source,seconds});return options.read?.(source,db)??signed(source);}
  }});
  const ask=(op,scope='editor',payload,headers={})=>run(new Request(ORIGIN+API+'?op='+op+(scope?'&workspace='+scope:''),{
    method:payload===undefined?'GET':'POST',headers:{...payload && {origin:ORIGIN,'content-type':'application/json'},...headers},body:payload===undefined?undefined:JSON.stringify(payload),
  }),{ip:'198.51.100.81'});
  const login=await ask('unlock',null,{password:PASSWORD});
  const cookie=login.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  return {db,ask,owner:{cookie},reads};
}
const requestCards=(...cards)=>({cards:cards.map(({id,version})=>({id,version}))});

test('owner export grant only signs its current Approved Styleboard occurrence and never signs a non-editor request',async t=>{
  const original=card('original',{mediaKey:key('editor','b')});
  const notApproved=card('draft',{approved:false,mediaKey:key('editor','e')});
  const fakePath=card('not-local',{url:'https://public.example/file.gif'});
  const s=await setup(t,[original,notApproved,fakePath]);
  const review=await s.ask('publish-review','editor',{includePrivateMedia:false,revision:0},s.owner);
  assert.equal(review.status,201);
  const {readKey}=await review.json();
  const ref=requestCards(original);
  assert.equal((await s.ask('export-originals','editor',ref)).status,401);
  assert.equal((await s.ask('export-originals','editor',ref,{authorization:'Bearer '+readKey})).status,401);
  assert.equal((await s.ask('export-originals','editor',ref,{...s.owner,authorization:'Bearer '+readKey})).status,403);
  assert.equal((await s.ask('export-originals','editor',ref,{...s.owner,origin:'https://different.example'})).status,403);
  assert.equal((await s.ask('export-originals','editor',undefined,s.owner)).status,405);
  assert.equal((await s.ask('export-originals','unassigned',ref,s.owner)).ok,false);
  assert.equal((await s.ask('export-originals',null,ref,s.owner)).status,400);
  assert.equal((await s.ask('export-originals','editor',{cards:[{...ref.cards[0],url:'https://unused.example/a'}]},s.owner)).status,400);
  assert.deepEqual(s.reads,[]);
  const grant=await s.ask('export-originals','editor',requestCards(original,notApproved,fakePath,card('not-style'),card('missing')),s.owner);
  assert.equal(grant.status,200);
  assert.match(grant.headers.get('cache-control'),/private, no-store/);
  assert.equal(grant.headers.get('referrer-policy'),'no-referrer');
  assert.equal(grant.headers.has('set-cookie'),false);
  assert.deepEqual(await grant.json(),{originals:[{...ref.cards[0],url:signed(original.mediaKey)}]});
  assert.deepEqual(s.reads,[{source:original.mediaKey,seconds:120}]);
  const stale=await s.ask('export-originals','editor',requestCards({...original,version:'earlier-immutable-occurrence'}),s.owner);
  assert.deepEqual(await stale.json(),{originals:[]});
  assert.equal(s.reads.length,1);
});

test('a changed or malformed signed result is not released',async t=>{
  const original=card('original',{mediaKey:key('editor','b')});
  const invalid=card('invalid',{mediaKey:key('editor','e')});
  const s=await setup(t,[original,invalid],{read:(source,db)=>{
    if(source!==original.mediaKey)return signed(key('editor','d'));
    db.prepare('UPDATE sb_hosted_workspaces_v1 SET snapshot=?,revision=1 WHERE id=?')
      .run(JSON.stringify(workspace([{...original,approved:false},invalid])),'editor');
    return signed(source);
  }});
  const response=await s.ask('export-originals','editor',requestCards(original,invalid),s.owner);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{originals:[]});
});

async function extract(blob) {
  const b=Buffer.from(await blob.arrayBuffer()), result=new Map();
  const end=b.length-22;
  assert.equal(b.readUInt32LE(end),0x06054b50);
  let cursor=b.readUInt32LE(end+16);
  for(let i=0;i<b.readUInt16LE(end+10);i++){
    assert.equal(b.readUInt32LE(cursor),0x02014b50);
    assert.equal(b.readUInt16LE(cursor+10),0);
    const name=b.toString('utf8',cursor+46,cursor+46+b.readUInt16LE(cursor+28)), local=b.readUInt32LE(cursor+42);
    assert.equal(b.readUInt32LE(local),0x04034b50);
    const start=local+30+b.readUInt16LE(local+26)+b.readUInt16LE(local+28);
    const contents=b.subarray(start,start+b.readUInt32LE(cursor+24));
    assert.equal(crc32(contents),b.readUInt32LE(cursor+16));
    result.set(name,contents);
    cursor+=46+b.readUInt16LE(cursor+28)+b.readUInt16LE(cursor+30)+b.readUInt16LE(cursor+32);
  }
  assert.equal(cursor,end);
  return result;
}

test('end-to-end approved hosted original bytes, separate AI previews, missing CORS and optional links in extracted ZIPs',async t=>{
  const original=card('original',{mediaKey:key('editor','b')});
  const missing=card('missing',{mediaKey:key('editor','d'),gx:4});
  const excluded=card('draft',{approved:false,mediaKey:key('editor','e')});
  const privateLink=card('private-url',{kind:'site',url:signed(original.mediaKey),gx:8});
  const publicLink=card('website',{kind:'site',url:'https://public.example/reference?token=remove-me',gx:12});
  const local=card('local',{url:'idb://local',gx:16});
  const s=await setup(t,[original,missing,excluded]);
  const items=[original,missing,excluded,privateLink,publicLink,local];
  const calls=[];
  const mockFetch=async(url,options)=>{
    calls.push(url);
    if(url.startsWith(API)){
      assert.ok(url.endsWith('op=export-originals&workspace=editor'));
      assert.equal(options.mode,'same-origin');
      assert.equal(options.credentials,'same-origin'); assert.equal(options.redirect,'error');
      assert.equal(options.headers.Authorization,undefined);
      assert.deepEqual(JSON.parse(options.body),requestCards(original,missing));
      return s.ask('export-originals','editor',JSON.parse(options.body),s.owner);
    }
    assert.ok(options.signal);assert.equal(options.credentials,'omit');assert.equal(options.mode,'cors');
    assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
    if(url===signed(missing.mediaKey))throw new TypeError('Synthetic CORS rejection');
    assert.equal(url,signed(original.mediaKey));
    return new Response(GIF,{headers:{'content-type':'image/gif'}});
  };
  const bundled=await collectStyleboardExport('styleboard',items,{
    resolveHostedOriginal:makeHostedOriginalResolver('editor',items,mockFetch),
    resolveLocalBlob:async()=>new Blob([PNG]),
    fetchImpl:assert.fail,
  });
  assert.equal(calls.length,3);
  assert.equal(bundled.missing,2);assert.equal(bundled.missingHosted,2);
  assert.deepEqual(bundled.previewEntries.map(x=>x.path),['media/005-image.png']);
  const files=await extract(await makeExportZip(styleboardArchiveEntries(bundled.entries)));
  assert.deepEqual([...files.keys()],['media/001-image.gif','media/005-image.png','links.md']);
  assert.deepEqual(files.get('media/001-image.gif'),GIF);
  assert.deepEqual(files.get('media/005-image.png'),PNG);
  assert.match(files.get('links.md').toString(),/https:\/\/public\.example\/reference>/);
  assert.doesNotMatch(files.get('links.md').toString(),/remove-me|cloudflarestorage|X-Amz|hosted\/editor/);
  const withDesign=await extract(await makeExportZip(styleboardArchiveEntries(bundled.entries,'# Visual language')));
  assert.equal(withDesign.get('design.md').toString(),'# Visual language');
  assert.deepEqual(withDesign.get('media/001-image.gif'),GIF);
  const invalidLocal=card('legacy-malformed',{url:null});
  const noOwner=await collectStyleboardExport('styleboard',[original,privateLink,invalidLocal],{fetchImpl:assert.fail});
  assert.deepEqual(noOwner.entries,[]);assert.equal(noOwner.missing,3);
});

test('trusted originals stream budget and scope mismatches never use the generic downloader',async()=>{
  const original=card('original',{mediaKey:key('editor','b')});
  const response=async(_,options)=>options.method==='POST'
    ? Response.json({originals:[{id:original.id,version:original.version,url:signed(original.mediaKey)}]})
    : new Response(GIF,{headers:{'content-type':'image/gif','content-length':String(GIF.length)}});
  const huge=await collectStyleboardExport('styleboard',[original],{
    resolveHostedOriginal:makeHostedOriginalResolver('editor',[original],response),
    limits:{fileBytes:10},fetchImpl:assert.fail,
  });
  assert.equal(huge.missingHosted,1);assert.deepEqual(huge.entries,[]);
  let calls=0;
  const wrong=makeHostedOriginalResolver('editor',[original],async()=>{calls++;return Response.json({
    originals:[{id:original.id,version:original.version,url:signed(key('editor','d'))}]
  });});
  const mismatch=await collectStyleboardExport('styleboard',[original],{resolveHostedOriginal:wrong,fetchImpl:assert.fail});
  assert.equal(calls,1);assert.deepEqual(mismatch.entries,[]);
});
