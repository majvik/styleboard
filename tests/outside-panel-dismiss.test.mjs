import test from 'node:test';
import assert from 'node:assert/strict';
import {blankEditorPanelHit,listenForOutsidePanelTap} from '../src/outside-panel-dismiss.ts';
const stage={getBoundingClientRect:()=>({left:10,top:15,width:200,height:180})};
const fake=(opts={})=>({closest(selector){
  if(selector.includes('#sb-projects-panel')) return opts.control?{}:null;
  if(selector==='dialog.sb-settings-window .lg-dialog-scrim')return opts.scrim?{}:null;
  if(selector==='.lg-dialog-card')return opts.card?{}:null;
  if(selector==='dialog')return opts.dialog?{}:null;
  if(selector==='.sb-canvas-viewport')return opts.stage?stage:null;
  return null;
}});
test('blank tap accepts only empty canvas coordinates or the Settings scrim',()=>{
  const at=(target,pick=()=>null)=>blankEditorPanelHit({target,clientX:30,clientY:45},stage,pick);
  assert.ok(at(fake({stage:true}),p=>(assert.deepEqual(p,{x:20,y:30}),null)));
  assert.equal(at(fake({stage:true}),()=>({id:'overview-occupancy'})),false);
  assert.equal(at(fake({stage:true,control:true})),false);
  assert.equal(at(fake({stage:true,dialog:true})),false);
  assert.equal(at(fake({scrim:true,card:true})),false);
  assert.equal(at(fake({scrim:true,dialog:true})),true);
  assert.equal(at(fake()),false);
});
test('capture observes primary taps only, never consumes wheel, drag, modifier or keyboard events',()=>{
  const map=new Map();
  const doc={addEventListener(type,fn,options){assert.deepEqual(options,{capture:true,passive:true});map.set(type,fn);},
    removeEventListener(type,fn,capture){assert.equal(map.get(type),fn);assert.equal(capture,true);map.delete(type);}};
  let closed=0;const cleanup=listenForOutsidePanelTap(doc,e=>e.target==='blank',()=>closed++);
  const event=(type,options={})=>map.get(type)?.({button:0,isPrimary:true,pointerId:1,clientX:40,clientY:50,detail:1,
    target:'blank',preventDefault:()=>assert.fail('prevented'),stopPropagation:()=>assert.fail('stopped'),...options});
  const tap=(down={},up={},click={})=>{event('pointerdown',down);event('pointerup',up);event('click',click);};
  tap(); tap({pointerType:'touch'},{pointerType:'touch'});
  tap({target:'control'});tap({ctrlKey:true});tap({isPrimary:false});
  tap({}, {target:'control'});tap({}, {}, {detail:0});event('click',{detail:0});event('wheel');
  event('pointerdown');event('pointermove',{clientX:75});event('pointerup');event('click');
  event('pointerdown');event('pointercancel');event('pointerup');event('click');
  assert.equal(closed,2);
  cleanup();assert.equal(map.size,0);
});
