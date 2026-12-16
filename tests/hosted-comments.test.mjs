import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHostedWorkspace } from '../netlify/lib/hosted-workspace.mjs';

const origin='https://comments.example';
const env={STYLEBOARD_HOSTED_ORIGIN:origin,STYLEBOARD_HOSTED_WORKSPACE_ID:'home',
  STYLEBOARD_HOSTED_SESSION_SECRET:'comments-test-isolated-fixture-not-a-live-secret',WRITE_PASSWORD:'test only'};
const sqlFile=name=>readFileSync(new URL('../docs/sql/'+name+'.sql',import.meta.url),'utf8');
const schema=sqlFile('hosted-workspace'),migration=sqlFile('hosted-comments'),pinMigration=sqlFile('hosted-card-comments'),removeMigration=sqlFile('hosted-card-comment-removals');
const card=(id,version=id+'-version-abcdefghijklmnop')=>({id,version,kind:'image',url:'https://public.example/'+id+'.png',gx:0,gy:0,gw:4,gh:4});
const anchored=(shareExpiresAt=null, extra={})=>note(shareExpiresAt,{board:'moodboard',cardId:'a',cardVersion:card('a').version,x:.25,y:.75,...extra});
const threadPath=(id='a',threadId,version=card(id).version)=>'&board=moodboard&cardId='+id+'&cardVersion='+version+
  (threadId?'&threadId='+threadId:'');

const note=(shareExpiresAt=null,extra={})=>({board:'styleboard',author:'Vik',text:'More contrast',shareExpiresAt,...extra});
async function fixture(t) {
  const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
  // Exercise an existing installation upgraded twice, not just a fresh DB.
  assert.ok(schema.includes(migration));
  assert.ok(schema.includes(pinMigration));assert.ok(schema.includes(removeMigration));
  sql.exec(schema.replace(migration,'').replace(pinMigration,'').replace(removeMigration,''));
  const empty=JSON.stringify({moodboard:{width:3840,height:2160,items:[]},styleboard:{width:3840,height:3840,items:[]}});
  for(const id of ['home','another']) sql.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run(id,empty);
  sql.exec(migration);sql.exec(migration);sql.exec(pinMigration);sql.exec(pinMigration);sql.exec(removeMigration);sql.exec(removeMigration);
  let before,clock=Math.floor(Date.now()/1000);
  const db={query:async (q,p)=>{
    if (before && (q.includes('sb_hosted_comments_v1')||q.includes('sb_hosted_card_comments_v1'))){const hook=before;before=null;await hook();}
    return sql.prepare(q).all(...p);
  }};
  const handler=createHostedWorkspace({env,db,now:()=>clock});
  const ask=(op,{cookie,key,id,payload,source=origin,more=''}={})=>handler(new Request(
    origin+'/.netlify/functions/hosted-workspace?op='+op+(id?'&workspace='+id:'')+more,{
      method:payload?'POST':'GET',
      headers:{'content-type':'application/json',origin:source,...(cookie?{cookie}:{}),...(key?{authorization:'Bearer '+key}:{})},
      ...(payload?{body:JSON.stringify(payload)}:{}),
    }),{ip:'192.0.2.1'});
  const login=await ask('unlock',{payload:{password:env.WRITE_PASSWORD}});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const action=async payload=>(await ask('project-action',{cookie,payload})).json();
  const id=(await action({kind:'new-workspace',name:'Review'})).workspaceId;
  const current=items=>sql.prepare("UPDATE sb_hosted_workspaces_v1 SET snapshot=json_set(snapshot,'$.moodboard.items',json(?)) WHERE id=?")
    .run(JSON.stringify(items),id);
  const owner=(payload,workspace=id,more)=>ask('comments',{id:workspace,payload,cookie,more});
  const guest=(key,payload,workspace=id,more)=>ask('review-comments',{id:workspace,payload,key,more});
  const share=async()=>{
    const r=await ask('publish-review',{id,cookie,payload:{revision:0,includePrivateMedia:false}});
    assert.equal(r.status,201);
    const link=await r.json();return {key:link.readKey,expires:Date.parse(link.expiresAt)};
  };
  const stop=async expires=>assert.equal((await ask('owner-revoke-review',{id,cookie,payload:{shareExpiresAt:expires}})).status,204);
  const count=()=>sql.prepare('SELECT count(*) AS n FROM sb_hosted_comments_v1').get().n;
  return {sql,ask,action,id,cookie,owner,guest,share,stop,count,current,
    advance:sec=>{clock+=sec;},onQuery:f=>{before=f;}};
}

test('standalone comment permissions, text validation and fail-closed routing',async t=>{
  const f=await fixture(t),{ask,id,cookie,owner,guest}=f;
  for (const payload of [undefined,note()]) {
    assert.equal((await ask('comments',{id,payload})).status,401);
    assert.equal((await ask('review-comments',{id,cookie,payload})).status,404);
    assert.equal((await guest('legacy',payload)).status,404);
    assert.equal((await owner(payload,'another')).status,404);
    assert.equal((await ask('comments',{id,cookie,payload,source:'https://other.example'})).status,403);
    assert.equal((await ask('comments',{id,cookie,payload,more:'&link=1'})).status,400);
  }
  assert.equal((await ask('comments',{cookie})).status,400);
  for(const v of [{role:'owner'},{workspaceId:'home'},{author:' '},{author:'A'.repeat(49)},{text:''},{text:'a'.repeat(2001)},
    {board:'invalid'},{text:'a\u0000b'},{shareExpiresAt:undefined}])assert.equal((await owner(note(null,v))).status,400);
  assert.equal((await owner(note(null,{text:'a'.repeat(17000)}))).status,413);
  assert.equal(f.count(),0);
  f.advance(1801);
  assert.equal((await owner(note())).status,401);
});

test('owner and guest append separately from Save, within one active generation only',async t=>{
  const f=await fixture(t),{owner,guest,share,id,sql}=f;
  const workspace=()=>sql.prepare('SELECT * FROM sb_hosted_workspaces_v1 WHERE id=?').get(id);
  const before=workspace();
  assert.equal((await owner(note(null,{author:'Private'}))).status,201);
  const {key,expires}=await share();
  assert.equal((await owner(note())).status,409); // audience changed since compose
  const empty=await guest(key);
  assert.match(empty.headers.get('cache-control'),/no-store/);
  assert.deepEqual(await empty.json(),{comments:[],shareExpiresAt:expires});
  assert.equal((await guest(key,note(expires),'home')).status,404);
  assert.equal((await guest(key,undefined,'another')).status,404);
  assert.equal((await guest(key,note(expires,{role:'owner'}))).status,400);
  const a=await owner(note(expires,{board:'styleboard',text:'  A & B\r\nwith details  '}));
  assert.equal(a.status,201);
  const b=await guest(key,note(expires,{author:'  Vik  ',text:'Nice'}));
  assert.equal(b.status,201);
  const first=(await a.json()).comment,second=(await b.json()).comment;
  assert.equal(first.role,'owner');assert.equal(first.shared,true);assert.equal(first.board,'styleboard');
  assert.equal(first.text,'A & B\nwith details');
  assert.equal(second.role,'guest');assert.equal(second.author,'Vik');
  assert.deepEqual((await (await guest(key)).json()).comments,[first,second]);
  assert.equal((await (await owner()).json()).comments.length,3);
  assert.deepEqual((await (await owner(undefined,'home')).json()).comments,[]);
  assert.deepEqual(workspace(),before);
  await f.stop(expires);
  assert.equal((await owner(note(expires))).status,409);
  assert.equal((await guest(key)).status,404);
  const next=await share();assert.notEqual(next.expires,expires);
  assert.equal((await guest(key,note(expires))).status,404);
  assert.deepEqual((await (await guest(next.key)).json()).comments,[]);
  const history=await (await owner()).json();
  assert.equal(history.comments.length,3);assert.ok(history.comments.every(c=>!c.shared));
});

test('revocation before the actual read/insert wins; archive cuts access and deletion purges only that workspace',async t=>{
  const f=await fixture(t);
  for(const write of [true,false]){
    const {key,expires}=await f.share();
    f.onQuery(()=>f.stop(expires));
    assert.equal((await f.guest(key,write?note(expires):undefined)).status,404);
  }
  assert.equal(f.count(),0);
  const {expires,key}=await f.share();
  assert.equal((await f.guest(key,note(expires))).status,201);
  assert.equal((await f.owner(note(),'home')).status,201);
  await f.action({kind:'archive-workspace',id:f.id});
  assert.equal((await f.guest(key)).status,404);
  assert.equal((await f.owner()).status,404);
  await f.action({kind:'delete-workspace',id:f.id,name:'Review',revision:0});
  assert.equal(f.count(),1);
  assert.equal((await (await f.owner(undefined,'home')).json()).comments.length,1);
});

test('rate cap is not bypassed by choosing another name; expiry and missing anchor close the guest feed',async t=>{
  const f=await fixture(t),{key,expires}=await f.share();
  for(let i=0;i<20;i++)assert.equal((await f.guest(key,note(expires,{author:'Name '+i}))).status,201);
  assert.equal((await f.guest(key,note(expires))).status,429);
  assert.equal((await f.owner(note(expires))).status,201);
  f.advance(61);assert.equal((await f.guest(key,note(expires))).status,201);
  f.advance(7*86400);assert.equal((await f.guest(key)).status,404);
  f.advance(-7*86400);
  f.sql.prepare('DELETE FROM sb_hosted_workspaces_v1 WHERE id=?').run('home');
  assert.equal((await f.guest(key,note(expires))).status,404);
  assert.equal((await f.owner()).status,404);
});

test('Moodboard multi-pin threads require live saved cards, preserve each point, and never overlap legacy Styleboard',async t=>{
  const f=await fixture(t);f.current([card('a'),card('b')]);
  const {key,expires}=await f.share();
  assert.equal((await f.owner(note(expires,{board:'moodboard'}))).status,400);
  assert.equal((await f.owner(anchored(expires,{board:'styleboard'}))).status,400);
  assert.equal((await f.owner(undefined,undefined,'&board=styleboard')).status,400);
  assert.equal((await f.owner(anchored(expires,{cardId:'absent'}))).status,409);
  for(const coords of [{x:-.1},{y:1.1},{x:'0'},{x:undefined},{cardVersion:'short'}])
    assert.equal((await f.owner(anchored(expires,coords))).status,400);
  assert.deepEqual(await (await f.owner(undefined,undefined,threadPath())).json(),{comments:[],shareExpiresAt:expires});
  const first=await (await f.owner(anchored(expires,{author:'Owner'}))).json();
  const second=await (await f.guest(key,anchored(expires,{x:0,y:1,author:'Guest'}))).json();
  const third=await (await f.guest(key,anchored(expires,{cardId:'b',cardVersion:card('b').version}))).json();
  assert.ok(first.comment?.threadId);
  assert.ok(second.comment?.threadId);
  assert.ok(third.comment?.threadId);
  assert.notEqual(first.comment.threadId,second.comment.threadId);
  const id=first.comment.threadId;
  assert.equal((await f.guest(key,anchored(expires,{threadId:id,x:.5}))).status,400);
  assert.equal((await f.guest(key,anchored(expires,{cardId:'b',cardVersion:card('b').version,threadId:id}))).status,409);
  assert.equal((await f.guest(key,anchored(expires,{threadId:id}), 'home')).status,404);
  const reply=await (await f.guest(key,anchored(expires,{threadId:id,x:undefined,y:undefined,text:'Reply'}))).json();
  assert.deepEqual([reply.comment.threadId,reply.comment.x,reply.comment.y],[id,.25,.75]);
  assert.deepEqual((await (await f.guest(key,undefined,undefined,threadPath('a',id))).json()).comments.map(c=>c.text),['More contrast','Reply']);
  assert.deepEqual((await (await f.guest(key,undefined,undefined,threadPath('a',second.comment.threadId))).json()).comments.map(c=>c.text),['More contrast']);
  const {pins,authors}=await (await f.guest(key,undefined,undefined,'&board=moodboard')).json();
  assert.deepEqual(new Set(pins.map(p=>p.threadId)),new Set([id,second.comment.threadId,third.comment.threadId]));
  assert.deepEqual(new Set(pins.map(p=>p.cardId)),new Set(['a','b']));
  assert.ok(authors.includes('Owner'));
  assert.equal((await f.owner(note(expires))).status,201);
  assert.deepEqual((await (await f.guest(key)).json()).comments.map(c=>c.board),['styleboard']);
});

test('resharing hides old pins and names; old pins never change audience and legacy rows stay unanchored',async t=>{
  const f=await fixture(t);f.current([card('a')]);
  f.sql.prepare('INSERT INTO sb_hosted_comments_v1 VALUES (?,?,NULL,?,?,?,?,?)')
    .run('legacy',f.id,'moodboard','owner','Old author','Historical',Date.now());
  const privatePin=(await (await f.owner(anchored(null,{author:'Local'}))).json()).comment;
  const old=await f.share();
  const sharedPin=(await (await f.guest(old.key,anchored(old.expires,{author:'Old visitor'}))).json()).comment;
  await f.stop(old.expires);const fresh=await f.share();
  const result=await (await f.guest(fresh.key,undefined,undefined,'&board=moodboard')).json();
  assert.deepEqual(result.pins,[]);assert.deepEqual(result.authors,[]);
  for(const {threadId} of [privatePin,sharedPin]){
    assert.equal((await f.guest(fresh.key,undefined,undefined,threadPath('a',threadId))).status,409);
    assert.deepEqual((await (await f.owner(undefined,undefined,threadPath('a',threadId))).json()).shareExpiresAt,null);
    assert.equal((await f.owner(anchored(fresh.expires,{threadId}))).status,409);
    assert.equal((await f.owner(anchored(null,{threadId}))).status,201);
  }
  assert.equal((await f.guest(old.key,undefined,undefined,'&board=moodboard')).status,404);
  const historical=(await (await f.owner()).json()).comments;
  assert.equal(historical.find(c=>c.id==='legacy').shared,false);
  assert.ok(!(await (await f.guest(fresh.key)).json()).comments.some(c=>c.id==='legacy'));
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comments_v1").get().n,4);
});

test('a replaced or deleted card cannot bind a stale pin or replay a guest thread; stop-sharing wins at SQL',async t=>{
  const f=await fixture(t);f.current([card('a')]);
  const a=await f.share();
  const thread=(await (await f.guest(a.key,anchored(a.expires))).json()).comment.threadId;
  f.onQuery(()=>f.stop(a.expires));
  assert.equal((await f.guest(a.key,anchored(a.expires,{threadId:thread}))).status,404);
  const b=await f.share();
  const recent=(await (await f.guest(b.key,anchored(b.expires))).json()).comment;
  const rowCount=()=>f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comments_v1").get().n;
  // Simulate the canonical version change performed by the owner Save.
  f.onQuery(()=>{
    f.current([card('a','replacement-version-abcd')]);
    f.sql.prepare("UPDATE sb_hosted_workspaces_v1 SET revision=revision+1 WHERE id=?").run(f.id);
  });
  assert.equal((await f.guest(b.key,anchored(b.expires,{threadId:recent.threadId}))).status,409);
  assert.equal((await f.owner(anchored(b.expires,{threadId:recent.threadId}))).status,409);
  assert.deepEqual((await (await f.guest(b.key,undefined,undefined,'&board=moodboard')).json()).pins,[]);
  assert.equal(rowCount(),2);
  f.current([]);
  assert.equal((await f.owner(undefined,undefined,threadPath())).status,409);
  await f.action({kind:'archive-workspace',id:f.id});
  assert.equal((await f.owner(undefined,undefined,'&board=moodboard')).status,404);
  await f.action({kind:'delete-workspace',id:f.id,name:'Review',revision:1});
  assert.equal(rowCount(),0);
});

const remove=(row,deleteKey,overrides={})=>({board:'moodboard',cardId:row.cardId,cardVersion:row.cardVersion,
  threadId:row.threadId,deleteId:row.id,...(deleteKey?{deleteKey}:{}),...overrides});
const pinFeed='&board=moodboard';

test('owner can erase any current Moodboard message and its own guest replies keep the anchor until the final removal',async t=>{
  const f=await fixture(t);f.current([card('a')]);
  const {key,expires}=await f.share();
  const first=(await (await f.owner(anchored(expires,{author:'Owner root',text:'Sensitive original'}))).json()).comment;
  const guest=await (await f.guest(key,anchored(expires,{threadId:first.threadId,author:'Guest',text:'Reply'}))).json();
  const other=(await (await f.owner(anchored(expires,{x:.9,y:.8,text:'Unchanged pin'}))).json()).comment;
  const baseline=f.sql.prepare("SELECT snapshot,revision FROM sb_hosted_workspaces_v1 WHERE id=?").get(f.id);
  assert.match(guest.deleteKey,/^cd1_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await (await f.owner(remove(first))).json(),{deletedId:first.id,threadId:first.threadId,threadRemoved:false});
  assert.deepEqual(f.sql.prepare("SELECT author,body,x,y FROM sb_hosted_card_comments_v1 WHERE id=?").get(first.id),
    Object.assign(Object.create(null),{author:'−',body:'−',x:.25,y:.75}));
  const pins=await (await f.guest(key,undefined,undefined,pinFeed)).json();
  assert.ok(pins.pins.some(p=>p.threadId===first.threadId&&p.x===.25&&p.y===.75));
  assert.ok(!pins.authors.includes('Owner root'));
  const thread=await (await f.guest(key,undefined,undefined,threadPath('a',first.threadId))).json();
  assert.deepEqual(thread.comments,[guest.comment]);
  assert.ok(!JSON.stringify(thread).includes(guest.deleteKey));
  assert.equal((await f.owner(remove(first))).status,409);
  assert.deepEqual(await (await f.owner(remove(guest.comment))).json(),
    {deletedId:guest.comment.id,threadId:first.threadId,threadRemoved:true});
  assert.deepEqual((await (await f.owner(undefined,undefined,pinFeed)).json()).pins.map(p=>p.threadId),[other.threadId]);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comments_v1 WHERE thread_id=?").get(first.threadId).n,0);
  assert.deepEqual(f.sql.prepare("SELECT snapshot,revision FROM sb_hosted_workspaces_v1 WHERE id=?").get(f.id),baseline);
  await f.action({kind:'delete-workspace',id:f.id,name:'Review',revision:0});
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comment_removals_v1").get().n,0);
});

test('Guest deletion needs its exact private receipt; it cannot cross messages or scopes or survive review revocation',async t=>{
  const f=await fixture(t);f.current([card('a'),card('b')]);
  const {key,expires}=await f.share();
  const initial=await (await f.guest(key,anchored(expires,{author:'Identical label'}))).json();
  const second=await (await f.guest(key,anchored(expires,{author:'Identical label',threadId:initial.comment.threadId}))).json();
  const owner=await (await f.owner(anchored(expires,{author:'Identical label',threadId:initial.comment.threadId}))).json();
  assert.ok(initial.deleteKey&&second.deleteKey&&initial.deleteKey!==second.deleteKey);
  assert.equal(owner.deleteKey,undefined);
  assert.equal((await f.guest(key,remove(initial.comment))).status,403);
  assert.equal((await f.guest(key,remove(second.comment,initial.deleteKey))).status,403);
  assert.equal((await f.guest(key,remove(owner.comment,initial.deleteKey))).status,403);
  assert.equal((await f.guest(key,remove(initial.comment,initial.deleteKey,{cardId:'b',cardVersion:card('b').version}))).status,403);
  assert.equal((await f.guest(key,remove(initial.comment,initial.deleteKey),'home')).status,404);
  assert.equal((await f.owner(remove(initial.comment,initial.deleteKey))).status,400);
  assert.equal((await f.owner(remove(initial.comment,undefined,{board:'styleboard'}))).status,400);
  assert.equal((await f.guest(key,remove(initial.comment,initial.deleteKey))).status,201);
  assert.equal((await f.guest(key,remove(initial.comment,initial.deleteKey))).status,409);
  f.onQuery(()=>f.stop(expires));
  assert.equal((await f.guest(key,remove(second.comment,second.deleteKey))).status,404);
  const next=await f.share();
  assert.equal((await f.guest(next.key,remove(second.comment,second.deleteKey))).status,403);
  // A new recipient can't delete, but the owner still moderates older threads.
  assert.equal((await f.owner(remove(second.comment))).status,201);
});

test('post-delete loops do not replenish Guest rate quota; aged accounting has no retained text',async t=>{
  const f=await fixture(t);f.current([card('a')]);
  const {key,expires}=await f.share();
  for(let i=0;i<20;i++){
    const r=await f.guest(key,anchored(expires));assert.equal(r.status,201);
    const {comment,deleteKey}=await r.json();assert.equal((await f.guest(key,remove(comment,deleteKey))).status,201);
  }
  assert.equal((await f.guest(key,anchored(expires))).status,429);
  assert.deepEqual((await (await f.guest(key,undefined,undefined,pinFeed)).json()).pins,[]);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comments_v1").get().n,0);
  f.advance(86401);
  assert.equal((await f.guest(key,anchored(expires))).status,201);
  assert.equal(f.sql.prepare("SELECT count(*) AS n FROM sb_hosted_card_comment_removals_v1").get().n,0);
});
