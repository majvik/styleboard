import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as projects from '../src/projects.ts';
import { blankEditorPanelHit, listenForOutsidePanelTap } from '../src/outside-panel-dismiss.ts';
import { hasApprovedStyleboardReferences,isDesignPreviewEligible } from '../src/design-export.ts';
import { designButtonMode } from '../src/styleboard-ai.ts';
import { consumeHostedReviewHandoff, navigateReviewToEditor } from '../src/hosted-review-handoff.ts';

const require = createRequire(import.meta.url);
const read = name => readFileSync(new URL('../src/' + name,import.meta.url),'utf8');
const app = ts.createSourceFile('App.tsx',read('App.tsx'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const print = node => node?.getText(app);
const findApp = match => {
  let found;
  function visit(node){ if(!found && match(node))found=node; if(!found)ts.forEachChild(node,visit); }
  visit(app);assert.ok(found,'actual App entrypoint missing');return print(found);
};
const attr = (node,name,value) => node.attributes.properties.some(a=>ts.isJsxAttribute(a)
  && print(a.name)===name && ts.isStringLiteral(a.initializer) && a.initializer.text===value);
const launcher=(name)=>findApp(n=>ts.isJsxSelfClosingElement(n)&&print(n.tagName)==='Button'&&attr(n,'aria-label',name));
const outsideEffect=findApp(n=>ts.isCallExpression(n)&&print(n.expression)==='useEffect'&&print(n.arguments[0]).includes('listenForOutsidePanelTap'));
const settingsModal=findApp(n=>ts.isJsxElement(n)&&print(n.openingElement.tagName)==='Modal'&&print(n.openingElement.attributes).includes('sb-settings-window'));
const tsx = source => ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const expressionCode = new Map();
const evalTsx=(source,globals={})=>{
  if(!expressionCode.has(source))expressionCode.set(source,tsx('('+source+');'));
  return runInNewContext(expressionCode.get(source),{require,exports:{},...globals});
};
const flatten=(element)=>{
  if(Array.isArray(element))return element.flatMap(flatten);
  if(!element||typeof element!=='object')return [];
  return [element,...flatten(element.props?.children ?? element.children)];
};
const controls=(tree,label)=>flatten(tree).find(n=>n.props?.['aria-label']===label);
const glass=require('glisse');
const saveGlobals = { Button:glass.Button, StyleboardIcon:()=>null };
function listenerTarget(props={}) {
  const listeners=new Map();
  return {...props,listeners,addEventListener(name,fn){const set=listeners.get(name)??new Set();set.add(fn);listeners.set(name,set);},
    removeEventListener(name,fn){listeners.get(name)?.delete(fn);if(!listeners.get(name)?.size)listeners.delete(name);},
    dispatch(name,event={}){for(const fn of [...(listeners.get(name)??[])])fn(event);}};
}

test('actual editor launchers and completed outside taps repeatedly dismiss both empty and occupied Demo drawers without swallowing input',()=>{
  for(const occupied of [false,true]){
    const document=listenerTarget();
    const stage={getBoundingClientRect:()=>({left:8,top:16,width:500,height:340})};
    let projectsOpen=false, settingsOpen=false, cleanup;
    const onProjectsOpen=next=>{projectsOpen=next;};
    const setSettingsOpen=next=>{settingsOpen=next;};
    const shadow={
      blank:{closest:s=>s==='.sb-canvas-viewport'?stage:null},
      control:{closest:s=>s.includes('#sb-projects-panel')?{}:s==='.sb-canvas-viewport'?stage:null},
      popup:{closest:s=>s.includes('#sb-project-action-popup')?{}:null},
      settings:{closest:s=>s==='dialog'||s==='.lg-dialog-card'?{}:null},
      scrim:{closest:s=>s==='dialog.sb-settings-window .lg-dialog-scrim'||s==='dialog'?{}:null},
    };
    const panelBlankHit=event=>blankEditorPanelHit(event,stage,point=>occupied&&point.x>=100?{id:'synthetic-detail'}:null);
    const render=()=>{
      cleanup?.();
      const noop=()=>{};
      const state={projectsOpen,settingsOpen,onProjectsOpen,setSettingsOpen,document,panelBlankHit,listenForOutsidePanelTap,
        useEffect:effect=>{cleanup=effect();},projectsButtonRef:{current:{focus:noop}},Folder:()=>null,...saveGlobals,
        ...glass,focusSettingsTitle:noop,WorkspaceSettingsContent:()=>null,settingsRole:'demo',onHostedLock:undefined,designStatus:{state:'unavailable'},
        designChecking:false,settingsBusy:false,backupBusy:false,readyBackup:null,legacyWorkspace:false,
        changeOpenRouterConnection:noop,prepareLocalBackup:noop,importLocalBackup:noop,hosted:false,backupPicker:{current:null}};

      evalTsx(outsideEffect,state);
      return {projects:evalTsx(launcher('Projects'),state),settings:evalTsx(launcher('Settings'),state),
        modal:settingsOpen?evalTsx(settingsModal,state):null};
    };
    const step=(event,target,x=30,extra={})=>document.dispatch(event,{target,clientX:x,clientY:35,button:0,pointerId:1,isPrimary:true,detail:1,
      preventDefault(){assert.fail('outside capture must not consume the tap');},stopPropagation(){assert.fail('outside capture must not stop propagation');},...extra});
    const tap=(target,x,extra={})=>{step('pointerdown',target,x,extra);step('pointerup',target,x,extra);step('click',target,x,extra);};
    for(let loop=0;loop<6;loop++){
      render().projects.props.onClick();
      assert.equal(render().projects.props['aria-expanded'],true);
      if(occupied){tap(shadow.blank,140);assert.equal(projectsOpen,true,'overview hit is still a card');}
      tap(shadow.control);tap(shadow.popup);tap(shadow.blank,30,{detail:0});
      step('pointerdown',shadow.blank);step('pointermove',shadow.blank,110);step('pointerup',shadow.blank);step('click',shadow.blank);
      assert.equal(projectsOpen,true,'panel/portal/synthetic keyboard click/drag are protected');
      tap(shadow.blank,30,{pointerType:'touch'});
      assert.equal(render().projects.props['aria-expanded'],false);
      assert.equal(document.listeners.size,0);
      render().settings.props.onClick();
      const opened=render();
      assert.equal(opened.settings.props['aria-expanded'],true);
      assert.ok(opened.modal);
      if(!occupied&&!loop)assert.equal((renderToStaticMarkup(opened.modal).match(/<dialog/g)||[]).length,1);
      tap(shadow.settings);assert.equal(settingsOpen,true);
      if(loop%2===0)tap(shadow.scrim,30,{pointerType:'touch'});
      else opened.modal.props.onOpenChange(false); // Native Glisse Cancel/Escape and Done use the same controlled exit.
      const closed=render();
      assert.equal(closed.settings.props['aria-expanded'],false);
      assert.equal(closed.modal,null);
      assert.equal(document.listeners.size,0,'closed editors leave no listeners');
    }
  }
});

const fakeLock={hostedBrowserLocked:()=>false,HOSTED_BROWSER_LOCK:'fixture-lock',hostedSessionDeadline:()=>Date.now()+60_000};
const load=(name,modules,globals={})=>{
  const exports={};
  runInNewContext(tsx(read(name)),{exports,require:id=>modules[id]??(id==='./hosted-owner-lock'?fakeLock:id.endsWith('.css')?{}:require(id)),...globals});
  return exports;
};
const equalDeps=(a,b)=>a&&b&&a.length===b.length&&a.every((x,i)=>Object.is(x,b[i]));
function hooks() {
  let index=0,fresh=[],slots=[];
  const effects=[];
  return {
    react:{...React,
      useState(initial){const i=index++;if(!(i in slots))slots[i]=typeof initial==='function'?initial():initial;
        return [slots[i],value=>{slots[i]=typeof value==='function'?value(slots[i]):value;}];},
      useRef(initial){const i=index++;return slots[i]??={current:initial};},
      useCallback(fn,deps){const i=index++;if(!equalDeps(deps,slots[i]?.deps))slots[i]={deps,fn};return slots[i].fn;},
      useSyncExternalStore(_subscribe, getSnapshot){return getSnapshot();},
      useEffect(fn,deps){const i=index++;if(!equalDeps(deps,slots[i]?.deps))fresh.push({i,fn,deps});},
    },
    render(fn,attach){index=0;fresh=[];const node=fn();attach?.(node);for(const e of fresh){
      const old=slots[e.i];old?.clean?.();
      const value={...e,clean:e.fn()};slots[e.i]=value;effects[e.i]=value;
    }return node;},
    restartEffects(){for(const effect of effects)effect?.clean?.();for(const e of effects)if(e)e.clean=e.fn();},
    unmount(){for(const e of effects)e?.clean?.();slots=[];effects.length=0;},
  };
}
const tick = () => new Promise(resolve=>setImmediate(resolve));

test('actual ProjectPanel creates a native ReactDOM portal; keyboard and outside-pointer close it without opening a workspace',()=>{
  const h=hooks(), calls=[];
  class Node {
    constructor(name,parent){this.name=name;this.parent=parent;}
    contains(target){for(let n=target;n;n=n.parent)if(n===this)return true;return false;}
    focus(){doc.activeElement=this;calls.push(this.name);}
    getBoundingClientRect(){return {top:140,bottom:174,right:310};}
  }
  const body=Object.assign(new Node('body'),{nodeType:1});
  const win=listenerTarget({innerWidth:1280,innerHeight:900});
  const fakePanel=Object.assign(new Node('panel',body),listenerTarget(),{querySelectorAll:()=>[]});
  const fakePopup=new Node('popup',body), first=new Node('first action',fakePopup), anchor=new Node('anchor',fakePanel);
  fakePopup.querySelector=()=>first;
  const launcher=new Node('launcher',body);
  const doc=listenerTarget({body,activeElement:launcher});
  const {ProjectPanel}=load('ProjectPanel.tsx',{react:h.react,'./projects':projects},{window:win,document:doc,Node});
  const catalog={version:2,active:'workspace',projects:[],workspaces:[
    {id:'workspace',projectId:null,name:'Synthetic workspace',pinned:false,archived:false,editedAt:null,openedAt:null}]};
  const tree=()=>h.render(()=>ProjectPanel({catalog,onCommand:action=>calls.push(action),onClose:()=>calls.push('closed')}),root=>{
    for(const el of flatten(root)){
      const id=el.props?.id;
      if(id==='sb-projects-panel')el.ref.current=fakePanel;
      if(id==='sb-project-action-popup')el.ref.current=fakePopup;
    }
  });
  const menuOf=root=>flatten(root).find(x=>x.$$typeof===Symbol.for('react.portal'));
  for(let count=0;count<4;count++){
    let root=tree();let intercepted=0;
    assert.equal(menuOf(root),undefined);
    controls(root,'Synthetic workspace').props.onKeyDown({shiftKey:true,key:'F10',currentTarget:anchor,
      preventDefault(){intercepted++;},stopPropagation(){intercepted++;}});
    root=tree();
    const portal=menuOf(root);
    assert.equal(portal.containerInfo,body);
    assert.equal(doc.activeElement,first);
    doc.dispatch('pointerdown',{target:first});
    assert.ok(menuOf(tree()),'inside portal is not outside pointer');
    if(count%2===0){
      portal.children.props.onKeyDown({key:'Escape',preventDefault(){intercepted++;},stopPropagation(){intercepted++;}});
      assert.equal(doc.activeElement,anchor);
      assert.equal(intercepted,4);
    }else{
      doc.dispatch('pointerdown',{target:new Node('outside',body)});
      assert.equal(intercepted,2);
    }
    assert.equal(menuOf(tree()),undefined);
    assert.equal(doc.listeners.size,0);
    assert.equal(win.listeners.size,0);
  }
  assert.equal(calls.filter(x=>typeof x==='object'||x==='closed').length,0);
  h.unmount();
});

test('authorized Review handoff survives only an ordinary owner open and is consumed just once under effect replay',async()=>{
  const key='r2_'+'Z'.repeat(43);
  const records=new Map();
  const calls=[], hrefs=[];
  const browsing={location:{replace:url=>hrefs.push(url)},sessionStorage:{
    getItem:k=>records.get(k)??null,setItem:(k,value)=>records.set(k,value),removeItem:k=>records.delete(k)}};
  const linked='workspace-1';
  navigateReviewToEditor(linked,'styleboard',[{board:'styleboard',id:'approved',version:'version-123456789'}],browsing);
  assert.deepEqual(hrefs,['/?workspace=workspace-1']);
  assert.doesNotMatch([...records.values()].join(''),new RegExp(key));
  const owner={initial:{workspace:{workspaceId:linked}}};
  let authorized=false, consumes=0;
  const h=hooks();
  const {HostedAccess}=load('HostedAccess.tsx',{react:h.react,'./hosted-workspace':{
    HostedRequestError:Error,
    hostedRequest:async op=>{calls.push(op);assert.equal(op,'session');return {status:authorized?'editor':'gate'};},
    loadHostedOwnerEntry:async id=>{assert.ok(authorized);assert.equal(id,linked);calls.push('owner workspace');return owner;},
  },'./hosted-review-handoff':{consumeHostedReviewHandoff:(id)=>{consumes++;return consumeHostedReviewHandoff(id,Date.now(),browsing);}}},
  {window:listenerTarget({location:{search:'?workspace='+linked},setTimeout:()=>1,clearTimeout(){}}),document:listenerTarget(),URLSearchParams});
  const props={editor:value=>React.createElement('section',{'data-owner':value},'Editor'),
    demo:()=>React.createElement('section',{'data-demo':true},'Demo')};
  h.render(()=>HostedAccess(props));await tick();
  const gate=h.render(()=>HostedAccess(props));
  assert.ok(flatten(gate).some(n=>n.props?.id==='hosted-password'));
  assert.equal(records.size,1);
  assert.deepEqual(calls,['session']);
  assert.equal(consumes,0);
  h.unmount();
  authorized=true;
  h.render(()=>HostedAccess(props));h.restartEffects();await tick();
  const loaded=h.render(()=>HostedAccess(props)).props['data-owner'];
  assert.equal(loaded.initial.workspace.workspaceId,linked);
  assert.equal(loaded.initial.board,'styleboard');
  assert.deepEqual(loaded.initial.pending,[{board:'styleboard',id:'approved',version:'version-123456789'}]);
  assert.equal(consumes,1);
  assert.equal(records.size,0);
  assert.equal(hrefs.length,1);
  assert.ok(calls.filter(x=>x==='owner workspace').length>=1);
  h.unmount();
});

test('actual desktop Export button is absent on Moodboard, disabled on no approvals/busy, and never presents AI for Demo/link-only',()=>{
  const modeDecl=findApp(n=>ts.isVariableDeclaration(n)&&print(n.name)==='designMode');
  const modeCode=modeDecl.slice(modeDecl.indexOf('=')+1);
  const jsx=findApp(n=>ts.isBinaryExpression(n)&&n.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken
    && ts.isJsxElement(n.right)&&print(n.right.openingElement.attributes).includes('data-design-mode'));
  const visual=(opts)=>{
    const scope={effectiveMediaKind:item=>item.kind,hosted:false,isDesignPreviewEligible,hasApprovedStyleboardReferences,designButtonMode,exportApprovedDesign:()=>assert.fail('network test'),...saveGlobals,
      board:'styleboard',items:[],designAllowed:true,designStatus:{state:'ready'},exportingBoard:false,...opts};
    scope.designMode=evalTsx(modeCode,scope);
    const node=evalTsx(jsx,scope);
    return node&&renderToStaticMarkup(node);
  };
  const image={kind:'image',id:'a',approved:true,url:'idb://offline-fixture'};
  const site={kind:'site',id:'b',approved:true,url:'https://example.invalid/'};
  assert.equal(visual({board:'moodboard',items:[image]}),false);
  assert.match(visual({items:[image]}),/data-design-mode="design"[^>]*>.*design\.md/s);
  for(const options of [{items:[site]},{items:[image],designAllowed:false},{items:[image],designStatus:{state:'daily'}}]){
    const markup=visual(options);
    assert.match(markup,/data-design-mode="archive"/);
    assert.match(markup,/Download ZIP of approved media and links/);
    assert.doesNotMatch(markup,/\bdisabled=""|Generate design\.md/);
  }
  assert.match(visual({items:[{...image,approved:false}]}),/disabled=""/);
  assert.match(visual({items:[image],exportingBoard:true}),/disabled=""/);
});


test('Escape on the still-focused Projects launcher closes only the open drawer and has no effect when closed',()=>{
  let open=false, focus='launcher', prevented=0, stopped=0;
  const build=()=>evalTsx(launcher('Projects'),{...saveGlobals,Folder:()=>null,projectsOpen:open,
    projectsButtonRef:{current:{focus(){focus='launcher';}}},onProjectsOpen:next=>{open=next;}});
  build().props.onClick();
  const trigger=build();
  assert.equal(trigger.props['aria-expanded'],true);
  assert.equal(focus,'launcher','keyboard activation begins with focus on its own button');
  assert.equal(typeof trigger.props.onKeyDown,'function','Escape never reaches the sibling panel when the launcher keeps focus');
  const press=(key,element=build())=>element.props.onKeyDown({key,preventDefault(){prevented++;},stopPropagation(){stopped++;}});
  press('Tab',trigger);assert.equal(open,true);
  press('Escape',trigger);assert.equal(open,false);assert.equal(focus,'launcher');
  assert.deepEqual([prevented,stopped],[1,1]);
  press('Escape');assert.deepEqual([prevented,stopped],[1,1]);
});


test('the same Review draft crosses desktop, tablet and phone without exposing a cloud Editor action or losing approvals',async()=>{
  const screen={compact:false,tablet:false};
  const win=listenerTarget({setInterval:()=>1,clearInterval(){}});
  const doc=listenerTarget({hidden:false});
  const h=hooks(), calls=[];
  const compact=load('CompactBoardControls.tsx',{});
  const key='r2_'+'Q'.repeat(43);
  const card=(id)=>({id,version:'version-123456789',kind:'image',url:null,gx:0,gy:0,gw:8,gh:8});
  const {HostedReviewGate}=load('HostedReviewGate.tsx',{
    react:h.react,'./EditorTooltips':{EditorTooltips:()=>null},
    './compact-editor':{compactEditorMatches:()=>screen.compact,tabletEditorMatches:()=>screen.tablet,
      subscribeCompactEditor:()=>()=>{},subscribeTabletEditor:()=>()=>{}},
    './MoodboardComments':{useMoodboardComments:()=>({cardLayer:()=>null})},
    './WorkspaceComments':{WorkspaceComments:()=>null},
    './CompactBoardControls':compact,
    './hosted-review-handoff':{navigateReviewToEditor:()=>assert.fail('no password was submitted'),HostedReviewHandoffError:Error},
    './project-share':{publicShareMediaUrl:()=>null},
  },{window:win,document:doc});
  const request=async (op,payload,readKey)=>{
    assert.equal(readKey,key);
    calls.push([op,payload?JSON.parse(JSON.stringify(payload)):null]);
    if(op==='review-status')return {valid:true};
    if(op==='review-read')return {workspaceId:'fixture',revision:1,boards:{
      moodboard:{width:1920,height:1080,items:[card('moody')]},styleboard:{width:1920,height:1920,items:[card('style')]} }};
    if(op==='review-save')return {revision:2,approved:payload.approvals,alreadyApproved:[],skipped:[]};
    assert.fail('Unexpected Review action: '+op);
  };
  const scope=HostedReviewGate({readKey:key,request});
  const render=()=>h.render(()=>scope.type(scope.props));
  const textButton=(tree,text)=>flatten(tree).find(n=>n.type===glass.Button&&n.props.children===text);
  render();await tick();
  textButton(render(),'Review').props.onClick();await tick();
  let view=render();
  assert.equal(textButton(view,'Save').props.disabled,true);
  controls(view,'Approve · image 1').props.onClick();
  view=render();
  assert.equal(textButton(view,'Save').props.disabled,false);
  assert.equal(controls(view,'Undo approval · image 1').props['aria-pressed'],true);
  screen.compact=true;screen.tablet=true;view=render();
  assert.equal(view.props['data-sb-tablet'],true);
  assert.equal(textButton(view,'Save'),undefined,'desktop save is not duplicated under tablet');
  assert.equal(controls(view,'Save review approvals').props.disabled,false);
  const tabs=flatten(view).find(n=>n.type===compact.CompactBoardControls);
  assert.equal(tabs.props.value,'moodboard');
  tabs.props.onValueChange('styleboard');view=render();
  const action=controls(view,'Approve · image 1');
  assert.equal(action.type,compact.CompactButton);
  const markup=renderToStaticMarkup(action);
  assert.match(markup,/lg-glass lg-button[^>]+data-icon="only"/);
  action.props.onClick();
  screen.tablet=false;
  view=render();
  assert.equal(view.props['data-sb-tablet'],undefined);
  assert.equal(controls(view,'Projects'),undefined);
  assert.equal(controls(view,'Settings'),undefined);
  assert.equal(controls(view,'Save review approvals').props.disabled,false);
  controls(view,'Save review approvals').props.onClick();
  await tick();view=render();
  assert.equal(controls(view,'Save review approvals').props.disabled,true);
  assert.deepEqual(calls,[['review-status',null],['review-read',null],['review-save',{approvals:[
    {board:'moodboard',id:'moody',version:'version-123456789'},{board:'styleboard',id:'style',version:'version-123456789'},
  ]}]]);
  h.unmount();
  assert.equal(win.listeners.size,0);
});
