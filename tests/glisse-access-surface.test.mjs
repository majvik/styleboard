import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as react from 'react';
import * as runtime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';
import * as glisse from 'glisse';
import * as icons from 'lucide-react';
import ts from 'typescript';
import { parse } from 'postcss';

const read=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8');
function compile(name,extra={}){
  const exports={};
  const modules={'react':react,'react/jsx-runtime':runtime,'glisse':glisse,'lucide-react':icons,
    './compact-editor':{subscribeTabletEditor:()=>()=>{},tabletEditorMatches:()=>false}, './hosted-access.css':{}, './hosted-review.css':{}, './hosted-workspace':{}, './hosted-review-handoff':{}, './hosted-owner-lock':{},...extra};
  const {outputText}=ts.transpileModule(read(name),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}});
  runInNewContext(outputText,{exports,require:key=>modules[key]??assert.fail('Unexpected import: '+key)});
  return exports;
}

test('real Glisse SSR: bounded gate backdrop, one rounded glass region, native password semantics',()=>{
  const {HostedAccess}=compile('HostedAccess.tsx');
  const view=renderToStaticMarkup(react.createElement(HostedAccess,{editor:()=>null,demo:()=>null}));
  assert.equal((view.match(/data-glisse-backdrop=""/g)||[]).length,1);
  assert.match(view,/class="sb-access-backdrop" data-glisse-backdrop="" aria-hidden="true"/);
  assert.match(view,/class="lg-glass sb-hosted-gate-card sb-access-surface" data-variant="regular" role="region" aria-labelledby="hosted-access-title"/);
  assert.match(view,/class="lg-glass lg-input"><input\b[^>]+id="hosted-password"[^>]+type="password"[^>]+autoComplete="current-password"/i);
  assert.doesNotMatch(view,/data-glisse-refraction="off"/);
  const css=parse(read('hosted-access.css'));
  const surface=css.nodes.find(rule=>rule.selector==='.sb-access-surface.lg-glass');
  assert.equal(surface.nodes.find(decl=>decl.prop==='border-radius').value,'var(--lg-dialog-radius, 26px)');
  const backdrop=css.nodes.find(rule=>rule.selector==='.sb-access-backdrop, .sb-access-dots');
  assert.equal(backdrop.nodes.find(decl=>decl.prop==='position').value,'absolute');
  assert.equal(backdrop.nodes.find(decl=>decl.prop==='pointer-events').value,'none');
});

test('Review shares the gate surface without adding a backdrop or closed Modal to the live authoring workspace',()=>{
  const source=read('HostedReviewGate.tsx');
  const marker='if (gate !== \'ready\' || !review)';
  const gate=source.slice(source.indexOf(marker),source.indexOf('return <main className="sb-review-page"',source.indexOf(marker)));
  assert.match(gate,/data-glisse-backdrop="" aria-hidden="true"/);
  assert.doesNotMatch(gate,/tablet|data-glisse-refraction/);
  assert.match(gate,/variant="regular" className="sb-access-surface sb-review-box"/);
  const active=source.slice(source.indexOf('return <main className="sb-review-page"',source.indexOf(marker)));
  assert.match(active,/\{prompt && <Modal open\b/);
  assert.doesNotMatch(active,/data-glisse-backdrop/);
  assert.match(read('hosted-review.css'),/\.sb-review-dialog\[data-ahead\]:not\(\[open\]\) \{ opacity: 0; pointer-events: none; \}/);
});
