import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { DAY, LIMITS, SCHEMA, SQL, configuredOrigin, createShareHandler } from '../netlify/lib/project-share.mjs';
import { createShareQuery } from '../netlify/lib/project-share-d1.mjs';
const origin = 'https://board.example.com', endpoint = origin + '/.netlify/functions/project-share';
const env = { STYLEBOARD_SHARE_ENABLED:'true', STYLEBOARD_SHARE_ORIGIN:origin, STYLEBOARD_SHARE_RATE_SECRET:'a'.repeat(48) };
const tile = {kind:'image',url:'https://assets.example.com/reference.webp',x:0,y:8,w:32,h:48,approved:true};
function project(name='A') {
  return {name,workspaces:[{name:'One',boards:{moodboard:{width:1920,height:1080,items:[{...tile}]},styleboard:{width:1920,height:1920,items:[]}}}]};
}
function fixture(opts={}) {
  const db = new DatabaseSync(':memory:'); db.exec(SCHEMA);
  const state={at:1_800_000_000_000};
  const query=async (sql, params) => db.prepare(sql).all(...params);
  const handler=createShareHandler({query, env:{...env,...opts}, now:()=>state.at});
  async function send(method, {snapshot, token, body, ip='192.0.2.3', headers={}, url=endpoint}={}) {
    const request=new Request(url,{method,headers:{origin,'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{}),...headers},
      ...(method==='POST'?{body:body ?? JSON.stringify(snapshot ?? project())}:{})});
    return handler(request, {ip});
  }
  return {db,state,query,send,create:async opts => {const res=await send('POST',opts);assert.equal(res.status,201);return res.json();}};
}
test('independent selected-project read and revocation without a private cloud credential',async()=>{
  const {create,send,db}=fixture(), a=await create(), b=await create({snapshot:project('B')});
  assert.match(a.readKey,/^r_[A-Za-z0-9_-]{43}$/);assert.match(a.revokeKey,/^a_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.readKey,b.readKey);
  const res=await send('GET',{token:a.readKey});assert.equal(res.status,200);assert.equal(res.headers.get('access-control-allow-origin'),null);
  assert.match(res.headers.get('cache-control'),/no-store/); assert.equal(res.headers.get('referrer-policy'),'no-referrer');
  assert.deepEqual(await res.json(),{snapshot:project(),expiresAt:a.expiresAt});
  assert.equal((await send('DELETE',{token:a.readKey})).status,404);
  assert.equal((await send('GET',{token:a.revokeKey})).status,404);
  assert.equal((await send('PUT',{token:a.readKey})).status,405);
  assert.equal((await send('GET')).status,404);
  const stored=JSON.stringify(db.prepare('SELECT * FROM sb_project_shares_v1').all());
  for(const secret of [a.readKey,a.revokeKey,b.readKey,b.revokeKey,'192.0.2.3']) assert.ok(!stored.includes(secret));
  assert.equal((await send('DELETE',{token:a.revokeKey})).status,204);
  assert.equal((await send('DELETE',{token:a.revokeKey})).status,404);
  assert.equal((await send('GET',{token:a.readKey})).status,404);
  assert.deepEqual((await (await send('GET',{token:b.readKey})).json()).snapshot,project('B'));
  assert.equal(db.prepare('SELECT count(*) AS n FROM sb_project_shares_v1 WHERE payload IS NULL AND revoke_hash IS NULL AND read_hash IS NULL').get().n,1);
});
test('exact expiry, cleanup removes payload but never touches private tables',async()=>{
  const {state,send,create,db,query}=fixture();
  db.exec("CREATE TABLE sb_items (name TEXT NOT NULL); INSERT INTO sb_items VALUES ('Private board')");
  const a=await create();state.at+=LIMITS.ttl-1;
  assert.equal((await send('GET',{token:a.readKey})).status,200);state.at++;
  assert.equal((await send('GET',{token:a.readKey})).status,404);
  assert.equal((await send('DELETE',{token:a.revokeKey})).status,404);
  await query(SQL.clean,[state.at,state.at-DAY]);assert.equal(db.prepare('SELECT count(*) AS n FROM sb_project_shares_v1').get().n,0);
  assert.equal(db.prepare('SELECT name FROM sb_items').get().name,'Private board');
});
test('publication allowlist, local data and signed URLs are not persisted; no nested settings',async()=>{
  const {send,create,db}=fixture(), s=project(), items=s.workspaces[0].boards.moodboard.items;
  for(const url of ['https://assets.example.com/i?t=private','http://assets.example.com/i','https://user:k@assets.example.com/i','https://assets.example.com/i#hidden','blob:abc','idb:item','https://localhost/a','https://127.0.0.1/a','https://192.168.1.1/x','https://[::1]/a','https://lan.internal/x']) items.push({...tile,url});
  const a=await create({snapshot:s});const body=await(await send('GET',{token:a.readKey})).json();
  assert.deepEqual(body.snapshot.workspaces[0].boards.moodboard.items.map(i=>i.url),[tile.url,...Array(items.length-1).fill(null)]);
  assert.ok(!db.prepare('SELECT payload FROM sb_project_shares_v1').get().payload.includes('private'));
  items[0].settings={ownerToken:'should-not-persist'};assert.equal((await send('POST',{snapshot:s})).status,422);
  delete items[0].settings;s.password='not allowed';assert.equal((await send('POST',{snapshot:s})).status,422);
});
test('disabled/unconfigured deploy, different origins, unsupported methods and body sizes fail closed',async()=>{
  assert.equal((await fixture({STYLEBOARD_SHARE_ENABLED:'false'}).send('POST')).status,503);
  assert.equal((await fixture({STYLEBOARD_SHARE_RATE_SECRET:''}).send('POST')).status,503);
  assert.equal(configuredOrigin({...env,STYLEBOARD_SHARE_ORIGIN:'http://localhost:5173'}),null);
  assert.equal(configuredOrigin({...env,NETLIFY_DEV:'true',STYLEBOARD_SHARE_ORIGIN:'http://localhost:5173'}),'http://localhost:5173');
  const {send,db}=fixture();
  assert.equal((await send('POST',{headers:{origin:'https://foreign.example.com'}})).status,403);
  assert.equal((await send('POST',{url:'https://foreign.example.com/.netlify/functions/project-share'})).status,403);
  assert.equal((await send('GET',{url:endpoint+'?key=x'})).status,400);
  assert.equal((await send('POST',{headers:{'content-type':'text/plain'}})).status,415);
  assert.equal((await send('POST',{ip:'unknown',headers:{'x-forwarded-for':'192.0.2.9'}})).status,503);
  assert.equal((await send('POST',{body:' '.repeat(LIMITS.bytes+1)})).status,413);
  assert.equal((await send('POST',{body:'{'})).status,400);
  assert.equal((await send('POST',{snapshot:{name:'A',workspaces:new Array(33).fill(project().workspaces[0])}})).status,422);
  const s=project();s.workspaces[0].boards.moodboard.items=Array(LIMITS.items+1).fill(tile);
  assert.equal((await send('POST',{snapshot:s})).status,422);
  assert.equal(db.prepare('SELECT count(*) AS n FROM sb_project_shares_v1').get().n,0);
});
test('atomic global and per-visitor caps survive revocation, then reset after the time window',async()=>{
  const {send,create,state}=fixture();
  for(let i=0;i<LIMITS.perVisitor;i++){const a=await create();assert.equal((await send('DELETE',{token:a.revokeKey})).status,204);}
  assert.equal((await send('POST')).status,429);
  for(let i=LIMITS.perVisitor;i<LIMITS.perDay;i++) await create({ip:'198.51.100.'+i});
  assert.equal((await send('POST',{ip:'203.0.113.1'})).status,429);
  state.at+=DAY;await create();
});
test('active-share cap also bounds total stored payload over multiple days',async()=>{
  const {send,create,state}=fixture();
  for(let i=0;i<LIMITS.active;i++){if(i && i%LIMITS.perDay===0)state.at+=DAY;await create({ip:'198.51.100.'+i});}
  assert.equal((await send('POST',{ip:'203.0.113.99'})).status,429);
});
test('D1 transport initializes once and only calls fixed Cloudflare API endpoint with bound values',async()=>{
  const fake={CLOUDFLARE_ACCOUNT_ID:'b'.repeat(32),D1_DATABASE_ID:'12345678-9999-8888-7777-000000000000',CLOUDFLARE_API_TOKEN:'test-only'}, calls=[];
  const query=createShareQuery(fake,async (url,options)=>{calls.push([url,options]);return Response.json({success:true,result:[{success:true,results:[]}]});});
  await query(SQL.read,['hash',123]); await query(SQL.read,['hash2',124]);
  assert.equal(calls.length,3);
  assert.ok(calls.every(([url,options])=>url==='https://api.cloudflare.com/client/v4/accounts/'+fake.CLOUDFLARE_ACCOUNT_ID+'/d1/database/'+fake.D1_DATABASE_ID+'/query' && options.redirect==='error'));
  assert.deepEqual(JSON.parse(calls[0][1].body),{sql:SCHEMA,params:[]});
  assert.deepEqual(JSON.parse(calls[1][1].body),{sql:SQL.read,params:['hash',123]});
});
