import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Input } from 'glisse';
import { parse } from 'postcss';
import ts from 'typescript';

const src = new URL('../src/', import.meta.url);
const read = name => readFileSync(new URL(name, src), 'utf8');
const files = readdirSync(src, { recursive: true });
const authoredCss = files.filter(name => name.endsWith('.css') && name !== 'field-focus.css');
const shared = parse(read('field-focus.css'));
const property = (rule, name) => rule.nodes?.find(decl => decl.type === 'decl' && decl.prop === name)?.value;
const ordinaryRules = [];
const forcedRules = [];
shared.walkRules(rule => {
  const guarded = rule.parent?.name === 'media' ? rule.parent : rule.parent?.parent;
  (guarded?.name === 'media' && guarded.params === '(forced-colors: active)' ? forcedRules : ordinaryRules).push(rule);
});

test('Hosted Access already uses a Glisse password Input: the shell is a real pill and the native field keeps its semantics', () => {
  const gate = read('HostedAccess.tsx');
  assert.match(gate, /import\s*\{[^}]*\bInput\b[^}]*\}\s*from ['"]glisse['"]/);
  assert.match(gate, /<Input\s+id="hosted-password"\s+type="password"\s+autoComplete="current-password"/);
  const markup = renderToStaticMarkup(createElement(Input, { id: 'fixture', type: 'password', autoComplete: 'current-password' }));
  assert.match(markup, /^<div[^>]*\bclass="lg-glass lg-input"[^>]*><input\b/);
  assert.match(markup, /id="fixture".*type="password".*autoComplete="current-password"/i);
  const main = read('main.tsx');
  assert.ok(main.indexOf("import './field-focus.css'") > main.indexOf("import './styles.css'"));
  assert.ok(main.indexOf("import './field-focus.css'") > main.indexOf("import './App'"));
  assert.match(read('chrome-theme.css'), /:is\(button, a\[href\], summary\):focus-visible,\s*label:has\(input\[type="file"\]:focus-visible\)/);
});

test('wrapped text fields get just one focus treatment, with Glisse keyboard fallback and high-contrast system colors', () => {
  const children = ordinaryRules.find(rule => rule.selector.includes('> :is(input, textarea, select):focus') && property(rule, 'outline') === 'none');
  assert.equal(children?.parent.name, 'supports');
  assert.match(children?.selector ?? '', /\.lg-input, \.lg-select, \[data-sb-field\]/);
  assert.equal(property(children, 'outline-offset'), '0');
  assert.equal(property(children, 'box-shadow'), 'none');
  const outer = ordinaryRules.find(rule => rule.selector.includes(':is([data-focus-ring], :has(> :is(input, textarea, select):focus-visible))'));
  assert.match(property(outer, 'outline') ?? '', /^2px solid var\(--sb-field-focus-color\)$/);
  assert.equal(property(outer, 'outline-offset'), '-1px');
  assert.equal(property(ordinaryRules.find(r => r.selector === '.lg-input[data-focus-ring]'), 'outline'), '2px solid var(--sb-field-focus-color)');
  const rawFallback = ordinaryRules.find(r => r.selector.startsWith(':where(input:not') && r.selector.endsWith(':focus-visible'));
  for (const control of ['input','textarea','select','contenteditable']) assert.ok(rawFallback?.selector.includes(control), control);
  assert.ok(!rawFallback.selector.includes(':not(:where('), 'older engines still see native fallback');
  assert.equal(property(rawFallback, 'outline'), '2px solid var(--sb-field-focus-color)');
  assert.equal(property(rawFallback, 'outline-offset'), '1px');
  assert.ok(forcedRules.some(r => r.selector.includes('.lg-input[data-focus-ring]') && property(r, 'outline-color') === 'Highlight'));
  assert.ok(forcedRules.some(r => r.selector.includes(':has(> :is(input, textarea, select):focus)') && property(r, 'outline-color') === 'Highlight'));
  assert.doesNotMatch(read('field-focus.css'), /forced-color-adjust|!important|credentials-auto-fill-button|auto-fill|autofill/i);
});

test('new field code reuses the same cascade; component rules must not reintroduce an inside ring or suppress focus', () => {
  for (const name of authoredCss) {
    parse(read(name)).walkRules(rule => {
      const selector = rule.selector;
      if (name === 'chrome-theme.css' && selector.endsWith('label:has(input[type="file"]:focus-visible)')) return;
      if (/:focus|data-focus-ring/.test(selector) && /(?<![\w-])(?:input|textarea|select|\[contenteditable\]|\.lg-input|\.lg-select)(?![\w-])/.test(selector)) {
        assert.ok(!rule.nodes?.some(d => d.type === 'decl' && /^(?:outline|box-shadow|border-color|--tw-ring)/.test(d.prop)),
          name + ': use Glisse or the shared field shell instead of ' + selector);
      }
    });
  }
  assert.match(read('App.tsx'), /className="sb-intensity-control"\s+data-sb-field=/);
  assert.match(read('ProjectPanel.tsx'), /className="sb-project-search"\s+data-sb-field=/);
  const inventory = files.filter(name => name.endsWith('.tsx')).flatMap(name => {
    const source = ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const fields = [];
    const walk = node => {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(source);
        if (['Input','Select','input','select','textarea'].includes(tag)
          || node.attributes.properties.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(source) === 'contentEditable')) {
          fields.push(tag);
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(source);
    return fields.length ? [{ name, fields }] : [];
  });
  for (const name of ['HostedAccess.tsx', 'HostedReviewGate.tsx', 'EditorDialog.tsx', 'ProjectShareDialog.tsx', 'ProjectShareViewer.tsx', 'ProjectPanel.tsx', 'App.tsx']) {
    assert.ok(inventory.some(entry => entry.name === name), name);
  }
});
