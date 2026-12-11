import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHostedWorkspace } from '../netlify/lib/hosted-workspace.mjs';

const origin='https://styleboard.example';
const password='fixture hosted password';
const path='/.netlify/functions/hosted-workspace';
const env={STYLEBOARD_HOSTED_ORIGIN:origin,STYLEBOARD_HOSTED_WORKSPACE_ID:'expected',STYLEBOARD_HOSTED_SESSION_SECRET:'not-a-live-secret-this-is-just-a-fixture',WRITE_PASSWORD:password};
const card=(id,url='https://images.example/test.jpg',extra={})=>({id,kind:'image',url,gx:0,gy:0,gw:4,gh:2,approved:false,version:'card-version-'+id+'-fixture',...extra});
const workspace=(cards=[])=>({moodboard:{width:3840,height:2160,items:cards},styleboard:{width:3840,height:3840,items:[]}});
const schema=readFileSync(new URL('../docs/sql/hosted-workspace.sql',import.meta.url),'utf8');
function synthetic({seed=true,items=[card('first')],r2}={}){
  const sql=new DatabaseSync(':memory:');sql.exec(schema);
  const put=(id,snapshot)=>sql.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run(id,JSON.stringify(snapshot));
  if(seed)put('expected',workspace(items));put('elsewhere',workspace([card('secret')]));
  const all=[];
  const db={query:async(q,params)=>{all.push(q);return sql.prepare(q).all(...params);}};
  const handler=createHostedWorkspace({env,db,r2});
  const ask=(op,{payload,cookie,key,host=origin,source=origin,more=''}={})=>handler(new Request(host+path+'?op='+op+more,{
    method:payload===undefined?'GET':'POST',headers:{
      ...(payload===undefined?{}:{'content-type':'application/json',origin:source}),
      ...(cookie?{cookie}:{}),...(key?{authorization:'Bearer '+key}:{}),
    },...(payload===undefined?{}:{body:JSON.stringify(payload)}),
  }),{ip:'198.51.100.22'});
  return {sql,all,ask};
}
const cookie=r=>r.headers.get('set-cookie')?.split(';')[0];
const login=async s=>cookie(await s.ask('unlock',{payload:{password}}));

test('no workspace queries before gate or on bad password; scoped HTTPS session and origin enforcement',async()=>{
  const s=synthetic();
  const gated=await s.ask('session');
  assert.deepEqual(await gated.json(),{status:'gate'});
  assert.equal(s.all.length,0);
  assert.equal((await s.ask('workspace')).status,401);
  assert.equal(s.all.length,0);
  const wrong=await s.ask('unlock',{payload:{password:'incorrect'}});
  assert.equal((await wrong.json()).code,'bad_password');assert.equal(cookie(wrong),undefined);
  assert.equal(s.all.some(x=>x.includes('SELECT revision,snapshot')),false);
  const success=await s.ask('unlock',{payload:{password}});
  assert.equal(success.status,200);
  const header=success.headers.get('set-cookie');
  assert.match(header,/__Host-sb-hosted-editor=/);assert.match(header,/Secure; SameSite=Strict/);assert.match(header,/HttpOnly/);
  const state=(await success.json()).workspace;
  assert.equal(state.workspaceId,'expected');assert.equal(state.boards.moodboard.items[0].id,'first');
  assert.equal((await s.ask('workspace',{cookie:cookie(success),host:'https://evil.example'})).status,403);
  assert.equal((await s.ask('save',{cookie:cookie(success),source:'https://evil.example',payload:{}})).status,403);
  assert.equal((await s.ask('workspace',{cookie:cookie(success)+'tampered'})).status,401);
  assert.equal((await (await s.ask('session',{cookie:cookie(success)})).json()).status,'editor');
});
test('unprovisioned workspace fails closed, and manual whole-workspace Save uses revision CAS without touching another workspace',async()=>{
  const missing=synthetic({seed:false});
  const failure=await missing.ask('unlock',{payload:{password}});
  assert.equal(failure.status,503);assert.equal(cookie(failure),undefined);
  const s=synthetic();const session=await login(s);
  const board=workspace([card('first','https://images.example/replaced.jpg')]);board.styleboard.items.push(card('second'));
  assert.equal((await s.ask('save',{cookie:session,payload:{workspaceId:'elsewhere',baseRevision:0,boards:board}})).status,400);
  const done=await s.ask('save',{cookie:session,payload:{baseRevision:0,boards:board}});
  assert.equal(done.status,200);
  const saved=(await done.json()).workspace;
  assert.equal(saved.revision,1);assert.notEqual(saved.boards.moodboard.items[0].version,card('first').version);
  assert.equal((await s.ask('save',{cookie:session,payload:{baseRevision:0,boards:workspace()}})).status,409);
  assert.equal(s.sql.prepare("SELECT revision FROM sb_hosted_workspaces_v1 WHERE id='elsewhere'").get().revision,0);
});
test('review link gate, distinct auth and monotonic safe merge via the real API',async()=>{
  const s=synthetic(),owner=await login(s);
  const issued=await s.ask('publish-review',{cookie:owner,payload:{revision:0,includePrivateMedia:false}});
  assert.equal(issued.status,201);
  const {readKey,revokeKey}=await issued.json();
  assert.equal((await s.ask('review-status',{key:'r_'+readKey.slice(3)})).status,404);
  assert.equal((await s.ask('review-unlock',{key:readKey,payload:{password:'bad'}})).status,401);
  const view=await s.ask('review-read',{key:readKey});
  assert.equal(view.status,200);const item=(await view.json()).boards.moodboard.items[0];
  assert.equal(item.approved,false);
  const approving={approvals:[{board:'moodboard',id:item.id,version:item.version}]};
  const write=await s.ask('review-save',{key:readKey,payload:approving});
  assert.equal((await write.json()).applied,1);
  assert.equal((await (await s.ask('review-save',{key:readKey,payload:approving})).json()).applied,0);
  assert.equal((await s.ask('review-save',{key:readKey,payload:{boards:workspace()}})).status,422);
  assert.equal((await s.ask('workspace',{key:readKey})).status,401);
  const linked=await s.ask('review-unlock',{key:readKey,payload:{password}});
  assert.equal(linked.status,200);
  assert.match(cookie(linked),/__Host-sb-hosted-review=/);
  assert.equal((await s.ask('review-workspace',{cookie:cookie(linked),key:readKey})).status,200);
  assert.equal((await s.ask('workspace',{cookie:cookie(linked)})).status,401);
  assert.equal((await s.ask('revoke-review',{key:revokeKey,payload:{}})).status,204);
  assert.equal((await s.ask('review-save',{key:readKey,payload:approving})).status,404);
  assert.equal((await s.ask('review-edit-save',{cookie:cookie(linked),key:readKey,payload:{baseRevision:1,boards:workspace()}})).status,404);
});
test('private R2 previews only through owner auth or review opt-in, reviewed scope cannot access unrelated objects',async()=>{
  const mediaKey='hosted/expected/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const reads=[];
  const s=synthetic({items:[card('private','',{mediaKey}),card('signed','https://images.example/a?token=never-ech0')],
    r2:{read:async(key,ttl)=>{reads.push([key,ttl]);return 'https://00000000000000000000000000000000.r2.cloudflarestorage.com/private?signature=fixture';}}});
  assert.equal((await s.ask('media',{more:'&board=moodboard&id=private'})).status,401);
  const owner=await login(s);
  const launch=await s.ask('publish-review',{cookie:owner,payload:{revision:0,includePrivateMedia:false}});
  const closed=await launch.json();
  const redacted=await (await s.ask('review-read',{key:closed.readKey})).json();
  assert.equal(redacted.boards.moodboard.items[0].url,'');
  assert.equal(redacted.boards.moodboard.items[1].url,'');
  assert.equal(JSON.stringify(redacted).includes(mediaKey),false);
  assert.deepEqual(reads,[]);
  await s.ask('revoke-review',{key:closed.revokeKey,payload:{}});
  const allowed=await (await s.ask('publish-review',{cookie:owner,payload:{revision:0,includePrivateMedia:true}})).json();
  const shown=await (await s.ask('review-read',{key:allowed.readKey})).json();
  assert.equal(shown.includePrivateMedia,true);
  assert.equal(shown.boards.moodboard.items[0].privateMedia,true);
  assert.match(shown.boards.moodboard.items[0].url,/\.r2\.cloudflarestorage\.com/);
  assert.equal(JSON.stringify(shown).includes(mediaKey),false);
  assert.deepEqual(reads,[[mediaKey,120]]);
});
