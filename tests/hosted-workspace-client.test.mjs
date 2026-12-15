import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildHostedSave,makeHostedDraft,makeHostedReviewUrl,readHostedReviewRoute,scopedStorage} from '../src/hosted-workspace.ts';
const memory=(m=new Map())=>({getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)});
const card=(id,more={})=>({id,url:'https://images.example/a.png',kind:'image',version:'version-'+id+'-fixture',gx:0,gy:0,gw:5,gh:3,approved:false,...more});
const workspace=(revision,items=[card('one')])=>({workspaceId:'expected',revision,boards:{moodboard:{width:3840,height:2160,items},styleboard:{width:3840,height:3840,items:[]}}});
test('first Demo starts empty and no namespace discovers standalone or cloud draft tiles',()=>{
  const raw=memory();raw.setItem('styleboard:moodboard','original standalone');
  const demo=scopedStorage(raw,'demo');
  assert.equal(demo.getItem('styleboard:moodboard'),null);
  demo.setItem('styleboard:moodboard','demo-only draft');
  const actual=makeHostedDraft(raw,{workspace:workspace(3)});
  assert.equal(JSON.parse(actual.storage.getItem('styleboard:moodboard'))[0].id,'one');
  assert.equal(scopedStorage(raw,'demo').getItem('styleboard:moodboard'),'demo-only draft');
  assert.equal(raw.getItem('styleboard:moodboard'),'original standalone');
  assert.equal(scopedStorage(raw,'review-editor:expected').getItem('styleboard:moodboard'),null);
});
test('dirty draft survives newer cloud CAS, clean opens new revision, signed URLs do not persist',()=>{
  const m=new Map(),raw=memory(m);
  const media=card('one',{mediaKey:'hosted/expected/attachment',url:'https://fixture.example/a?signature=leave-no-trace'});
  const x=makeHostedDraft(raw,{workspace:workspace(3,[media])});
  x.storage.setItem('styleboard:moodboard',JSON.stringify([{...media,gx:5}]));
  assert.equal([...m.values()].some(x=>x.includes('leave-no-trace')),false);
  const newer={...media,url:'https://fixture.example/a?signature=renewed',approved:true};
  const retained=makeHostedDraft(raw,{workspace:workspace(4,[newer])});
  assert.equal(retained.revision(),3);
  assert.equal(JSON.parse(retained.storage.getItem('styleboard:moodboard'))[0].gx,5);
  retained.setRevision(5,true);
  const clean=makeHostedDraft(raw,{workspace:workspace(6,[newer])});
  assert.equal(clean.revision(),6);
  assert.equal(JSON.parse(clean.storage.getItem('styleboard:moodboard'))[0].approved,true);
});
test('only current pending refs carry to linked editor and originals resolve during Save preparation',async()=>{
  let calls=0;
  const raw=memory(),snap=workspace(1,[card('one'),card('two',{url:'idb://local'})]);
  const x=makeHostedDraft(raw,{workspace:snap,readKey:'r2_'+'a'.repeat(43),
    pending:[{board:'moodboard',id:'one',version:snap.boards.moodboard.items[0].version},{board:'moodboard',id:'two',version:'old'}]});
  const items=JSON.parse(x.storage.getItem('styleboard:moodboard'));
  assert.deepEqual(items.map(x=>x.approved),[true,false]);assert.equal(calls,0);
  const output=await buildHostedSave({moodboard:{width:3840,height:2160,items},styleboard:snap.boards.styleboard},
    async id=>{assert.equal(id,'local');return new Blob(['fixture'],{type:'image/png'});},
    async()=>{calls++;return 'hosted/expected/new';});
  assert.equal(calls,1);assert.equal(output.moodboard.items[1].mediaKey,'hosted/expected/new');
  assert.equal(output.moodboard.items[1].url,'');
});
test('key only in fragment; responsive tools are board tabs, icon Reset and text Save',()=>{
  const key='r2_'+'a'.repeat(43);
  assert.equal(readHostedReviewRoute('#project='+key),undefined);
  assert.equal(readHostedReviewRoute('#review=invalid'),null);
  assert.equal(makeHostedReviewUrl('https://styleboard.example/?secret=x',key),'https://styleboard.example/#review='+key);
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
  const css=readFileSync(new URL('../src/hosted-access.css',import.meta.url),'utf8');
  const top=app.match(/<div[^>]*sb-mobile-board-top"[\s\S]+?<\/div>/)?.[0];
  const bottom=app.match(/<div[^>]*sb-mobile-board-bottom"[\s\S]+?<\/div>/)?.[0];
  const controls=readFileSync(new URL('../src/CompactBoardControls.tsx',import.meta.url),'utf8');
  assert.match(controls,/Moodboard[\s\S]+Styleboard/);
  assert.match(top,/CompactBoardControls[\s\S]+resetLabel="Reset artboard view"/);
  assert.doesNotMatch(top,/Add media|Projects|Settings|Recalc|>Save<|<Glass/);
  assert.match(bottom,/>Save<\/CompactButton>/);
  assert.doesNotMatch(bottom,/Moodboard|Styleboard|Reset artboard view|<Glass/);
  assert.match(css,/1024px[\s\S]+sb-editor-top[\s\S]+width:max-content/);
  assert.match(css,/600px[\s\S]+width:calc\(100%/);
  assert.match(css,/--sb-compact-size: 44px/);
  assert.match(css,/--lg-control-size: var\(--sb-compact-size\)/);
  assert.match(css,/--lg-tab-width: min\(116px/);
  for(const edge of ['left','right','top','bottom']) assert.ok(css.includes('env(safe-area-inset-'+edge));
  assert.match(css,/max-height: 500px\) and \(pointer: coarse\)/);
  assert.match(app,/onApprove=\{approveTile\}/);
});
