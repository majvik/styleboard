import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'postcss';

const nativeRequire = createRequire(import.meta.url);
function load(name, extensions = {}) {
  const tsx = readFileSync(new URL('../src/' + name + '.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(tsx, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: id => extensions[id] ?? (id.endsWith('.css') ? {} : nativeRequire(id)) });
  return exports;
}
const router = load('OpenRouterSettings');
const settings = load('WorkspaceSettingsContent', { './OpenRouterSettings': router });
const { WorkspaceSettingsContent, workspaceSettingsRole, workspaceSettingsAllowsAi } = settings;
const fixture = (role, state = 'disabled', options = {}) => {
  const calls = [];
  const emit = type => () => calls.push(type);
  const props = { role,
    design: { busy: false, status: { state }, onConnect: emit('connect'), onDisconnect: emit('disconnect'), ...options.design },
    backup: { busy: false, onPrepare: emit('prepare'), onRestore: emit('restore'), ...options.backup },
    legacy: React.createElement('section', null, 'Isolated legacy cloud fixture'),
  };
  return { markup: renderToStaticMarkup(React.createElement(WorkspaceSettingsContent, props)), calls };
};

test('Settings recognizes authenticated hosted owners without promoting Demo, linked review or old read-only viewers', () => {
  assert.equal(workspaceSettingsRole(undefined, { workspace: {} }), 'owner');
  assert.equal(workspaceSettingsRole(false), 'local');
  assert.equal(workspaceSettingsRole(true), 'demo');
  assert.equal(workspaceSettingsRole(true, { readKey: 'synthetic-only' }), 'review');
  assert.deepEqual(['owner','local','demo','review'].map(workspaceSettingsAllowsAi), [true,true,false,false]);
  assert.equal(fixture('review', 'ready').markup, '');
  const demo = fixture('demo','ready');
  assert.match(demo.markup, /generation isn’t available in Demo/);
  assert.match(demo.markup, /Restore project backup/);
  assert.doesNotMatch(demo.markup, /OpenRouter account<\/a>|Connect OpenRouter|Netlify setup|Isolated legacy cloud fixture|https:\/\/openrouter|STYLEBOARD_/);
  assert.deepEqual(demo.calls, []);
});

test('Hosted owner sees all intended settings disclosures even when AI is unavailable, never restore/legacy/share controls', () => {
  const disabled = fixture('owner');
  const html = disabled.markup;
  for (const text of ['Board storage', 'Prepare full project backup', 'Site setup required', 'Connect OpenRouter', 'Site owner: Netlify setup', 'STYLEBOARD_AI_ORIGIN']) assert.ok(html.includes(text), text);
  assert.match(html, /class="[^"]*lg-button[^"]*sb-or-account-action[^"]*"[^>]*disabled/);
  assert.doesNotMatch(html, /Restore project backup|Isolated legacy cloud fixture|Review link|Include private originals/);
  assert.match(fixture('owner','unavailable').markup, /Service unavailable/);
  assert.match(fixture('owner','connect',{ design: { checking: true } }).markup, /Checking connection/);
  assert.match(fixture('owner','daily',{ design: { status: { state:'daily', connected: true } } }).markup, /Disconnect OpenRouter/);
  assert.match(fixture('owner','connect').markup, /Connecting does not send media/);
  assert.deepEqual(disabled.calls, []);
});

test('Local backup and recovery remain available; descriptive Settings actions reflow without moving focus', () => {
  const local = fixture('local', 'disabled', { backup: { ready: { href:'blob:https://example.invalid/synthetic-test', filename:'my-local.styleboard.zip' } } });
  for (const text of ['Restore project backup','Download prepared ZIP','my-local.styleboard.zip','Isolated legacy cloud fixture','External links may expire']) {
    assert.ok(local.markup.includes(text), text);
  }
  assert.deepEqual(local.calls, []);
  const css = readFileSync(new URL('../src/workspace-settings.css', import.meta.url), 'utf8');
  const declarations = (selector, media = null) => {
    let found;
    parse(css).walkRules(rule => {
      if (rule.selector === selector && (rule.parent.type === 'atrule' ? rule.parent.params : null) === media) {
        found = Object.fromEntries(rule.nodes.map(d => [d.prop, d.value]));
      }
    });
    return found;
  };
  assert.equal(declarations('.sb-workspace-settings-actions')['flex-wrap'], 'wrap');
  assert.equal(declarations('.sb-workspace-settings-actions', '(max-width: 420px)')['grid-template-columns'], 'minmax(0, 1fr)');
  assert.match(declarations('.sb-settings-window .lg-modal-card:has(> .lg-modal-bar) .lg-modal-body').padding, /var\(--sb-settings-inset\)/);
  assert.match(declarations('.sb-settings-window .lg-modal-footer').padding, /var\(--sb-settings-inset\)/);
  const focus=readFileSync(new URL('../src/chrome-theme.css', import.meta.url),'utf8');
  assert.doesNotMatch(css, /lg-button:focus-visible|sb-or-owner > summary[^}]*outline:/);
  assert.match(focus, /:is\(button, a\[href\], summary\):focus:not\(:focus-visible\) \{\s*outline: none/);
  assert.match(focus, /outline-offset: var\(--sb-control-focus-offset, -2px\)/);
  assert.match(focus, /forced-colors: active[\s\S]+--sb-focus-ink: Highlight/);
  assert.match(local.markup, /<a[^>]+href="blob:[^"]+"[^>]+download="my-local.styleboard.zip"[^>]+lg-glass lg-button/);
  const surface = readFileSync(new URL('../src/WorkspaceSettingsContent.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(surface, /\.focus\(|onPointerDown|localStorage|sessionStorage|fetch\(/);
});


test('actual Settings uses native Glisse header, body and footer and targets only its named heading for initial focus', () => {
  const source=readFileSync(new URL('../src/App.tsx', import.meta.url),'utf8');
  const ast=ts.createSourceFile('App.tsx', source, ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let target;
  function find(node) {
    if(ts.isJsxElement(node)&&node.openingElement.tagName.getText(ast)==='Modal'
      &&node.openingElement.attributes.getText(ast).includes('sb-settings-window'))target=node.getText(ast);
    ts.forEachChild(node,find);
  }
  find(ast);
  assert.ok(target);
  const code=ts.transpileModule('('+target+');',{compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022}}).outputText;
  const changes=[];
  const noop=()=>{};
  const modal=vm.runInNewContext(code,{
    React,...nativeRequire('glisse'),WorkspaceSettingsContent,
    focusSettingsTitle:settings.focusSettingsTitle,
    settingsRole:'local',onHostedLock:undefined,designStatus:{state:'unavailable'},designChecking:false,settingsBusy:false,backupBusy:false,
    backupPicker:{current:null},readyBackup:null,
    changeOpenRouterConnection:noop,prepareLocalBackup:noop,importLocalBackup:noop,legacyWorkspace:true,hosted:false,
    cloudEnabled:true,cloudBusy:false,savingBoard:false,reviewLegacyCloud:noop,disconnectLegacyCloud:noop,
    connectLegacyCloud:noop,setSetupGuideOpen:noop,setSettingsOpen:open=>changes.push(open),
  });
  const markup=renderToStaticMarkup(modal);
  const labelled=markup.match(/<dialog[^>]+aria-labelledby="([^"]+)"/)?.[1];
  assert.ok(labelled,'Modal names itself from the actual title part');
  assert.ok(markup.includes('id="'+labelled+'"'));
  assert.match(markup, /<h2[^>]+class="lg-sheet-title sb-settings-title"[^>]+tabindex="-1"[^>]*>Settings<\/h2>/);
  assert.match(markup, /lg-modal-body/);
  assert.match(markup, /lg-modal-footer[^>]*>.+>Done<\/button>/);
  assert.doesNotMatch(markup, /<(?:a|button)[^>]*autofocus/i);
  const calls=[];
  settings.focusSettingsTitle(null);
  settings.focusSettingsTitle({setAttribute:(...args)=>calls.push(args)});
  assert.deepEqual(calls,[['autofocus','']]);
  for(const action of ['Review current cloud board','Disconnect','Connection details'])assert.ok(markup.includes(action));
  modal.props.onOpenChange(false);assert.deepEqual(changes,[false]);
});

test('backup/restore still invoke their original handlers; preparing cannot restore twice', () => {
  const calls=[];
  const backup={busy:false,onPrepare:()=>calls.push('prepare'),onRestore:()=>calls.push('restore')};
  const section=state=>WorkspaceSettingsContent({role:'local',backup:{...backup,busy:state}});
  function actions(node) {
    if(!React.isValidElement(node))return [];
    const own=node.props.onClick&&typeof node.props.children==='string'?[node.props]:[];
    return [...own,...React.Children.toArray(node.props.children).flatMap(actions)];
  }
  const available=actions(section(false));
  available.find(props=>props.children==='Prepare full project backup').onClick();
  available.find(props=>props.children==='Restore project backup').onClick();
  assert.deepEqual(calls,['prepare','restore']);
  assert.equal(actions(section(true)).find(props=>props.children==='Restore project backup').disabled,true);
});
