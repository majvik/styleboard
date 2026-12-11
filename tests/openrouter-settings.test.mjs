import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
import ts from 'typescript';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const require = createRequire(import.meta.url);
const file = readFileSync(new URL('../src/OpenRouterSettings.tsx', import.meta.url), 'utf8');
const output = ts.transpileModule(file, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const mod = { exports: {} };
vm.runInNewContext(output, { exports: mod.exports, module: mod, require: id => id.endsWith('.css') ? {} : require(id) });
const { OpenRouterSettings } = mod.exports;
function fixture(state, opts = {}) {
  const calls = [];
  const tree = OpenRouterSettings({ status: { state, ...opts.status }, busy: opts.busy ?? false, checking: opts.checking, onConnect: () => calls.push('connect'), onDisconnect: () => calls.push('disconnect') });
  const button = (function find(node) {
    if (!React.isValidElement(node)) return undefined;
    if (node.props.className === 'sb-or-account-action') return node.props;
    for (const child of React.Children.toArray(node.props.children)) { const hit = find(child); if (hit) return hit; }
  })(tree);
  return { html: renderToStaticMarkup(tree), button, calls };
}

test('Settings exposes explicit OAuth controls, separate from remote limits and generation consent', () => {
  const off = fixture('disabled');
  assert.match(off.html, /Site setup required/);
  assert.equal(off.button.disabled, true);
  assert.match(off.html, /Connect OpenRouter/);
  const connect = fixture('connect');
  assert.equal(connect.button.disabled, false);
  assert.deepEqual(connect.calls, []);
  connect.button.onClick(); assert.deepEqual(connect.calls, ['connect']);
  assert.match(connect.html, /Connecting does not send media/);
  assert.match(fixture('unavailable').html, /Service unavailable/);
  const checking = fixture('connect', { checking: true });
  assert.match(checking.html, /Checking connection/);
  assert.equal(checking.button.disabled, true);
  assert.match(connect.html, /class="[^"]*lg-button[^"]*sb-or-account-action/);
  for (const state of ['ready', 'rate', 'daily', 'busy']) {
    const connected = fixture(state, { status: { connected: true } });
    assert.match(connected.html, /Disconnect OpenRouter/);
    connected.button.onClick(); assert.deepEqual(connected.calls, ['disconnect']);
    assert.equal(fixture(state, { status: { connected: true }, busy: true }).button.disabled, true);
  }
  assert.match(fixture('daily').html, /00:00 UTC/);
  assert.match(fixture('rate').html, /temporarily limited/);
});

test('Settings documents exact server-side configuration, safe destinations and a local-only secret command', () => {
  const { html } = fixture('ready', { status: { provider: '<img src=x>' } });
  assert.doesNotMatch(html, /<img src=x>|<input|OPENROUTER_API_KEY|sk-or-v1-/);
  assert.match(html, /&lt;img src=x&gt;/);
  for (const key of ['STYLEBOARD_AI_ORIGIN','STYLEBOARD_AI_SESSION_SECRET','STYLEBOARD_OPENROUTER_MODEL','STYLEBOARD_OPENROUTER_PROVIDER','STYLEBOARD_AI_PUBLIC_USE_VERIFIED','CLOUDFLARE_ACCOUNT_ID','D1_DATABASE_ID','CLOUDFLARE_API_TOKEN']) assert.ok(html.includes(key), key);
  assert.match(html, /randomBytes\(32\)/);
  assert.match(html, /base64url/);
  assert.match(html, /Project configuration/);
  assert.match(html, /free listing alone is not approval/);
  const links = [...html.matchAll(/<a\b[^>]+>/g)].map(m => m[0]);
  assert.ok(links.length >= 7);
  for (const link of links) {
    assert.match(link, /href="https:\/\/(?:openrouter\.ai|(?:app|docs)\.netlify\.com|(?:dash|developers)\.cloudflare\.com)\//);
    assert.match(link, /noopener noreferrer/); assert.match(link, /referrerPolicy="no-referrer"/i);
  }
});


test('account navigation is a real external link with the same secondary glass material and quiet announced status', () => {
  const {html}=fixture('unavailable');
  const anchor=html.match(/<a[^>]+href="https:\/\/openrouter\.ai\/settings\/keys"[^>]*>/)?.[0];
  assert.ok(anchor);
  assert.match(anchor,/lg-glass lg-button sb-settings-action-link/);
  assert.match(anchor,/data-variant="glass"[^>]*data-within=""/);
  assert.match(anchor,/target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.doesNotMatch(anchor,/role="button"|autofocus|tabindex="-1"/i);
  assert.doesNotMatch(html,/<a[^>]*>\s*<button\b/);
  assert.match(html, /class="sb-or-status"[^>]*role="status"[^>]*aria-atomic="true">Service unavailable/);
  const css=readFileSync(new URL('../src/openrouter-settings.css',import.meta.url),'utf8');
  assert.doesNotMatch(css.match(/\.sb-or-status\s*\{([^}]*)\}/)?.[1],/border|outline|box-shadow/);
  assert.match(css,/\.sb-or-owner > summary \{/);
});
