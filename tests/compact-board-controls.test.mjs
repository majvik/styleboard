import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { COMPACT_EDITOR_QUERY, PHONE_EDITOR_QUERY, tabletEditorMatches, subscribeTabletEditor } from '../src/compact-editor.ts';

const source = readFileSync(new URL('../src/CompactBoardControls.tsx',import.meta.url),'utf8');
const code = ts.transpileModule(source, { compilerOptions: {
  target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX, module:ts.ModuleKind.CommonJS,
}}).outputText;
const require = createRequire(import.meta.url);
const controls = {};
new Function('require','exports',code)(require,controls);

test('tablet stays inside existing compact while excluding phone, and unregisters both subscriptions', t => {
  const original=globalThis.window;
  let compact=false, phone=false;
  const listeners=new Map();
  const lists={
    [COMPACT_EDITOR_QUERY]:{get matches(){return compact;}},
    [PHONE_EDITOR_QUERY]:{get matches(){return phone;}},
  };
  globalThis.window={matchMedia: query => {
    const media=lists[query];
    assert.ok(media,query);
    media.addEventListener=(_,callback)=>listeners.set(query,callback);
    media.removeEventListener=()=>listeners.delete(query);
    return media;
  }};
  t.after(()=>{if(original===undefined)delete globalThis.window;else globalThis.window=original;});
  assert.equal(tabletEditorMatches(),false);
  compact=true;
  assert.equal(tabletEditorMatches(),true);
  const observed=[];
  const cleanup=subscribeTabletEditor(()=>observed.push(tabletEditorMatches()));
  phone=true; listeners.get(PHONE_EDITOR_QUERY)();
  assert.deepEqual(observed,[false]);
  phone=false; listeners.get(PHONE_EDITOR_QUERY)();
  compact=false; listeners.get(COMPACT_EDITOR_QUERY)();
  assert.deepEqual(observed,[false,true,false]);
  cleanup();
  assert.equal(listeners.size,0);
});

test('real controls keep native Glisse on phones and do not mount visual runtime on tablets', () => {
  const props={value:'moodboard',onValueChange(){},onReset(){},resetIcon:React.createElement('svg'),resetLabel:'Reset'};
  const tablet=renderToStaticMarkup(React.createElement(controls.CompactBoardControls,{...props,tablet:true}));
  assert.match(tablet,/role="radiogroup"/);
  assert.match(tablet,/role="radio" aria-checked="true" tabindex="0">Moodboard/);
  assert.match(tablet,/role="radio" aria-checked="false" tabindex="-1">Styleboard/);
  assert.match(tablet,/aria-label="Reset"[^>]*lg-button sb-tablet-button[^>]*data-icon="only"/);
  assert.doesNotMatch(tablet,/lg-glass|lg-segmented-thumb|lg-tab-lens/);
  const phone=renderToStaticMarkup(React.createElement(controls.CompactBoardControls,{...props,tablet:false}));
  assert.match(phone,/lg-tab-lens/);
  assert.match(phone,/aria-label="Reset"/);
  const saving=renderToStaticMarkup(React.createElement(controls.CompactButton,{tablet:true,disabled:true,tint:'var(--lg-on)'},'Save'));
  assert.match(saving,/<button[^>]*disabled/);
  assert.doesNotMatch(saving,/lg-glass/);
});

test('tablet board radios handle keyboard arrows, Home, End and RTL; unrelated keys are native', () => {
  const oldGetStyle=globalThis.getComputedStyle;
  let direction='ltr';
  globalThis.getComputedStyle=()=>({direction});
  try {
    let chosen,focused;
    const group=controls.CompactBoardControls({tablet:true,value:'moodboard',onValueChange:value=>{chosen=value;},
      onReset(){},resetIcon:React.createElement('svg'),resetLabel:'Reset'}).props.children[0];
    const staticGroup=group.type(group.props);
    const keys = (key) => {
      let prevented=false;
      const result=staticGroup.props.onKeyDown({key,preventDefault(){prevented=true;},currentTarget:{querySelectorAll:()=>[
        {focus(){focused='moodboard';}},{focus(){focused='styleboard';}}
      ]}});
      return [prevented,focused,chosen];
    };
    assert.deepEqual(keys('Tab'),[false,undefined,undefined]);
    assert.deepEqual(keys('ArrowRight'),[true,'styleboard','styleboard']);
    assert.deepEqual(keys('Home'),[true,'moodboard','moodboard']);
    assert.deepEqual(keys('End'),[true,'styleboard','styleboard']);
    direction='rtl';
    assert.deepEqual(keys('ArrowLeft'),[true,'styleboard','styleboard']);
  } finally {
    if(oldGetStyle===undefined)delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle=oldGetStyle;
  }
});
