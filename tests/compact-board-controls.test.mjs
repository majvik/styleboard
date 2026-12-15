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

test('the compact controls are the official Glisse material and have real radio/disabled semantics', () => {
  const selected = [];
  let resets = 0;
  const props={value:'moodboard',onValueChange:value=>selected.push(value),onReset(){resets++;},resetIcon:React.createElement('svg'),resetLabel:'Reset'};
  const html=renderToStaticMarkup(React.createElement(controls.CompactBoardControls,props));
  assert.match(html,/role="radiogroup"[^>]+lg-segmented sb-tabs sb-compact-glisse/);
  assert.match(html,/role="radio"[^>]*aria-checked="true" tabindex="0"/);
  assert.match(html,/role="radio"[^>]*aria-checked="false" tabindex="-1"/);
  assert.match(html,/lg-glass lg-tab-bar-glass/);
  assert.match(html,/lg-segmented-thumb/);
  assert.match(html,/lg-glass lg-tab-lens/);
  assert.match(html,/lg-glass lg-button sb-compact-glisse[^>]*data-icon="only"[^>]*aria-label="Reset"/);
  assert.doesNotMatch(html,/sb-tablet-(tabs|button)|data-glisse-refraction="off"/);
  const saving=renderToStaticMarkup(React.createElement(controls.CompactButton,{disabled:true,tint:'var(--lg-on)'},'Save'));
  assert.match(saving,/<button[^>]*lg-glass lg-button sb-compact-glisse[^>]*disabled/);
  const [tabs, reset] = controls.CompactBoardControls(props).props.children;
  tabs.props.onValueChange('styleboard');
  tabs.props.onValueChange('unsupported');
  reset.props.onClick();
  assert.deepEqual(selected,['styleboard']);
  assert.equal(resets,1);
});

test('compact Glisse radios extend vendor keyboard directions without double activation', () => {
  const oldGetStyle=globalThis.getComputedStyle;
  let direction='ltr';
  globalThis.getComputedStyle=()=>({direction});
  try {
    const chosen=[];
    let focused;
    const tabs=controls.CompactBoardControls({value:'moodboard',onValueChange:value=>chosen.push(value),
      onReset(){},resetIcon:React.createElement('svg'),resetLabel:'Reset'}).props.children[0];
    const buttons=['moodboard','styleboard'].map(name=>({focus(options){focused=name;assert.equal(options.preventScroll,true);}}));
    const keys=(key,index=0,shiftKey=false)=>{
      let prevented=false, stopped=false;
      tabs.props.onKeyDownCapture({key,target:buttons[index],shiftKey,
        preventDefault(){prevented=true;},stopPropagation(){stopped=true;},currentTarget:{querySelectorAll:()=>buttons}});
      return [prevented,stopped,focused,chosen.at(-1)];
    };
    assert.deepEqual(keys('Tab'),[false,false,undefined,undefined]);
    assert.deepEqual(keys('ArrowRight'),[false,false,undefined,undefined],'vendor handles horizontal LTR arrows');
    assert.deepEqual(keys('Home'),[false,false,undefined,undefined],'vendor handles Home/End');
    assert.deepEqual(keys('ArrowDown'),[true,true,'styleboard','styleboard']);
    assert.deepEqual(keys('ArrowUp',1),[true,true,'moodboard','moodboard']);
    direction='rtl';
    assert.deepEqual(keys('ArrowLeft'),[true,true,'styleboard','styleboard']);
    assert.deepEqual(keys('ArrowLeft',0,true),[false,false,'styleboard','styleboard']);
    assert.equal(chosen.length,3);
  } finally {
    if(oldGetStyle===undefined)delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle=oldGetStyle;
  }
});
