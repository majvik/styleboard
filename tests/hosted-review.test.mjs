import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHostedReview, ReviewError } from '../netlify/lib/hosted-review.ts';

const version = 'version-fixture-0001', nextVersion = 'version-fixture-0002';
const origin = 'https://media.example.com';
const ref = (board, id, v = version) => ({ board,id,version:v });
const card = (id, extra = {}) => ({
  id,version,kind:'image',url:origin+'/'+id+'.png',gx:0,gy:0,gw:20,gh:12,approved:false,
  mediaView:{zoom:140,x:4,y:-8},...extra,
});
const boards = (mood, style) => ({ moodboard:{width:3840,height:2160,items:mood},styleboard:{width:3840,height:3840,items:style} });
const check = (status, code) => error => error instanceof ReviewError && error.status === status && error.code === code;

function fixture(t) {
  // Test clock is safely ahead of the real SQLite clock used in the predicate.
  let time=Date.now()+60_000;
  let beforePersist, beforeIssue;
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE sb_hosted_workspaces_v1 (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT`);
  const add = (id,snapshot) => db.prepare('INSERT INTO sb_hosted_workspaces_v1 VALUES (?,0,?,0)').run(id,JSON.stringify(snapshot));
  const replace = (id,snapshot) => db.prepare('UPDATE sb_hosted_workspaces_v1 SET revision=revision+1,snapshot=? WHERE id=?').run(JSON.stringify(snapshot),id);
  const read = id => {
    const row = db.prepare('SELECT revision,snapshot FROM sb_hosted_workspaces_v1 WHERE id=?').get(id);
    return {revision:row.revision,snapshot:JSON.parse(row.snapshot)};
  };
  const review = createHostedReview({ now:()=>time, query:async (sql,params) => {
    if (sql.startsWith('WITH selected') && beforePersist) {
      const callback=beforePersist; beforePersist=undefined;
      await callback();
    }
    if (sql.startsWith('WITH RECURSIVE stamp')&&sql.includes('INSERT INTO sb_hosted_review_links') && beforeIssue) {
      const callback=beforeIssue; beforeIssue=undefined;
      await callback();
    }
    return db.prepare(sql).all(...params);
  }});
  const publish = (id,includePrivateMedia=false,revision=0) => review.publish(id,{revision,includePrivateMedia});
  return {review,db,add,replace,read,publish, advance:ms=>{time+=ms;},time:()=>time,
    beforePersist:callback=>{beforePersist=callback;},beforeIssue:callback=>{beforeIssue=callback;}};
}

test('a distinct token only approves in its published workspace, across boards, no other fields changed', async t => {
  const f=fixture(t);
  const snapshot=boards([card('first'),card('shared-id',{gx:10,note:'unchanged private note'})],
    [card('hidden'),card('shared-id',{gx:4}),card('approved',{approved:true})]);
  f.add('original',snapshot);
  const other=boards([card('shared-id')],[]);f.add('second',other);
  const share=await f.publish('original');
  assert.match(share.readKey,/^r2_[\w-]{43}$/);assert.match(share.revokeKey,/^a2_[\w-]{43}$/);
  const secretProof=JSON.stringify(f.db.prepare('SELECT * FROM sb_hosted_review_links_v1').all());
  assert.ok(!secretProof.includes(share.readKey) && !secretProof.includes(share.revokeKey)
    && !secretProof.includes(origin) && !secretProof.includes('private note'));
  const mood=ref('moodboard','shared-id'), style=ref('styleboard','shared-id'), old=ref('styleboard','approved');
  await assert.rejects(f.review.save(share.readKey,{approvals:[mood]},'second'),check(404,'review_not_found'));
  const result=await f.review.save(share.readKey,{approvals:[mood,style,old]},'original');
  assert.deepEqual(result,{revision:1,approved:[mood,style],alreadyApproved:[old],skipped:[]});
  const expected=structuredClone(snapshot);
  expected.moodboard.items[1].approved=true;expected.styleboard.items[1].approved=true;
  assert.deepEqual(f.read('original'),{revision:1,snapshot:expected});
  assert.deepEqual(f.read('second'),{revision:0,snapshot:other});
  assert.deepEqual(await f.review.save(share.readKey,{approvals:[old,mood]}),
    {revision:1,approved:[],alreadyApproved:[old,mood],skipped:[]});
});

test('original scope filters out newly added, removed, changed version and changed source under the same version',async t=>{
  const f=fixture(t);
  const stable=card('stable'), removed=card('removed'), changed=card('replacement'),
    sourceChanged=card('source-changed'), privateCard=card('private',{mediaKey:'internal-storage-key-original'});
  f.add('scope',boards([stable,removed,changed,sourceChanged,privateCard],[]));
  const share=await f.publish('scope',true);
  const live=boards([card('new'),{...stable,gx:14,mediaView:{zoom:200,x:1,y:1}},
    {...changed,version:nextVersion}, {...sourceChanged,url:origin+'/new-image.png'},
    {...privateCard,mediaKey:'internal-storage-key-replacement'}],[]);
  f.replace('scope',live);
  const readable=await f.review.read(share.readKey);
  assert.deepEqual(readable.snapshot.moodboard.items.map(c=>c.id),['stable']);
  assert.equal(readable.snapshot.moodboard.items[0].gx,14);
  const bad=['removed','replacement','source-changed','private','new'].map(id=>ref('moodboard',id));
  const valid=ref('moodboard','stable');
  await assert.rejects(f.review.resolveMedia(share.readKey,ref('moodboard','private')),check(404,'review_not_found'));
  assert.deepEqual(await f.review.save(share.readKey,{approvals:[...bad,valid]}),
    {revision:2,approved:[valid],alreadyApproved:[],skipped:bad});
  live.moodboard.items[1].approved=true;
  assert.deepEqual(f.read('scope'),{revision:2,snapshot:live});
});

test('old snapshot keys and revoke keys cannot read/approve; private media requires explicit scope',async t=>{
  const f=fixture(t);
  f.add('private-space',boards([card('private',{mediaKey:'secret/object-key',url:'https://signed.example.com/internal?signature=fixture'}),
    card('sensitive-path',{url:'https://private.example.com/credentials/sample'}),card('public')],[]));
  const first=await f.publish('private-space');
  for(const key of ['r_'+'A'.repeat(43),'a_'+'A'.repeat(43),first.revokeKey]) {
    await assert.rejects(f.review.resolve(key),check(404,'review_not_found'));
    await assert.rejects(f.review.save(key,{approvals:[ref('moodboard','public')]}),check(404,'review_not_found'));
  }
  await assert.rejects(f.review.revoke(first.readKey),check(404,'review_not_found'));
  const noMedia=await f.review.read(first.readKey);
  assert.deepEqual(noMedia.snapshot.moodboard.items.map(x=>x.url),['','',origin+'/public.png']);
  assert.doesNotMatch(JSON.stringify(noMedia),/signature|object-key|credentials/);
  await assert.rejects(f.review.resolveMedia(first.readKey,ref('moodboard','private')),check(404,'review_not_found'));
  await f.review.revoke(first.revokeKey);
  const second=await f.publish('private-space',true);
  const media=await f.review.read(second.readKey);
  assert.equal(media.snapshot.moodboard.items[0].privateMedia,true);
  assert.equal(media.snapshot.moodboard.items[0].url,'');
  assert.ok(!JSON.stringify(media).includes('object-key'));
  assert.deepEqual(await f.review.resolveMedia(second.readKey,ref('moodboard','private')),
    {workspaceId:'private-space',mediaKey:'secret/object-key',expiresAt:second.expiresAt});
  await assert.rejects(f.review.resolveMedia(second.readKey,ref('styleboard','private')),check(404,'review_not_found'));
});

test('stale consent, repeat publication and revoked/expired access fail closed',async t=>{
  const f=fixture(t), snapshot=boards([card('stable')],[]);
  f.add('publish',snapshot);
  f.beforeIssue(()=>f.replace('publish',snapshot));
  await assert.rejects(f.publish('publish'),check(409,'review_changed'));
  const share=await f.publish('publish',false,1);
  await assert.rejects(f.publish('publish',false,1),check(429,'review_limit'));
  f.advance(7*86_400_000);
  await assert.rejects(f.review.read(share.readKey),check(404,'review_not_found'));
  await assert.rejects(f.review.save(share.readKey,{approvals:[ref('moodboard','stable')]}),check(404,'review_not_found'));
  assert.equal(f.read('publish').revision,1);
  assert.notEqual((await f.publish('publish',false,1)).readKey,share.readKey);
});

test('concurrent owner change and other reviewers rebase without restoring a replaced card or losing existing approvals',async t=>{
  const f=fixture(t), snapshot=boards([card('moved'),card('replace-me'),card('other-review')],[]);
  f.add('race',snapshot);
  const share=await f.publish('race');
  const live=structuredClone(snapshot);
  live.moodboard.items[0].gx=20;
  live.moodboard.items[1].version=nextVersion;
  live.moodboard.items[2].approved=true;
  f.beforePersist(()=>f.replace('race',live));
  const keep=ref('moodboard','moved'), replaced=ref('moodboard','replace-me'), approved=ref('moodboard','other-review');
  const r=await f.review.save(share.readKey,{approvals:[keep,replaced,approved]});
  assert.deepEqual(r,{revision:2,approved:[keep],alreadyApproved:[approved],skipped:[replaced]});
  live.moodboard.items[0].approved=true;
  assert.deepEqual(f.read('race'),{revision:2,snapshot:live});
});

test('parallel approval submissions both survive and double approvals are idempotent',async t=>{
  const f=fixture(t);f.add('parallel',boards([card('first'),card('second')],[]));const share=await f.publish('parallel');
  const first=ref('moodboard','first'), second=ref('moodboard','second');
  const result=await Promise.all([first,second,first].map(item=>f.review.save(share.readKey,{approvals:[item]})));
  assert.deepEqual(result.flatMap(value=>value.approved).map(item=>item.id).sort(),['first','second']);
  assert.deepEqual(result.flatMap(value=>value.alreadyApproved).map(item=>item.id),['first']);
  const stored=f.read('parallel');
  assert.equal(stored.revision,2);
  assert.ok(stored.snapshot.moodboard.items.every(item=>item.approved));
});

test('atomic commit rechecks revocation and expiry, including scoped editor guard',async t=>{
  const f=fixture(t), snapshot=boards([card('stable')],[]);
  f.add('revoke-race',snapshot);f.add('expire-race',snapshot);
  const revoked=await f.publish('revoke-race'), expired=await f.publish('expire-race');
  const pending={approvals:[ref('moodboard','stable')]};
  const guard=f.review.editorGuard(revoked.readKey,'revoke-race',f.time());
  assert.equal(f.db.prepare('SELECT '+guard.sql+' AS permitted').get(...guard.params).permitted,1);
  f.beforePersist(()=>f.review.revoke(revoked.revokeKey,'revoke-race'));
  await assert.rejects(f.review.save(revoked.readKey,pending),check(404,'review_not_found'));
  assert.equal(f.db.prepare('SELECT '+guard.sql+' AS permitted').get(...guard.params).permitted,0);
  // Simulate expiry passing before D1 executes the guarded UPDATE even with a
  // previously validated app clock. Nothing can be committed with that key.
  f.beforePersist(() => {
    f.db.prepare('UPDATE sb_hosted_review_links_v1 SET expires_at=? WHERE workspace_id=?').run(Date.now()-100,'expire-race');
  });
  await assert.rejects(f.review.save(expired.readKey,pending),check(404,'review_not_found'));
  for(const id of ['revoke-race','expire-race']) assert.deepEqual(f.read(id),{revision:0,snapshot});
});

test('approval request cannot supply unrelated fields, duplicates or a revocation parameter',async t=>{
  const f=fixture(t);f.add('validate',boards([card('stable')],[]));const share=await f.publish('validate');
  const item=ref('moodboard','stable');
  for(const value of [{approvals:[{...item,approved:false}]},{approvals:[item,item]},{approvals:[item],workspaceId:'another'},{approvals:[]}]) {
    await assert.rejects(f.review.save(share.readKey,value),check(422,'invalid_review'));
  }
  assert.equal(f.read('validate').revision,0);
});
