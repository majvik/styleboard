import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import { HOSTED_BOARDS, HostedRequestError, checkHostedWorkspace, makeHostedDraft, scopedStorage, withHostedDeadline } from '../src/hosted-workspace.ts';

function memory() {
  const values=new Map();
  return {values,getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
}
const media={id:'sample',version:'version-sample',kind:'image',url:'https://sample.example/a.jpg',gx:0,gy:0,gw:8,gh:8,approved:false};
const state=(revision=7)=>({workspace:{workspaceId:'known',revision,boards:{
  moodboard:{width:1920,height:1080,items:[media]},styleboard:{width:1920,height:1920,items:[]},
}}});
const board='styleboard:moodboard';
const canvas='sb:canvas:moodboard';
const position=x=>JSON.stringify([{...media,gx:x}]);
const size=(w=2560,h=1440)=>JSON.stringify({version:2,w,h});

test('hosted hydration is read-only; concurrent tab cannot clobber another tab’s whole draft or revision',()=>{
  const disk=memory();
  const first=makeHostedDraft(disk,state()), second=makeHostedDraft(disk,state());
  assert.equal(disk.values.size,0);
  first.storage.setItem(board,position(9));
  first.storage.setItem(canvas,size());
  assert.equal(second.isCurrent(),false);
  assert.equal(JSON.parse(second.storage.getItem(board))[0].gx,0,'do not silently restore the other tab into this editor');
  assert.throws(()=>second.storage.setItem(board,position(2)),{code:'local_draft_conflict'});
  assert.equal(second.setRevision(8,true),false);
  const reopened=makeHostedDraft(disk,state(12));
  assert.equal(reopened.revision(),7);
  assert.equal(reopened.storage.getItem(board),position(9));
  assert.equal(reopened.storage.getItem(canvas),size());
  assert.equal(disk.values.size,1,'board, dimensions and base version share one persisted record');
});

test('older dirty local format is read without overwriting it or upgrading its stale cloud base',()=>{
  const disk=memory(), legacy=scopedStorage(disk,'editor:known');
  legacy.setItem('draftDirty','1');legacy.setItem('baseRevision','4');legacy.setItem(board,position(16));
  const next=makeHostedDraft(disk,state(7));
  assert.equal(next.revision(),4);
  assert.equal(next.storage.getItem(board),position(16));
  assert.equal(disk.values.size,3);
  next.storage.setItem('styleboard:styleboard',JSON.stringify([{...media,mediaKey:'fixture',url:'https://sample.example/a.jpg?signature=fixture'}]));
  assert.equal(legacy.getItem(board),position(16));
  assert.equal([...disk.values.values()].some(v=>v.includes('?signature=')),false);
  const recovered=makeHostedDraft(disk,state(10));
  assert.equal(recovered.revision(),4);
  assert.equal(recovered.storage.getItem(board),position(16));
  assert.equal(JSON.parse(recovered.storage.getItem('styleboard:styleboard'))[0].url,'');
});

test('missing legacy revision or damaged envelope fail closed; quota keeps last disk snapshot and stage data',()=>{
  const invalid=memory(), v1=scopedStorage(invalid,'editor:known');
  v1.setItem('draftDirty','1');v1.setItem(board,position(9));
  const broken=makeHostedDraft(invalid,state());
  assert.equal(broken.isCurrent(),false);
  assert.throws(()=>broken.storage.setItem(board,position(3)),{code:'local_draft_conflict'});
  assert.equal(v1.getItem(board),position(9));
  const corrupt=memory();
  corrupt.setItem(broken.storageEventKey,'bad blob');
  assert.equal(makeHostedDraft(corrupt,state()).isCurrent(),false);

  const disk=memory(), initial=makeHostedDraft(disk,state());
  initial.storage.setItem(board,position(1));
  const reopened=makeHostedDraft({...disk,setItem(){throw new Error('Quota');}},state());
  assert.throws(()=>reopened.storage.setItem(board,position(2)),/Quota/);
  assert.equal(reopened.storage.getItem(board),position(1));
  assert.equal(initial.isCurrent(),true);
  assert.equal(reopened.version(),0);
  assert.equal(reopened.setRevision(8,true),false);
  assert.equal(makeHostedDraft(disk,state()).storage.getItem(board),position(1));
});

const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf-8');
const parsed=ts.createSourceFile('App.tsx', app, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let implementation;
function find(node){
  if(ts.isFunctionDeclaration(node)&&node.name?.text==='saveHostedWorkspace')implementation=node.getText(parsed);
  ts.forEachChild(node,find);
}
find(parsed);
assert.ok(implementation);
const compiled=ts.transpileModule(implementation+'\nsaveHostedWorkspace;', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
function harness(disk, send){
  const hosted=state(), hostedDraft=makeHostedDraft(disk,hosted);
  let prepared=null, unblock=null;
  const step=new Promise(resolve=>{unblock=resolve});
  const capt=[];
  const ref=current=>({current});
  const canvasByBoardRef=ref({moodboard:{w:1920,h:1080},styleboard:{w:1920,h:1920}});
  const save=runInNewContext(compiled,{
    HOSTED_BOARDS,HostedRequestError,checkHostedWorkspace,hosted,hostedDraft,
    workspaceLive:ref(true),hostedOperation:ref(false),setHostedBusy:()=>{},showToast:(...args)=>capt.push(args),
    boardRef:ref('moodboard'),itemsRef:ref([media]),canvasByBoardRef,
    projectId:'shared',projectStorageKey:(_,key)=>key,localStorage:hostedDraft.storage,mediaScope:hostedDraft.scope,
    saveBoard:()=>true,saveWorkspaceData:()=>true,parseSavedBackupBoard:raw=>JSON.parse(raw),
    containingCanvas:(_,x)=>x,uploadCache:ref(new Map()),buildHostedSave:async boards=>{prepared=boards;await step;return boards;},
    hostedRequest:send,onHostedRefresh:undefined,
  });
  return {save,hostedDraft,prepared:()=>prepared,unblock,capt,canvasByBoardRef};
}
test('real Save logic drops stale pre-upload request if a second tab changes the local draft',async()=>{
  const disk=memory(), second=makeHostedDraft(disk,state());
  let requests=0;
  const h=harness(disk,async()=>{requests++;throw Error('should not send')});
  const work=h.save();
  assert.ok(h.prepared());
  second.storage.setItem(board,position(9));
  h.unblock();await work;
  assert.equal(requests,0);
  assert.match(h.capt.at(-1)[0],/No cloud overwrite/);
  assert.equal(makeHostedDraft(disk,state()).storage.getItem(board),position(9));
});
test('real Save sends captured CAS revision and preserves later artboard edits for recovery and retry after connection failure',async()=>{
  const disk=memory();let calls=0;
  const h=harness(disk,async(op,payload,_,id)=>{
    assert.equal(op,'save');assert.equal(id,'known');assert.equal(payload.baseRevision,7);
    assert.equal(payload.boards.moodboard.width,1920);
    if(!calls++)throw new HostedRequestError('unavailable',503);
    return state(8);
  });
  const offline=h.save();
  h.hostedDraft.storage.setItem(canvas,size());
  h.canvasByBoardRef.current={...h.canvasByBoardRef.current,moodboard:{w:2560,h:1440}};
  h.unblock();await offline;
  assert.match(h.capt.at(-1)[0],/draft is still on this device/);
  assert.equal(makeHostedDraft(disk,state(9)).storage.getItem(canvas),size());
  assert.equal(h.hostedDraft.revision(),7);

  // A user retry from the still-open tab sends its newest explicit geometry, not the failed snapshot.
  const retry=harness(disk,async(op,payload)=>{
    assert.equal(op,'save');assert.equal(payload.baseRevision,7);assert.equal(payload.boards.moodboard.width,2560);
    return state(8);
  });
  retry.canvasByBoardRef.current={...retry.canvasByBoardRef.current,moodboard:{w:2560,h:1440}};
  const work=retry.save();
  retry.hostedDraft.storage.setItem(canvas,size(3200,1800));
  retry.canvasByBoardRef.current={...retry.canvasByBoardRef.current,moodboard:{w:3200,h:1800}};
  retry.unblock();await work;
  assert.match(retry.capt.at(-1)[0],/Later edits still need to be saved/);
  assert.equal(retry.hostedDraft.revision(),8);
  const recovered=makeHostedDraft(disk,state(10));
  assert.equal(recovered.revision(),8);
  assert.equal(recovered.storage.getItem(canvas),size(3200,1800));
});

test('hosted deadline aborts an unresponsive fetch and does not create a second request',async()=>{
  let signal,calls=0;
  await assert.rejects(()=>withHostedDeadline(current=>{
    signal=current;calls++;
    return new Promise((_,reject)=>current.addEventListener('abort',()=>reject(current.reason),{once:true}));
  },3),{code:'timeout'});
  assert.equal(calls,1);
  assert.equal(signal.aborted,true);
  assert.equal(await withHostedDeadline(async _=>17,500),17);
});

test('exact shared write overlap preserves both drafts in each tab through reload',()=>{
  const disk=memory(), tabA=memory(),tabB=memory();
  const first=makeHostedDraft(disk,state(),tabA);
  let injected=false;
  const concurrently={...disk,setItem(key,value){
    if(key===first.storageEventKey&&!injected){
      injected=true;
      first.storage.setItem(board,position(19)); // Exact other-tab write between compare and set.
      assert.equal(first.isCurrent(),true);
    }
    disk.setItem(key,value);
  }};
  const second=makeHostedDraft(concurrently,state(),tabB);
  second.storage.setItem(canvas,size());
  assert.equal(second.isCurrent(),true);
  assert.equal(first.isCurrent(),false);
  const reloadA=makeHostedDraft(disk,state(10),tabA), reloadB=makeHostedDraft(disk,state(10),tabB);
  assert.equal(reloadA.storage.getItem(board),position(19));
  assert.equal(reloadA.revision(),7);
  assert.equal(reloadA.isCurrent(),false);
  assert.throws(()=>reloadA.storage.setItem(board,position(22)),{code:'local_draft_conflict'});
  assert.equal(reloadB.storage.getItem(canvas),size());
  assert.equal(reloadB.isCurrent(),true);
});
test('older deployed app writing legacy keys after migration freezes mixed-version publication but preserves both drafts',()=>{
  const disk=memory(), tab=memory(), legacy=scopedStorage(disk,'editor:known');
  legacy.setItem('draftDirty','1');legacy.setItem('baseRevision','6');legacy.setItem(board,position(7));
  const current=makeHostedDraft(disk,state(),tab);
  current.storage.setItem(canvas,size());
  legacy.setItem(board,position(23));
  assert.equal(current.isRelatedStorageEvent('sb:hosted-v1:editor:known:'+board),true);
  assert.equal(current.isCurrent(),false);
  assert.equal(current.setRevision(8,true),false);
  const refresh=makeHostedDraft(disk,state(8),tab);
  assert.equal(refresh.isCurrent(),false);
  assert.equal(refresh.storage.getItem(canvas),size());
  assert.equal(refresh.storage.getItem(board),position(7));
  assert.equal(legacy.getItem(board),position(23));
});
test('unverified or wrong-workspace successful response never clears dirty client data',async()=>{
  for(const response of [
    {workspace:{revision:8}}, {...state(8),workspace:{...state(8).workspace,workspaceId:'other'}}, state(9),
  ]){
    const disk=memory();
    const h=harness(disk,async()=>response);
    h.hostedDraft.storage.setItem(board,position(42));
    const work=h.save();h.unblock();await work;
    assert.match(h.capt.at(-1)[0],/No confirmation arrived/);
    assert.equal(h.hostedDraft.revision(),7);
    assert.equal(makeHostedDraft(disk,state(9)).storage.getItem(board),position(42));
  }
});
test('unavailable tab journal does not claim durable hosted persistence',()=>{
  const disk=memory();
  const disabled=makeHostedDraft(disk,state(),null);
  assert.equal(disabled.isCurrent(),false);
  assert.throws(()=>disabled.storage.setItem(board,position(9)),{code:'local_draft_conflict'});
  assert.equal(disk.values.size,0);
});

test('visible hosted recovery makes one ZIP source with active edits and the inactive board from this tab',()=>{
  const current=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf-8');
  const section=current.slice(current.indexOf('  function buildLocalBackup('),current.indexOf('  async function prepareLocalBackup('));
  assert.ok(section.includes('function buildLocalBackup'));
  const code=ts.transpileModule(section+'\nbuildLocalBackup(true);',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const shared=memory(),tabA=memory(),tabB=memory();
  const a=makeHostedDraft(shared,state(),tabA);
  a.storage.setItem(board,position(11)); // Moodboard edits, then switch boards locally.
  const b=makeHostedDraft(shared,state(),tabB);
  b.storage.setItem(board,position(40)); // Other tab wins shared storage.
  const ref=current=>({current});
  const style={...media,id:'active-style'};
  const backup=runInNewContext(code,{
    hosted:state(),catalog:{projects:[],workspaces:[{id:'known',name:'Hosted sample'}]},
    SHARED_PROJECT:'shared',projectId:'shared',
    location:{origin:'https://sample.example'},hostedBackupReferences:items=>items,
    boardRef:ref('styleboard'),itemsRef:ref([style]),canvasByBoardRef:ref({moodboard:{w:1920,h:1080},styleboard:{w:1920,h:1920}}),
    localStorage:a.storage,projectStorageKey:(_,x)=>x,
    parseSavedBackupBoard:raw=>JSON.parse(raw),MAX_ARTBOARD_SIDE:65536,
    loadWorkspaceView:()=>({board:'styleboard',cameras:{}}),BOARD_KEYS:HOSTED_BOARDS,
    initializedCameraRef:ref({}),initialStyleboardEmptyRef:ref(false),
  });
  assert.equal(backup.workspaces[0].boards.moodboard.items[0].gx,11,'preserve only the inactive board version of the conflicted tab');
  assert.equal(backup.workspaces[0].boards.styleboard.items[0].id,'active-style');
});

test('shared quota failure locks older shared writes rather than discard the newer tab recovery journal',()=>{
  const disk=memory(),tab=memory();
  let reject=true;
  const limited={...disk,setItem(key,value){if(reject)throw new Error('shared quota');disk.setItem(key,value);}};
  const first=makeHostedDraft(limited,state(),tab);
  assert.throws(()=>first.storage.setItem(board,position(26)),/shared quota/);
  reject=false;
  assert.equal(first.isCurrent(),false);
  assert.throws(()=>first.storage.setItem(canvas,size()),{code:'local_draft_conflict'});
  const recovered=makeHostedDraft(limited,state(9),tab);
  assert.equal(recovered.storage.getItem(board),position(26));
  assert.equal(recovered.revision(),7);
  assert.equal(recovered.isCurrent(),false);
});
