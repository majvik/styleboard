import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { parse } from 'postcss';

const read = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const nativeRequire = createRequire(import.meta.url);
const { outputText } = ts.transpileModule(read('WorkspaceComments.tsx'), {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
});
const exports = {};
runInNewContext(outputText, { exports, require: id => id.startsWith('./') ? {} : nativeRequire(id) });

test('Glisse comments have one named title, leading refresh and trailing close in DOM order', () => {
  for (const [board, title] of [['moodboard', 'Card comments'], ['moodboard', 'Earlier comments'], ['styleboard', 'Comments']]) {
    const html = renderToStaticMarkup(createElement(exports.Discussion, {
      mode: 'local', board, title, onClose: () => {}, request: () => assert.fail('Unexpected request')
    }));
    const heading = html.match(/<dialog[^>]+aria-labelledby="([^"]+)"/)?.[1];
    const label = html.indexOf('id="' + heading + '"');
    const refresh = html.indexOf('aria-label="Refresh comments"');
    const close = html.indexOf('aria-label="Close"');
    assert.ok(heading && refresh > 0 && refresh < label && label < close);
    assert.ok(html.includes('tabindex="-1">' + title + '</h2>'));
    assert.equal(html.split('lg-sheet-close').length - 1, 1);
    assert.match(html, /data-side="far"/);
    assert.doesNotMatch(html, /data-side="near"/);
  }
});

test('header buttons stay compact for all Glisse modal sizes; coarse hits reach 44px without styling footers', () => {
  assert.match(read('main.tsx'), /import ['"].\/modal-controls.css['"]/);
  const css = parse(read('modal-controls.css'));
  let size, inset;
  css.walkDecls('--lg-control-size', decl => {
    assert.match(decl.parent.selector, /\.lg-modal-bar.*\.lg-sheet-close.*\.sb-modal-refresh/);
    size = parseInt(decl.value);
  });
  css.walkDecls('inset', decl => {
    assert.match(decl.parent.parent.params, /any-pointer: coarse/);
    assert.match(decl.parent.selector, /::before$/);
    inset = parseInt(decl.value);
  });
  assert.equal(size, 28);
  assert.equal(size - 2 * inset, 44);
});
