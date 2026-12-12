import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JsxEmit, ScriptTarget, transpileModule } from 'typescript';
import { SHARE_API, getProjectShareRecord, loadProjectShare, prepareProjectShare, projectShareUrl, publicShareMediaUrl,
  publishProjectShare, readProjectShareRoute, revokeProjectShare, saveProjectShareRecord } from '../src/project-share.ts';

const readKey = 'r_' + 'V'.repeat(43), revokeKey = 'a_' + 'W'.repeat(43), expiresAt = '2032-01-08T00:00:00.000Z';
const record = { readKey, revokeKey, expiresAt };
const tile = url => ({ kind:'image', url, id:'never-publish-id', gx:2, gy:3, gw:5, gh:6, approved:true });
const board = (items = []) => ({ width:1920, height:1080, items });
const workspace = { name:'Research', boards:{moodboard:board([tile('https://image.example/a.png'),tile('idb:device-only'),
  tile('https://files.example/secret.png?token=credential')]),styleboard:board()} };
const prepared = prepareProjectShare('Project', [workspace], 16);
const compile = source => transpileModule(source, {compilerOptions:{target:ScriptTarget.ES2020,jsx:JsxEmit.React}}).outputText;
const el = (type, props, ...children) => ({type, props, children});

test('share snapshot keeps geometry and blanks local, private or signed media without copying IDs or tokens', () => {
  for (const url of ['http://image.example/a','https://user:pass@image.example/a','https://127.0.0.1/a',
    'https://preview.local/a','https://image.example/tokens/my-key','https://image.example/?key=signed','https://image.example/#opaque']) {
    assert.equal(publicShareMediaUrl(url),null,url);
  }
  assert.equal(prepared.unavailable,2);
  assert.deepEqual(prepared.snapshot.workspaces[0].boards.moodboard.items.map(i=>i.url),['https://image.example/a.png',null,null]);
  assert.deepEqual(prepared.snapshot.workspaces[0].boards.moodboard.items[0],{kind:'image',url:'https://image.example/a.png',x:32,y:48,w:80,h:96,approved:true});
  assert.doesNotMatch(JSON.stringify(prepared.snapshot), /credential|never-publish-id|device-only/);
});

test('share endpoint uses same-site scoped capabilities, never sends URL fragments, and revocation is independent of reading', async () => {
  const calls = [];
  const json = (body,status=200) => new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
  const fetcher = async (path, init) => {
    calls.push({path,init});
    if (init.method==='POST') return json(record,201);
    if (init.method==='GET') return json({snapshot:prepared.snapshot,expiresAt});
    return new Response(null,{status:204});
  };
  assert.deepEqual(await publishProjectShare(prepared.snapshot,fetcher),record);
  assert.equal(await loadProjectShare(readKey,undefined,fetcher).then(r=>r.snapshot.name),'Project');
  await revokeProjectShare(revokeKey,fetcher);
  assert.deepEqual(calls.map(c=>c.init.headers.Authorization),[undefined,'Bearer '+readKey,'Bearer '+revokeKey]);
  for (const {path,init} of calls) {
    assert.equal(path,SHARE_API);
    assert.equal(init.redirect,'error');
    assert.equal(init.credentials,'omit');
    assert.equal(init.referrerPolicy,'no-referrer');
  }
  const link = projectShareUrl('https://user:pass@styleboard.example/?temporary=secret#old',readKey);
  assert.equal(link,'https://styleboard.example/#project='+readKey);
  assert.equal(readProjectShareRoute(new URL(link).hash),readKey);
  assert.equal(readProjectShareRoute('#project=invalid'),null);
  await assert.rejects(loadProjectShare('invalid',undefined,fetcher));
  assert.equal(calls.length,3);
  const local=new Map(), storage={getItem:k=>local.get(k),setItem:(k,v)=>local.set(k,v)};
  assert.equal(saveProjectShareRecord(storage,'f-a',record),true);
  assert.deepEqual(getProjectShareRecord(storage,'f-a',Date.parse('2032-01-02')),record);
  assert.equal(getProjectShareRecord(storage,'f-a',Date.parse('2032-01-08')),null);
});

test('the actual App drafts only the selected folder and dispatches any share route before authoring can mount', () => {
  const app = readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const rootSource = app.slice(app.lastIndexOf('export default function App()')).replace('export default ','');
  for(const [hash, expected] of [['', 'Editor'], ['#project='+readKey,'Viewer'], ['#project=broken','Viewer']]){
    const root=runInNewContext(compile(rootSource+'\nApp;'),{
      useRef:value=>({current:value}),useState:init=>[typeof init==="function"?init():init,()=>{}],useEffect:()=>{},readProjectShareRoute,readHostedReviewRoute:()=>undefined,localAuthoringHost:()=>true,location:{hash},
      React:{createElement:el},ProjectShareViewer:'Viewer',AuthoringApp:'Editor',
    });
    assert.equal(root().type,expected);
  }
  const planSource=app.slice(app.indexOf('  function prepareShareDialog'),app.indexOf('  const canProjectCommand'));
  let ui;
  const reads=[];
  const apply=runInNewContext(compile(planSource+'\nprepareShareDialog;'),{
    loadProjectCatalog:()=>({projects:[{id:'one',name:'Project'},{id:'other',name:'Private other'}],
      workspaces:[{id:'active',projectId:'one',name:'Live'}, {id:'archived',projectId:'one',name:'Do not publish',archived:true},
        {id:'outside',projectId:'other',name:'Do not publish'},{id:'unfiled',projectId:null,name:'Do not publish'}]}),
    localStorage:{},getProjectShareRecord:()=>null,setSharing:value=>{ui=value;},showToast:()=>assert.fail('preparation unexpectedly rejected'),
    projectId:'active',boardRef:{current:'styleboard'},canvasByBoardRef:{current:{moodboard:{w:1920,h:1080},styleboard:{w:1920,h:1080}}},
    itemsRef:{current:[tile('https://image.example/current.png')]},loadBoard:(key,id)=>{reads.push([key,id]);return [];},
    effectiveMediaKind:item=>item.kind,prepareProjectShare,ProjectShareError:Error,GRID:16,SHARED_PROJECT:'shared',
  });
  apply('one');
  assert.deepEqual(reads,[['moodboard','active']]);
  assert.equal(JSON.stringify(ui.draft.ids),'["active"]');
  assert.equal(ui.draft.snapshot.workspaces[0].boards.styleboard.items[0].url,'https://image.example/current.png');
  assert.doesNotMatch(JSON.stringify(ui),/Do not publish|Private other/);
});

test('the actual owner dialog waits for explicit action and confirmed creation, and reports denied clipboard honestly', async () => {
  const code=readFileSync(new URL('../src/ProjectShareDialog.tsx',import.meta.url),'utf8').replace(/^import .*$/gm,'').replace(/^export /gm,'');
  const states=[], writes=[];
  let cursor=0, confirm, publishCount=0;
  const props={projectName:'Project',draft:{snapshot:prepared.snapshot,workspaces:1,total:3,unavailable:2,includesShared:false},current:null,
    onPublish:()=>{publishCount++;return new Promise(resolve=>{confirm=()=>{props.current=record;resolve({record,remembered:true});};});},
    onRevoke(){},onClose(){}};
  const Owner=runInNewContext(compile(code+'\nProjectShareDialog;'),{
    React:{createElement:el,Fragment:'Fragment'}, modal:null, Modal:'Modal',Button:'Button',Input:'Input', SHARE_DAYS:7, SHARE_BOARDS:['moodboard','styleboard'],
    ProjectShareError:Error,projectShareUrl,location:{href:'https://styleboard.example/'},
    navigator:{clipboard:{writeText:async url=>{writes.push(url);throw new Error('denied');}}},
    useRef(initial){const i=cursor++;return states[i]??(states[i]={current:initial});},
    useState(initial){const i=cursor++;if(!(i in states))states[i]=initial;return [states[i],next=>{states[i]=next;}];},
  });
  const render=()=>{cursor=0;return Owner(props);};
  const button=(tree,label)=>tree?.type==='Button'&&tree.children.includes(label)?tree:
    [...(tree?.children??[]),tree?.props?.footer].filter(child=>child&&typeof child==='object').map(child=>button(child,label)).find(Boolean);
  const first=render();
  assert.equal(publishCount,0);
  button(first,'Review what’s included').props.onClick();
  assert.match(JSON.stringify(render()), /https:\/\/image\.example\/a\.png/);
  assert.doesNotMatch(JSON.stringify(render()), /credential|device-only|"href":/);
  assert.equal(publishCount,0);
  button(first,'Create and copy link').props.onClick();
  assert.equal(publishCount,1);
  assert.deepEqual(writes,[]);
  confirm();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,['https://styleboard.example/#project='+readKey]);
  const rendered=JSON.stringify(render());
  assert.match(rendered,/Clipboard access is unavailable/);
  assert.doesNotMatch(rendered,/Link copied/);
});
