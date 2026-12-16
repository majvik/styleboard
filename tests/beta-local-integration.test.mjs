import {insertStyleboard} from '../src/styleboard-masonry.ts';
import {playbackFields} from '../src/media-playback.ts';
import * as HOSTED from '../src/hosted-workspace.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {ModuleKind,ScriptTarget,transpileModule} from 'typescript';
import {BOARD_CARD_LIMIT,MAX_LOCAL_MEDIA_BYTES,makeBoardAddLimiter,makeWorkspaceWriteGuard,localMediaKind,boardExternalUrl,boardPasteTarget,parseSavedBackupBoard} from '../src/board-beta.ts';
import * as ZIP from '../src/export-zip.ts';
import * as ART from '../src/editor-artboard.ts';
import * as PROJECTS from '../src/projects.ts';
import {PROJECT_CATALOG_KEY,SHARED_PROJECT,loadProjectCatalog,projectStorageKey,recordProjectAction} from '../src/projects.ts';

const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
const compile=source=>transpileModule(source,{compilerOptions:{target:ScriptTarget.ES2020}}).outputText;
const backupApi={};
const backupSource=readFileSync(new URL('../src/project-backup.ts',import.meta.url),'utf8');
runInNewContext(transpileModule(backupSource,{compilerOptions:{module:ModuleKind.CommonJS,target:ScriptTarget.ES2022}}).outputText,{exports:backupApi,require:name=>({'./export-zip':ZIP,'./editor-artboard':ART,'./projects':PROJECTS,'./hosted-workspace.ts':HOSTED})[name]??assert.fail(`Unknown module ${name}`),Blob,TextDecoder,URL,setTimeout,clearTimeout});
const {ProjectBackupError,createProjectBackup,readProjectBackup,restoreProjectBackup}=backupApi;
const deferred=()=>{let resolve;const promise=new Promise(p=>{resolve=p;});return {resolve,promise};};
const card=(id='card')=>({id,kind:'image',url:'https://media.example/safe.gif',gx:0,gy:0,gw:4,gh:3,approved:false});
const stores=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)};};

test('99 parent cards plus competing files only decode/store one; another board has independent capacity', async () => {
  const count = {moodboard:99,styleboard:0};
  const reserve=makeBoardAddLimiter();
  const slot=reserve('moodboard',()=>count.moodboard,()=>true);
  assert.ok(slot?.canWrite());
  assert.equal(reserve('moodboard',()=>count.moodboard,()=>true),null);
  assert.ok(reserve('styleboard',()=>count.styleboard,()=>true));
  count.moodboard=100;
  assert.equal(slot.canWrite(),false);
  slot.release();

  const size=deferred(), staged=deferred();
  const itemsRef={current:Array.from({length:99},(_,i)=>card(String(i)))};
  const calls={decode:0,put:0,remove:[]};
  const ctx={
    mediaScope:undefined, reserveBoardAdd:{current:makeBoardAddLimiter()},BOARD_CARD_LIMIT,MAX_LOCAL_MEDIA_BYTES,localMediaKind,IDB_URL_PREFIX:'idb://',
    boardRef:{current:'styleboard'},boardSelectionEpochRef:{current:0},workspaceLive:{current:true},
    itemsRef, WRef:{current:240}, HRef:{current:240},moodShuffleIntensity:40,GUTTER:1,uid:()=> 'fresh-card',
    crypto:{randomUUID:()=> 'fresh-blob'}, URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}},
    probeLocalDimensions:async()=>{calls.decode++;return size.promise;}, cellsFromPxNoCrop:()=>({gw:4,gh:3}),
    idbPutBlob:async()=>{calls.put++;return staged.promise;},idbRemoveStagedMedia:async ids=>calls.remove.push(...ids),
    insertStyleboard,styleReveal:{current:null},setStyleDetail(){},reflowMoodboard:cards=>cards,setSelectedId(){},showToast(){},
    setItemsUndo:fn=>{itemsRef.current=fn(itemsRef.current);},
  };
  const source=app.slice(app.indexOf('  function beginBoardAdd()'),app.indexOf('  function shuffleFill()'));
  const add=runInNewContext(compile(source+'\naddMediaBlob;'),ctx);
  const file=new Blob(['fixture'],{type:'image/png'});
  const preparing=add(file);
  await add(file);
  assert.equal(calls.decode,1);
  assert.equal(calls.put,0);
  size.resolve({w:64,h:48});
  await new Promise(r=>setImmediate(r));
  assert.equal(calls.put,1);
  staged.resolve('fresh-blob');
  await preparing;
  assert.equal(itemsRef.current.length,100);
  assert.equal(itemsRef.current.at(-1).id,'fresh-card');
  assert.deepEqual(calls.remove,[]);
  // At capacity, a new File/Clipboard admission performs no extra work.
  await add(file);
  assert.equal(calls.decode,1);
  assert.equal(calls.put,1);
});

test('legacy over-limit boards are preserved and Undo may safely restore actual prior cards', () => {
  const legacy=Array.from({length:105},(_,i)=>card(String(i)));
  const itemsRef={current:legacy.slice(0,104)};
  assert.equal(makeBoardAddLimiter()('moodboard',()=>itemsRef.current.length,()=>true),null);
  const undo=app.slice(app.indexOf('  function restorePlayback('),app.indexOf('  function redoLast()'));
  const restored=runInNewContext(compile(undo+'\nundoLast;'),{
    playbackFields,itemsRef, historyRef:{current:[{items:legacy,canvas:{w:3840,h:2160}}]}, redoRef:{current:[]},
    boardRef:{current:'moodboard'}, markBoardEdit(){}, cloneSnap:items=>({items}), setBoardCanvas(){},setItems(){},
  });
  restored();
  assert.equal(itemsRef.current.length,105);
  assert.equal(itemsRef.current.at(-1).id,'104');
});

test('stale tab and failed quota never overwrite or claim persistence', () => {
  const storage=stores(),key='styleboard:moodboard';
  const make=(maySave=()=>true)=>makeWorkspaceWriteGuard(storage.getItem,(k,v)=>{
    if(!maySave())return false;
    storage.setItem(k,v);return true;
  });
  storage.setItem(key,'["original"]');
  const one=make(), two=make();
  one.read(key);two.read(key);
  assert.equal(one.write(key,'["first"]'),'saved');
  assert.equal(two.stale(key),true);
  assert.equal(two.write(key,'["second"]'),'conflict');
  assert.equal(storage.getItem(key),'["first"]');
  const quota=make(()=>false);quota.read(key);
  assert.equal(quota.write(key,'["retryable"]'),'unavailable');
  assert.equal(storage.getItem(key),'["first"]');
  storage.setItem(key,'bad source');
  const corrupt=make();corrupt.read(key,raw=>Array.isArray(JSON.parse(raw)));
  assert.equal(corrupt.write(key,'[]'),'unavailable');
  assert.equal(storage.getItem(key),'bad source');
  assert.match(app,/role="alert"[\s\S]*?Prepare recovery backup/);
  assert.match(app,/Retry save/);
});

test('only board-targeted paste can ingest; forms, modals and unrelated focus retain clipboard', () => {
  const board={closest:()=>null}, offBoard={closest:()=>null}, input={closest:()=>({})};
  const stage={contains:node=>node===board||node===input};
  assert.equal(boardPasteTarget(board,board,stage,false),true);
  assert.equal(boardPasteTarget({parentElement:board},null,stage,false),true);
  assert.equal(boardPasteTarget(offBoard,offBoard,stage,false),false);
  assert.equal(boardPasteTarget(input,input,stage,false),false);
  assert.equal(boardPasteTarget(board,input,stage,false),false);
  assert.equal(boardPasteTarget(board,board,stage,true),false);
  assert.equal(boardExternalUrl('https://user:pass@test.invalid/a'),null);
  assert.equal(boardExternalUrl('javascript:alert(1)'),null);
  assert.match(app,/if \(!clipboard \|\| event\.defaultPrevented \|\| !boardPasteTarget/);
  assert.match(app,/href=\{mediaFallback\} target="_blank"/);
});

test('a complete backup never misrepresents unreadable stored data as an empty board', () => {
  assert.deepEqual(parseSavedBackupBoard(null),[]);
  assert.throws(()=>parseSavedBackupBoard('bad JSON'));
  assert.throws(()=>parseSavedBackupBoard('{}'));
  for(const broken of ['[null]','["legacy placeholder"]',JSON.stringify([{...card(),gw:0}])])
    assert.throws(()=>parseSavedBackupBoard(broken),/Unreadable saved board/);
  const legitimate=card('older-tile');
  assert.deepEqual(parseSavedBackupBoard(JSON.stringify([legitimate])),[legitimate]);
  const written=[];
  const guard=makeWorkspaceWriteGuard(()=> '[null]',(...args)=>{written.push(args);return true;});
  guard.read('board',raw=>{parseSavedBackupBoard(raw);return true;});
  assert.equal(guard.write('board','[]'),'unavailable');
  assert.deepEqual(written,[]);

  assert.match(app,/const stored=parseSavedBackupBoard\(source\)/);
  assert.match(app,/prepareLocalBackup\(true\)[^>]*>Prepare recovery backup/);
  assert.match(app,/Recovery ZIP prepared for the current board only/);
  const id='p-'+'2'.repeat(24), storage=stores();
  storage.setItem(projectStorageKey(id,'styleboard:styleboard'),'not a stored board');
  const code=app.slice(app.indexOf('  function buildLocalBackup('),app.indexOf('  async function prepareLocalBackup('));
  const run=runInNewContext(compile(code+'\nbuildLocalBackup;'),{
    hosted:undefined,hostedDraft:undefined,localStorage:storage,loadProjectCatalog:()=>({projects:[],workspaces:[{id,name:'Board',archived:false,pinned:false}]}),
    projectId:id, boardRef:{current:'moodboard'},canvasByBoardRef:{current:{moodboard:{w:3840,h:2160},styleboard:{w:3840,h:3840}}},
    itemsRef:{current:[card()]}, parseSavedBackupBoard, projectStorageKey, ProjectBackupError, MAX_ARTBOARD_SIDE:65536,
    loadWorkspaceView:()=>({board:'moodboard',cameras:{}}), BOARD_KEYS:['moodboard','styleboard'],
    initializedCameraRef:{current:{}}, initialStyleboardEmptyRef:{current:false}, cameraRef:{current:{}},
  });
  assert.throws(()=>run(false),/No full backup was created/);
  const recovery=run(true).workspaces[0].boards;
  assert.equal(recovery.moodboard.items.length,1);
  assert.equal(recovery.styleboard.items.length,0);
  assert.equal(storage.getItem(projectStorageKey(id,'styleboard:styleboard')),'not a stored board');
});

test('actual owner backup and restore handlers keep local bytes and the existing workspace; no request to an original site', async()=>{
  let output, restored;
  const storage=stores(), tally=[];
  const familiar='p-'+'1'.repeat(24);
  recordProjectAction(storage,{kind:'new-workspace',id:familiar,projectId:null,name:'Existing',at:1_700_000_000_000});
  saveExisting();
  function saveExisting(){ storage.setItem(projectStorageKey(familiar,'styleboard:moodboard'),'existing untouched'); }
  const source={name:'Private Example',pinned:false,workspaces:[{
    id:familiar,name:'Recovered workspace',pinned:false,archived:false,editedAt:null,view:{board:'moodboard',cameras:{}},
    boards:{moodboard:{canvas:{w:3840,h:2160},items:[card(),{...card('video-a'),kind:'video',url:'idb://fake-video'}]},
      styleboard:{canvas:{w:3840,h:3840},items:[]}},
  }]};
  const funcs=app.slice(app.indexOf('  async function prepareLocalBackup('),app.indexOf('  async function connectLegacyCloud()'));
  const run=runInNewContext(compile(funcs+'\n({prepareLocalBackup,importLocalBackup});'),{
    mediaScope:undefined, buildLocalBackup:()=>source, backupOperation:{current:false},setBackupBusy(){},setSettingsOpen(){},workspaceLive:{current:true},
    createProjectBackup, readProjectBackup, restoreProjectBackup, ProjectBackupError,
    isIdbUrl:url=>url.startsWith('idb://'),idFromIdbUrl:url=>url.slice(6),
    idbGetBlob:async id=>{tally.push(id);return new Blob(['video original'],{type:'video/mp4'});},
    fetch:()=>assert.fail('must not fetch external source'), offerBackupDownload:(blob,name)=>{output={blob,name};},
    askEditor:async()=> 'confirmed',localStorage:storage,PROJECT_CATALOG_KEY,
    hostedDraft:undefined,demo:false,withProjectCatalogLock:PROJECTS.withProjectCatalogLock,navigator:{},idbOpen(){},IDB_STORE:'media',onBackupRestored:value=>{restored=value;},
    stageProjectBackupMedia:async(_open,_store,assets)=>{
      assert.equal(await [...assets.values()][0].text(),'video original');
      return {urls:new Map([...assets.keys()].map(k=>[k,'idb://fresh-video-id'])),rollback:async()=>{}};
    },showToast(_label,kind){assert.notEqual(kind,'err',_label);},
  });
  await run.prepareLocalBackup();
  assert.deepEqual(tally,['fake-video']);
  assert.match(output.name,/\.styleboard\.zip$/);
  await run.importLocalBackup(output.blob);
  assert.equal(restored.active,familiar);
  assert.equal(storage.getItem(projectStorageKey(familiar,'styleboard:moodboard')),'existing untouched');
  const fresh=loadProjectCatalog(storage).workspaces.find(w=>w.id!==familiar&&w.id!==SHARED_PROJECT);
  assert.match(storage.getItem(projectStorageKey(fresh.id,'styleboard:moodboard')),/idb:\/\/fresh-video-id/);
});

test('legacy review is explicit and cannot write without a previous backup and confirmation', async()=>{
  assert.match(app,/const \[cloudPass,setCloudPass\] = useState<string\|null>\(null\)/);
  assert.doesNotMatch(app,/remotePoll\(|remoteSave\(|sessionStorage\.(?:getItem|setItem)\(['"]sb:pass/);
  const scope=app.slice(app.indexOf('  async function explicitCloudSave'),app.indexOf('  async function changeOpenRouterConnection'));
  let sent=0, asked=0;
  const ctx={cloudPassRef:{current:'fixture'},cloudReview:{board:'moodboard',backupOffered:false},cloudOperation:{current:false},
    remoteSaveNow:async()=>{sent++;},askEditor:async()=>{asked++;},savingBoard:false};
  const fn=runInNewContext(compile(scope+'\nexplicitCloudSave;'),ctx);
  await fn('moodboard');
  assert.equal(asked,0);assert.equal(sent,0);
});
