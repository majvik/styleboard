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
function synthetic({seed=true,items=[card('first')],r2,now}={}){
  const sql=new DatabaseSync(':memory:');sql.exec(schema);
  const put=(id,snapshot)=>sql.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run(id,JSON.stringify(snapshot));
  if(seed)put('expected',workspace(items));put('elsewhere',workspace([card('secret')]));
  const all=[];
  const db={query:async(q,params)=>{all.push(q);return sql.prepare(q).all(...params);}};
  const handler=createHostedWorkspace({env,db,r2,now});
  const ask=(op,{payload,cookie,key,host=origin,source=origin,more='',header={}}={})=>handler(new Request(host+path+'?op='+op+more,{
    method:payload===undefined?'GET':'POST',headers:{
      ...(payload===undefined?{}:{'content-type':'application/json',origin:source}),
      ...(cookie?{cookie}:{}),...(key?{authorization:'Bearer '+key}:{}),...header,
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
  assert.equal(gated.headers.get('netlify-cdn-cache-control'),'no-store');
  assert.match(gated.headers.get('cache-control'),/private, no-store/);
  assert.equal(gated.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.equal((await s.ask('session',{header:{'sec-fetch-site':'cross-site'}})).status,403);
  assert.equal((await s.ask('session',{header:{origin:'https://other.example'}})).status,403);
  const notJSON=await s.ask('unlock',{payload:{password},header:{'content-type':'text/plain'}});
  assert.equal(notJSON.status,400);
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
  assert.match(cookie(linked),/__Host-sb-hosted-editor=/);
  assert.deepEqual(await linked.json(),{scope:'editor',workspaceId:'expected'});
  assert.equal((await s.ask('review-workspace',{cookie:cookie(linked),key:readKey})).status,200);
  assert.equal((await s.ask('workspace',{cookie:cookie(linked)})).status,200);
  assert.equal((await s.ask('revoke-review',{key:revokeKey,payload:{}})).status,204);
  assert.equal((await s.ask('review-save',{key:readKey,payload:approving})).status,404);
  assert.equal((await s.ask('review-edit-save',{cookie:cookie(linked),key:readKey,payload:{baseRevision:1,boards:workspace()}})).status,404);
});
test('private R2 previews only through owner auth or review opt-in, reviewed scope cannot access unrelated objects',async()=>{
  const mediaKey='hosted/expected/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  const reads=[];
  const s=synthetic({items:[card('private','',{mediaKey}),card('signed','https://images.example/a?token=never-ech0'),
      card('opaque','https://images.example/a/'+('b'.repeat(56))+'/preview.png'),card('explicit','https://images.example/token=not-public/c.jpg')],
    r2:{read:async(key,ttl)=>{reads.push([key,ttl]);return 'https://00000000000000000000000000000000.r2.cloudflarestorage.com/private?signature=fixture';}}});
  assert.equal((await s.ask('media',{more:'&board=moodboard&id=private'})).status,401);
  const owner=await login(s);
  const launch=await s.ask('publish-review',{cookie:owner,payload:{revision:0,includePrivateMedia:false}});
  const closed=await launch.json();
  const redacted=await (await s.ask('review-read',{key:closed.readKey})).json();
  assert.equal(redacted.boards.moodboard.items[0].url,'');
  assert.deepEqual(redacted.boards.moodboard.items.map(item=>item.url),['','','','']);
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

const catalog = async (s,owner) => {
  const response=await s.ask('owner-catalog',{cookie:owner});
  assert.equal(response.status,200);
  return response.json();
};
const command = async (s,owner,payload) => {
  const result=await s.ask('project-action',{cookie:owner,payload});
  assert.equal(result.status,200,JSON.stringify(payload));
  return result.json();
};
const child = async (s,owner,projectId=null,name='Design') =>
  (await command(s,owner,{kind:'new-workspace',name,projectId})).workspaceId;
const project = async (s,owner) =>
  (await command(s,owner,{kind:'new-project',name:'Folder'})).catalog.projects.at(-1).id;
const query = id => '&workspace='+encodeURIComponent(id);
const issue = async (s,owner,id,revision=0,includePrivateMedia=false) => {
  const response=await s.ask('publish-review',{cookie:owner,more:query(id),payload:{revision,includePrivateMedia}});
  assert.equal(response.status,201);
  return response.json();
};
const get = async (s,owner,id) => {
  const response=await s.ask('workspace',{cookie:owner,more:query(id)});
  assert.equal(response.status,200);
  return (await response.json()).workspace;
};

test('catalog migration is additive and idempotent for preexisting D1 rows, including a non-default anchor id',async t=>{
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  const migration=readFileSync(new URL('../docs/sql/hosted-catalog.sql',import.meta.url),'utf8');
  assert.ok(schema.endsWith(migration));
  sql.exec(schema.slice(0,-migration.length));
  for (const id of ['expected','elsewhere']) sql.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,3,?,?)')
    .run(id,JSON.stringify(workspace([card(id)])),1700000000);
  const old=sql.prepare('SELECT * FROM sb_hosted_workspaces_v1 ORDER BY id').all();
  sql.exec(migration);sql.exec(migration);
  assert.deepEqual(sql.prepare('SELECT * FROM sb_hosted_workspaces_v1 ORDER BY id').all(),old);
  const handler=createHostedWorkspace({env,db:{query:async (q,p)=>sql.prepare(q).all(...p)}});
  const auth=await handler(new Request(origin+path+'?op=unlock',{method:'POST',headers:{origin,'content-type':'application/json'},
    body:JSON.stringify({password})}),{ip:'198.51.100.22'});
  const data=await (await handler(new Request(origin+path+'?op=owner-catalog',{headers:{cookie:cookie(auth)}}))).json();
  assert.equal(data.anchorId,'expected');
  assert.deepEqual(data.catalog.workspaces.map(x=>[x.id,x.editedAt]),[['expected',1700000000000]]);
  assert.equal(data.catalog.projects.length,1);
});

test('owner project actions persist and remain instance-bound; removing a folder never deletes its workspaces',async t=>{
  const s=synthetic();t.after(()=>s.sql.close());
  assert.equal((await s.ask('owner-catalog')).status,401);
  assert.equal((await s.ask('project-action',{payload:{kind:'new-project',name:'Demo'}})).status,401);
  assert.equal(s.all.length,0);
  const owner=await login(s);
  const root=await catalog(s,owner);
  assert.deepEqual(root.catalog.workspaces.map(w=>w.id),['expected']);
  assert.equal(root.catalog.workspaces[0].editedAt,null);
  const folder=await project(s,owner);
  assert.match(folder,/^f-[a-f0-9]{24}$/);
  const id=await child(s,owner,folder);
  assert.match(id,/^p-[a-f0-9]{24}$/);
  assert.deepEqual((await get(s,owner,id)).boards,workspace());
  await command(s,owner,{kind:'rename-project',name:'New name',id:folder});
  await command(s,owner,{kind:'pin-project',id:folder});
  await command(s,owner,{kind:'rename-workspace',name:'New workspace name',id});
  await command(s,owner,{kind:'pin-workspace',id});
  const current=(await catalog(s,owner)).catalog;
  assert.deepEqual(current.projects.at(-1),{id:folder,pinned:true,name:'New name'});
  const record=current.workspaces.find(w=>w.id===id);
  assert.equal(record.pinned,true);assert.equal(record.name,'New workspace name');
  assert.equal(record.editedAt,null);assert.equal(record.projectId,folder);
  await command(s,owner,{kind:'move-workspace',id,projectId:null});
  await command(s,owner,{kind:'move-workspace',id,projectId:folder});
  await command(s,owner,{kind:'archive-project-workspaces',id:folder});
  assert.equal((await s.ask('workspace',{cookie:owner,more:query(id)})).status,404);
  await command(s,owner,{kind:'restore-workspace',id});
  await command(s,owner,{kind:'remove-project',id:folder});
  await command(s,owner,{kind:'remove-project',id:'f-shared'});
  s.sql.exec(schema);
  const after=(await catalog(s,owner)).catalog;
  assert.equal(after.projects.length,0);
  assert.equal(after.workspaces.length,2);
  assert.ok(after.workspaces.every(w=>w.projectId===null));
  for(const payload of [{kind:'archive-workspace',id:'expected'},{kind:'delete-workspace',id:'expected',name:'Shared workspace',revision:0},
    {kind:'rename-workspace',id:'elsewhere',name:'unavailable'},{kind:'new-workspace',projectId:folder,name:'unavailable'}])
    assert.equal((await s.ask('project-action',{cookie:owner,payload})).status,409);
  for (const payload of [{kind:'new-workspace',id:'elsewhere',name:'x'},{kind:'new-project',name:' '},{kind:'edit',id}])
    assert.equal((await s.ask('project-action',{cookie:owner,payload})).status,400);
  assert.equal((await s.ask('workspace',{cookie:owner,more:query('elsewhere')})).status,404);
  assert.equal((await s.ask('save',{cookie:owner,more:query('elsewhere'),payload:{baseRevision:0,boards:workspace()}})).status,404);
  assert.equal((await s.ask('publish-review',{cookie:owner,more:query('elsewhere'),payload:{revision:0,includePrivateMedia:false}})).status,404);
  const remove={kind:'delete-workspace',id,name:'New workspace name',revision:0};
  assert.equal((await s.ask('project-action',{cookie:owner,payload:{kind:'delete-workspace',id,revision:0}})).status,400);
  assert.equal((await s.ask('project-action',{cookie:owner,payload:{...remove,revision:99}})).status,409);
  await command(s,owner,{kind:'rename-workspace',id,name:'Renamed since confirmation'});
  assert.equal((await s.ask('project-action',{cookie:owner,payload:remove})).status,409);
  await command(s,owner,{...remove,name:'Renamed since confirmation'});
  assert.equal(s.sql.prepare('SELECT 1 FROM sb_hosted_workspaces_v1 WHERE id=?').get(id),undefined);
  assert.equal((await catalog(s,owner)).catalog.workspaces.length,1);
});

test('workspace review omits siblings, upgrade authenticates the instance, owner Stop share revokes only the target',async t=>{
  const s=synthetic();t.after(()=>s.sql.close());
  const owner=await login(s), id=await child(s,owner), other=await child(s,owner);
  const saved=await s.ask('save',{cookie:owner,more:query(id),payload:{baseRevision:0,boards:workspace([card('shared-card')])}});
  assert.equal(saved.status,200);
  const before=(await catalog(s,owner)).catalog.workspaces.find(w=>w.id===id).editedAt;
  assert.ok(before>1_600_000_000_000);
  const link=await issue(s,owner,id,1), sibling=await issue(s,owner,other);
  const list=await catalog(s,owner);
  const shown=list.catalog.workspaces.find(w=>w.id===id);
  assert.equal(shown.shareActive,true);assert.equal(shown.shareExpiresAt,Date.parse(link.expiresAt));
  assert.equal(list.catalog.workspaces.find(w=>w.id==='expected').shareActive,false);
  assert.ok(!JSON.stringify(list).includes(link.readKey));
  assert.ok(!JSON.stringify(list).includes(link.revokeKey));
  const key=link.readKey;
  const noResume=await s.ask('review-unlock',{key,payload:{password:''}});
  assert.equal(noResume.status,401);assert.equal(cookie(noResume),undefined);
  const loginCount=()=>s.sql.prepare('SELECT SUM(attempts) AS attempts FROM sb_hosted_login_rate_v1').get().attempts;
  const beforeResume=loginCount();
  const resumed=await s.ask('review-unlock',{key,cookie:owner,payload:{password:''}});
  assert.equal(resumed.status,200);assert.equal(cookie(resumed),undefined);
  assert.deepEqual(await resumed.json(),{scope:'editor',workspaceId:id});assert.equal(loginCount(),beforeResume);
  const no=await s.ask('review-unlock',{key,payload:{password:'wrong'}});
  assert.equal(no.status,401);assert.equal(cookie(no),undefined);
  assert.equal((await s.ask('owner-catalog',{key})).status,401);
  const view=await (await s.ask('review-read',{key,more:query(other)})).json();
  assert.equal(view.workspaceId,id);
  assert.ok(!JSON.stringify(view).includes(other));
  assert.deepEqual(view.boards.moodboard.items.map(x=>x.id),['shared-card']);
  const c=view.boards.moodboard.items[0];
  const payload={approvals:[{board:'moodboard',id:c.id,version:c.version}]};
  const approve=await s.ask('review-save',{key,payload,more:query(other)});
  assert.equal((await approve.json()).applied,1);
  assert.equal((await get(s,owner,id)).revision,2);
  assert.equal((await get(s,owner,other)).revision,0);
  assert.equal((await catalog(s,owner)).catalog.workspaces.find(w=>w.id===id).editedAt,before);
  const grant=await s.ask('review-unlock',{key,payload:{password}});
  assert.equal(grant.status,200);assert.deepEqual(await grant.json(),{scope:'editor',workspaceId:id});
  const global=cookie(grant);
  assert.deepEqual((await catalog(s,global)).catalog.workspaces.map(w=>w.id),['expected',id,other]);
  assert.equal((await get(s,global,other)).workspaceId,other);
  assert.equal((await (await s.ask('review-status',{key,cookie:global})).json()).workspaceId,id);
  const mismatched=await s.ask('owner-revoke-review',{cookie:global,more:query(id),payload:{shareExpiresAt:123}});
  assert.equal(mismatched.status,409);
  assert.equal((await s.ask('owner-revoke-review',{key,more:query(id),payload:{}})).status,401);
  const stopped=await s.ask('owner-revoke-review',{cookie:global,more:query(id),payload:{shareExpiresAt:shown.shareExpiresAt}});
  assert.equal(stopped.status,204);
  assert.equal((await s.ask('review-read',{key})).status,404);
  assert.equal((await s.ask('review-unlock',{key,cookie:global,payload:{password:''}})).status,404);
  assert.equal((await s.ask('review-save',{key,payload})).status,404);
  const retry=await s.ask('review-unlock',{key,payload:{password}});
  assert.equal(retry.status,404);assert.equal(cookie(retry),undefined);
  assert.equal((await s.ask('review-read',{key:sibling.readKey})).status,200);
  assert.equal((await catalog(s,global)).catalog.workspaces.find(w=>w.id===id).shareActive,false);
  await command(s,owner,{kind:'archive-workspace',id:other});
  await command(s,owner,{kind:'restore-workspace',id:other});
  assert.equal((await s.ask('review-read',{key:sibling.readKey})).status,404);
});

test('one D1 database may contain distinct instance anchors; correct credentials and links cannot cross them',async t=>{
  const s=synthetic();t.after(()=>s.sql.close());
  const owner=await login(s), id=await child(s,owner);
  const link=await issue(s,owner,id);
  const otherEnv={...env,STYLEBOARD_HOSTED_WORKSPACE_ID:'elsewhere',STYLEBOARD_HOSTED_ORIGIN:'https://other.example'};
  const handle=createHostedWorkspace({env:otherEnv,db:{query:async(q,p)=>s.sql.prepare(q).all(...p)}});
  const request=(op,headers={},data)=>handle(new Request(otherEnv.STYLEBOARD_HOSTED_ORIGIN+path+'?op='+op,{
    method:data?'POST':'GET',headers:{origin:otherEnv.STYLEBOARD_HOSTED_ORIGIN,'content-type':'application/json',...headers},
    ...(data?{body:JSON.stringify(data)}:{})}),{ip:'198.51.100.31'});
  assert.equal((await request('owner-catalog',{cookie:owner})).status,401);
  const bearer={authorization:'Bearer '+link.readKey};
  for(const op of ['review-status','review-read'])assert.equal((await request(op,bearer)).status,404);
  const cross=await request('review-unlock',bearer,{password});
  assert.equal(cross.status,404);assert.equal(cookie(cross),undefined);
  assert.equal((await request('revoke-review',{authorization:'Bearer '+link.revokeKey},{})).status,404);
  assert.equal((await s.ask('review-read',{key:link.readKey})).status,200);
});

test('hosted media uses targeted owner workspace and cannot carry a different workspace key into a save',async t=>{
  const calls=[];
  const media={
    write:async key=>{calls.push(['write',key]);return 'https://storage.example/upload';},
    head:async key=>{calls.push(['head',key]);return {bytes:10,type:'image/png'};},
    read:async key=>{calls.push(['read',key]);return 'https://storage.example/media';},
  };
  const s=synthetic({r2:media});t.after(()=>s.sql.close());
  const owner=await login(s),id=await child(s,owner),other=await child(s,owner);
  const upload=await s.ask('upload',{cookie:owner,more:query(id),payload:{bytes:10,type:'image/png'}});
  const {mediaKey}=await upload.json();
  assert.ok(mediaKey.startsWith('hosted/'+id+'/'));
  const payload={baseRevision:0,boards:workspace([card('photo','',{mediaKey})])};
  assert.equal((await s.ask('save',{cookie:owner,more:query(other),payload})).status,400);
  assert.equal((await s.ask('save',{cookie:owner,more:query(id),payload})).status,200);
  const current=await get(s,owner,id);
  assert.equal(new URL(current.boards.moodboard.items[0].url,origin).searchParams.get('workspace'),id);
  const redirect=await s.ask('media',{cookie:owner,more:query(id)+'&board=moodboard&id=photo'});
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('netlify-cdn-cache-control'),'no-store');
  assert.match(redirect.headers.get('cache-control'),/private, no-store/);
  assert.deepEqual(calls.map(x=>x[0]),['write','head','read']);
  assert.ok(calls.every(x=>x[1]===mediaKey));
});

test('closing a link while its private previews are prepared returns no asset URL',async t=>{
  const mediaKey='hosted/expected/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  let signalStarted,finishSigning;
  const started=new Promise(resolve=>{signalStarted=resolve;});
  const signing=new Promise(resolve=>{finishSigning=resolve;});
  const s=synthetic({items:[card('private','',{mediaKey})],r2:{read:()=>{signalStarted();return signing;}}});
  t.after(()=>s.sql.close());
  const owner=await login(s),link=await issue(s,owner,'expected',0,true);
  const view=s.ask('review-read',{key:link.readKey});
  await started;
  assert.equal((await s.ask('owner-revoke-review',{cookie:owner,more:query('expected'),payload:{}})).status,204);
  finishSigning('https://storage.example/temporary-test-asset');
  const result=await view;
  assert.equal(result.status,404);
  assert.equal((await result.text()).includes('temporary-test-asset'),false);
});

test('review publication limits are accounted per deployment in a shared D1',async t=>{
  const s=synthetic();t.after(()=>s.sql.close());
  const owner=await login(s);
  const insert=s.sql.prepare(`INSERT INTO sb_hosted_review_links_v1
    (workspace_id,scope,include_private,created_at,expires_at,revoked_at) VALUES (?,'[]',0,?,?,?)`);
  const now=Date.now(),expiry=now+86_400_000;
  for(let i=0;i<48;i++)insert.run('elsewhere',now,expiry,now);
  const link=await issue(s,owner,'expected');
  assert.equal((await s.ask('review-status',{key:link.readKey})).status,200);
  const another=await child(s,owner);
  assert.ok(await issue(s,owner,another));
});

test('review goes closed when its deployment anchor no longer exists',async t=>{
  const s=synthetic();t.after(()=>s.sql.close());
  const owner=await login(s),id=await child(s,owner);
  const link=await issue(s,owner,id);
  s.sql.prepare('DELETE FROM sb_hosted_workspaces_v1 WHERE id=?').run('expected');
  assert.equal((await s.ask('review-status',{key:link.readKey})).status,404);
  assert.equal((await s.ask('review-read',{key:link.readKey})).status,404);
  assert.equal((await s.ask('review-unlock',{key:link.readKey,cookie:owner,payload:{password:''}})).status,404);
});

test('batch media verification is bounded; invalid metadata never commits a workspace',async t=>{
  let inflight=0,peak=0,count=0,invalidLast=true;
  const r2={head:async key=>{
    count++;peak=Math.max(peak,++inflight);
    await new Promise(resolve=>setImmediate(resolve));
    inflight--;
    return {type:'image/png',bytes:invalidLast&&key.endsWith('00009')?0:10};
  }};
  const s=synthetic({r2});t.after(()=>s.sql.close());
  const owner=await login(s);
  const input=workspace(Array.from({length:10},(_,i)=>card('new-'+i,'',{
    mediaKey:'hosted/expected/aaaaaaaa-aaaa-aaaa-aaaa-'+String(i).padStart(12,'0'),
  })));
  const payload={baseRevision:0,boards:input};
  assert.equal((await s.ask('save',{cookie:owner,payload})).status,400);
  assert.equal((await get(s,owner,'expected')).revision,0);
  assert.equal(count,10);assert.equal(peak,8);
  invalidLast=false;
  assert.equal((await s.ask('save',{cookie:owner,payload})).status,200);
  assert.equal((await get(s,owner,'expected')).boards.moodboard.items.length,10);
});

test('an old Stop sharing confirmation cannot close a link republished in the same second',async t=>{
  const now=Math.floor(Date.now()/1000),s=synthetic({now:()=>now});t.after(()=>s.sql.close());
  const owner=await login(s), id='expected';
  // Legacy deployments wrote exactly seven days at second resolution.
  const legacyExpiry=now*1000+7*86_400_000-1000;
  s.sql.prepare(`INSERT INTO sb_hosted_review_links_v1
    (workspace_id,scope,include_private,created_at,expires_at,revoked_at) VALUES (?,'[]',0,?,?,?)`)
    .run(id,now*1000-1000,legacyExpiry,now*1000);
  const old=await issue(s,owner,id);
  const firstExpiry=Date.parse(old.expiresAt);
  const stop=expires=>s.ask('owner-revoke-review',{cookie:owner,more:query(id),payload:{shareExpiresAt:expires}});
  assert.equal((await stop(firstExpiry)).status,204);
  const next=await issue(s,owner,id),nextExpiry=Date.parse(next.expiresAt);
  assert.ok(legacyExpiry<firstExpiry&&firstExpiry<nextExpiry&&nextExpiry<=now*1000+7*86_400_000);
  assert.equal((await catalog(s,owner)).catalog.workspaces[0].shareExpiresAt,nextExpiry);
  assert.equal((await stop(firstExpiry)).status,409);
  assert.equal((await s.ask('review-status',{key:next.readKey})).status,200);
  assert.equal((await stop(nextExpiry)).status,204);
  assert.equal((await s.ask('review-status',{key:next.readKey})).status,404);
});

test('owner deadline, browser lock, and rotation do not touch workspace data',async t=>{
  let clock=Math.floor(Date.now()/1000);
  const s=synthetic({now:()=>clock});t.after(()=>s.sql.close());
  const opened=await s.ask('unlock',{payload:{password}}),owner=cookie(opened);
  const unlocked=await opened.json();
  assert.equal(unlocked.expiresAt-unlocked.serverTime,30*60_000);
  const status=await (await s.ask('session',{cookie:owner})).json();
  assert.deepEqual(status,{status:'editor',expiresAt:unlocked.expiresAt,serverTime:unlocked.serverTime});
  const link=await issue(s,owner,'expected');
  const fromOther=await s.ask('lock',{cookie:owner,source:'https://other.example',payload:{}});
  assert.equal(fromOther.status,403);assert.equal(cookie(fromOther),undefined);
  const lock=await s.ask('lock',{cookie:owner,payload:{}});
  assert.equal(lock.status,204);assert.equal(cookie(lock),'__Host-sb-hosted-editor=');
  assert.match(lock.headers.get('set-cookie'),/Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=0/);
  assert.deepEqual(await (await s.ask('session',{cookie:cookie(lock)})).json(),{status:'gate'});
  assert.equal((await s.ask('owner-catalog',{cookie:cookie(lock)})).status,401);
  assert.equal((await s.ask('review-status',{key:link.readKey})).status,200);
  const rotatedEnv={...env,WRITE_PASSWORD:'rotated synthetic password'};
  const rotated=createHostedWorkspace({env:rotatedEnv,db:{query:async(q,p)=>s.sql.prepare(q).all(...p)},now:()=>clock});
  const rotatedStatus=await rotated(new Request(origin+path+'?op=session',{headers:{cookie:owner}}));
  assert.deepEqual(await rotatedStatus.json(),{status:'gate'});
  clock=unlocked.expiresAt/1000;
  assert.equal((await s.ask('workspace',{cookie:owner})).status,401);
  assert.equal(s.sql.prepare('SELECT revision FROM sb_hosted_workspaces_v1 WHERE id=?').get('expected').revision,0);
});
