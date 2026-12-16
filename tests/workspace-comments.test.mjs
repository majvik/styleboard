import test from 'node:test';
import assert from 'node:assert/strict';
import { localWorkspaceComments, postedComment, readCommentPage } from '../src/workspace-comments.ts';
import { PROJECT_CATALOG_KEY, WORKSPACE_COMMENTS_KEY, projectStorageKey, recordProjectAction } from '../src/projects.ts';
import { localCardComments, relativePoint } from '../src/comment-anchors.ts';

function memory() {
  const values = new Map();
  return { getItem:key=>values.get(key) ?? null, setItem:(key,value)=>values.set(key,value), removeItem:key=>values.delete(key) };
}
const draft = { board:'moodboard', author:'Test Author', text:'One\n<Two>', shareExpiresAt:null };
const guest = { board:'moodboard', author:'Owner', text:'Guest text', role:'guest', shared:true, id:'1', createdAt:1 };

test('local notes survive a fresh read without editing board snapshots, and disappear with their own workspace',async()=>{
  const storage=memory(), id='p-'+'2'.repeat(24);
  recordProjectAction(storage,{kind:'new-workspace',id,at:1,projectId:null,name:'Second'});
  const catalog=storage.getItem(PROJECT_CATALOG_KEY);
  const event=await localWorkspaceComments(storage,id,draft);
  assert.equal(event.comment.role,'local');
  assert.equal(event.comment.shared,false);
  assert.equal(event.comment.text,draft.text);
  await localWorkspaceComments(storage,id,{...draft,board:'styleboard',text:'Second'});
  assert.deepEqual((await localWorkspaceComments(storage,id)).comments.map(row=>row.board),['moodboard','styleboard']);
  assert.deepEqual((await localWorkspaceComments(storage,'shared')).comments,[]);
  assert.equal(storage.getItem(PROJECT_CATALOG_KEY),catalog);
  assert.equal(storage.getItem(projectStorageKey(id,'styleboard:moodboard')),null);
  recordProjectAction(storage,{kind:'delete-workspace',id});
  await assert.rejects(()=>localWorkspaceComments(storage,id,draft));
  assert.equal(storage.getItem(projectStorageKey(id,WORKSPACE_COMMENTS_KEY)),null);
});

test('damaged, full or unavailable local storage never yields a false receipt or silently drops older notes',async()=>{
  const storage=memory();
  storage.setItem(WORKSPACE_COMMENTS_KEY,'broken');
  await assert.rejects(()=>localWorkspaceComments(storage,'shared',draft));
  assert.equal(storage.getItem(WORKSPACE_COMMENTS_KEY),'broken');
  storage.removeItem(WORKSPACE_COMMENTS_KEY);
  await assert.rejects(()=>localWorkspaceComments({...storage,setItem(){}},'shared',draft));
  await assert.rejects(()=>localWorkspaceComments(storage,'shared',{...draft,text:' '}));
  const {comment}=await localWorkspaceComments(storage,'shared',draft);
  const full=JSON.stringify(Array.from({length:200},(_,i)=>({...comment,id:String(i)})));
  storage.setItem(WORKSPACE_COMMENTS_KEY,full);
  await assert.rejects(()=>localWorkspaceComments(storage,'shared',draft),{code:'local_limit'});
  assert.equal(storage.getItem(WORKSPACE_COMMENTS_KEY),full);
});

test('Review only accepts shared records in the current audience; display names never imply a role',()=>{
  const page={comments:[guest],shareExpiresAt:123};
  assert.equal(readCommentPage(page,'guest').comments[0].role,'guest');
  assert.throws(()=>readCommentPage({...page,shareExpiresAt:null},'guest'));
  assert.throws(()=>readCommentPage({...page,comments:[{...guest,shared:false}]},'guest'));
  assert.throws(()=>readCommentPage(page,'local'));
  const submission={author:guest.author,text:guest.text,board:guest.board,shareExpiresAt:123};
  assert.equal(postedComment({comment:guest},'guest',submission).role,'guest');
  assert.throws(()=>postedComment({comment:guest},'owner',submission));
  assert.throws(()=>postedComment({comment:guest},'guest',{...submission,board:'styleboard'}));
  assert.throws(()=>postedComment({comment:{...guest,shared:false}},'guest',submission));
});

test('anchors are tile relative across zoom, viewport origin, and resize',()=>{
  assert.deepEqual(relativePoint(80,90,{left:50,top:50,width:100,height:100}),{x:.3,y:.4});
  assert.deepEqual(relativePoint(151,205,{left:91,top:125,width:200,height:200}),{x:.3,y:.4});
  assert.deepEqual(relativePoint(80,90,{left:89,top:85,width:3,height:0}),{x:0,y:.5});
});

test('same board may have multiple independent pins per card, with distinct replies and old unanchored notes safe',async()=>{
  const storage=memory(), id='shared';
  const base={...draft,board:'moodboard',cardId:'a',x:.3,y:.6};
  await localWorkspaceComments(storage,id,draft);
  const a={board:'moodboard',cardId:'a'}, b={board:'moodboard',cardId:'b'};
  const one=(await localCardComments(storage,id,a,base)).comment;
  const two=(await localCardComments(storage,id,a,{...base,x:.7,text:'second thread'})).comment;
  const three=(await localCardComments(storage,id,b,{...base,cardId:'b',text:'other card'})).comment;
  assert.notEqual(one.threadId,two.threadId);
  assert.notEqual(two.threadId,three.threadId);
  assert.equal((await localCardComments(storage,id,{board:'moodboard'})).pins.length,3);
  assert.equal((await localCardComments(storage,id)).comments.length,1);
  assert.deepEqual((await localCardComments(storage,id,a)).comments,[]);
  const scope={...a,threadId:one.threadId};
  const reply=(await localCardComments(storage,id,scope,{...base,threadId:one.threadId,text:'reply'})).comment;
  assert.equal(reply.threadId,one.threadId);
  await assert.rejects(()=>localCardComments(storage,id,scope,{...base,x:.4,threadId:one.threadId}));
  assert.deepEqual((await localCardComments(storage,id,scope)).comments.map(row=>row.text),[draft.text,'reply']);
  assert.deepEqual((await localCardComments(storage,id,{...b,threadId:one.threadId})).comments,[]);
});
