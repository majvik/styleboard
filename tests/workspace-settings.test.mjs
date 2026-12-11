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
  for (const text of ['Restore project backup','Download prepared ZIP','my-local.styleboard.zip','Isolated legacy cloud fixture','Cloud and external URLs remain references']) {
    assert.ok(local.markup.includes(text), text);
  }
  assert.deepEqual(local.calls, []);
  const css = readFileSync(new URL('../src/workspace-settings.css', import.meta.url), 'utf8');
  const declarations = selector => {
    let found;
    parse(css).walkRules(rule => { if (rule.selector === selector && !found) found = Object.fromEntries(rule.nodes.map(d => [d.prop, d.value])); });
    return found;
  };
  assert.equal(declarations('.sb-workspace-settings-actions')['flex-wrap'], 'wrap');
  assert.equal(declarations('.sb-settings-window .lg-modal-card:has(> .lg-modal-bar) .lg-modal-body')['padding-block-start'], '56px');
  assert.equal(declarations('.sb-settings-window .sb-workspace-settings .lg-button:focus-visible')['outline-offset'], '-1px');
  assert.match(css, /forced-colors: active[\s\S]+outline-color: Highlight/);
  const surface = readFileSync(new URL('../src/WorkspaceSettingsContent.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(surface, /autoFocus|\.focus\(|onPointerDown|localStorage|sessionStorage|fetch\(/);
});
