import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {clearHostedBrowserCookie,HOSTED_BROWSER_LOCK,hostedBrowserLocked,hostedSessionDeadline,setHostedBrowserLocked}
  from '../src/hosted-owner-lock.ts';

const fixture=()=> {
  const values=new Map([['private-draft','retained']]);
  return {values, getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)};
};
test('session cutoff translates server lifetime without trusting the browser timezone/clock offset',()=>{
  const now=123000;
  assert.equal(hostedSessionDeadline({serverTime:900000,expiresAt:901000},now),now+1000);
  for(const timing of [{},{serverTime:1,expiresAt:1},{serverTime:10,expiresAt:1},{serverTime:0,expiresAt:1800001}])
    assert.equal(hostedSessionDeadline(timing,now),null);
});
test('lock sets only a browser access marker and calls only the scoped lock operation',async()=>{
  const storage=fixture();
  assert.equal(hostedBrowserLocked(storage),false);
  assert.equal(setHostedBrowserLocked(true,storage),true);
  assert.equal(hostedBrowserLocked(storage),true);
  assert.equal(storage.getItem('private-draft'),'retained');
  assert.ok(await clearHostedBrowserCookie(async (url,init)=>{
    assert.match(url,/^\/\.netlify\/functions\/hosted-workspace\?op=lock$/);
    assert.equal(init.method,'POST');assert.equal(init.credentials,'same-origin');
    assert.equal(init.body,'{}');assert.equal(init.redirect,'error');assert.equal(init.cache,'no-store');
    return new Response(null,{status:204});
  }));
  assert.equal(setHostedBrowserLocked(false,storage),true);
  assert.deepEqual([...storage.values],[['private-draft','retained']]);
  assert.equal(await clearHostedBrowserCookie(async()=>{throw Error('offline');}),false);
});

const jsx=(_,props)=>props;
const plain=x=>JSON.parse(JSON.stringify(x));
const raw=readFileSync(new URL('../src/HostedAccess.tsx',import.meta.url),'utf8');
const compiled=ts.transpileModule(raw,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function mount(){
  const storage=fixture(),events=new Map(),calls=[],slots=[],effects=[],timers=new Map();
  let pointer=0,tree,clock=100_000,timerCount=0,endLock;
  const cookieClear=new Promise(resolve=>{endLock=resolve;});
  const owner={anchorId:'root',initial:{workspace:{workspaceId:'root'}}};
  const attach=(name,fn)=>events.set(name,fn),detach=name=>events.delete(name);
  const exports={};
  const appWindow={localStorage:storage,location:{search:''},addEventListener:attach,removeEventListener:detach,
    setTimeout:fn=>{const id=++timerCount;timers.set(id,fn);return id;},clearTimeout:id=>timers.delete(id)};
  const modules={
    'react/jsx-runtime':{jsx,jsxs:jsx},
    react:{
      useState(initial){const index=pointer++;if(!(index in slots))slots[index]=initial;
        return [slots[index],value=>{slots[index]=typeof value==='function'?value(slots[index]):value;}];},
      useRef(initial){const index=pointer++;return slots[index]??={current:initial};},
      useCallback(fn){const index=pointer++;return slots[index]??=fn;},
      useEffect(fn,deps){const index=pointer++,previous=slots[index];
        if(previous?.deps&&deps.every((x,i)=>previous.deps[i]===x))return;
        effects.push(()=>{previous?.cleanup?.();slots[index]={deps,cleanup:fn()};});},
    },
    glisse:{Glass:'Glass',Input:'Input',Button:'Button'},
    './hosted-workspace':{hostedRequest:async op=>{calls.push(op);return {status:'editor',expiresAt:200000,serverTime:198000};},
      loadHostedOwnerEntry:async ()=>owner},
    './hosted-review-handoff':{consumeHostedReviewHandoff:()=>null},
    './hosted-owner-lock':{HOSTED_BROWSER_LOCK,hostedSessionDeadline,hostedBrowserLocked:()=>hostedBrowserLocked(storage),
      setHostedBrowserLocked:value=>setHostedBrowserLocked(value,storage),
      clearHostedBrowserCookie:()=>{calls.push('lock');return cookieClear;}},
    './hosted-access.css':{},
  };
  runInNewContext(compiled,{exports,URLSearchParams,Date:{now:()=>clock},window:appWindow,
    document:{addEventListener:attach,removeEventListener:detach},require:key=>modules[key]??assert.fail(key)});
  const draw=()=>{
    pointer=0;tree=exports.HostedAccess({demo:()=>({demo:true}),editor:(value,lock)=>({owner:value,lock})});
    while(effects.length)effects.shift()();
    return tree;
  };
  return {storage,draw,events,calls,expire:()=>{clock+=2000;for(const fn of timers.values())fn();},endLock};
}

test('opening, locking, and expiry of the real access gate unmount owner data without touching drafts',async()=>{
  for(const trigger of ['explicit','expiry','another tab']){
    const m=mount();
    m.draw();await tick();
    const editor=m.draw();
    assert.equal(editor.owner.anchorId,'root');
    if(trigger==='explicit')editor.lock();
    else if(trigger==='expiry')m.expire();
    else m.events.get('storage')({key:HOSTED_BROWSER_LOCK,newValue:'1'});
    const gated=m.draw();assert.equal(gated.owner,undefined);
    assert.equal(m.storage.getItem('private-draft'),'retained');
    if(trigger==='another tab'){assert.deepEqual(m.calls,['session']);continue;}
    assert.equal(hostedBrowserLocked(m.storage),true);
    assert.deepEqual(m.calls,['session','lock']);
    m.endLock(false);await tick();
    assert.match(JSON.stringify(plain(m.draw())),/sign-out was not confirmed/);
  }
});
