import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import postcss from 'postcss';
import ts from 'typescript';
import { frameBetweenChrome, placeCompactTileControls } from '../src/editor-overlays.ts';

const read = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8');
const app = read('App.tsx');
const review = read('HostedReviewGate.tsx');
const authorCss = postcss.parse(read('hosted-access.css'));
const reviewCss = postcss.parse(read('hosted-review.css'));
const mobile = '(max-width: 1024px), (pointer: coarse)';
const phone = '(max-width: 600px)';
function declarations(sheet, condition, selector) {
  const result = new Map();
  sheet.walkRules(rule => {
    if (rule.selector === selector && condition === (rule.parent.type === 'atrule' ? rule.parent.params : null)) {
      rule.walkDecls(d => result.set(d.prop, d.value));
    }
  });
  return result;
}

test('Editor and Review give only the phone layout a dedicated full-width Save row', () => {
  const dock = '.sb-editor-chrome > .sb-mobile-board-controls.lg-glass';
  const tablet = declarations(authorCss,mobile,dock);
  assert.equal(tablet.get('width'),'max-content');
  assert.match(tablet.get('max-inline-size'),/var\(--sb-mobile-inset-start\).*var\(--sb-mobile-inset-end\)/);
  assert.match(tablet.get('inset-block-end'),/safe-area-inset-bottom/);
  assert.equal(tablet.get('--sb-mobile-inset-start'),'calc(env(safe-area-inset-left, 0px) + .5rem)');
  assert.equal(tablet.get('--sb-mobile-inset-end'),'calc(env(safe-area-inset-right, 0px) + .5rem)');
  assert.equal(tablet.get('flex-wrap'),undefined);
  assert.equal(declarations(authorCss,phone,dock).get('flex-wrap'),'wrap');
  for (const [sheet, button] of [
    [authorCss,'.sb-editor-chrome > .sb-mobile-board-controls .sb-mobile-board-save'],
    [reviewCss,'.sb-review-toolbar .sb-review-save'],
  ]) {
    assert.equal(declarations(sheet,mobile,button).get('flex'),undefined);
    assert.equal(declarations(sheet,phone,button).get('flex'),'0 0 100%');
    assert.equal(declarations(sheet,phone,button).get('inline-size'),'100%');
  }
  assert.equal(declarations(reviewCss,null,'.sb-review-top .sb-review-chrome.lg-glass').get('width'),'fit-content');
  assert.equal(declarations(reviewCss,phone,'.sb-review-toolbar').get('flex-wrap'),'wrap');
  assert.equal(declarations(reviewCss,mobile,'.sb-review-toolbar button').get('min-block-size'),'44px');
});

test('small screens replace shortcut hints without adding editor controls or changing their authority', () => {
  const hidden = '.sb-editor-chrome > :is(.sb-editor-top, .sb-editor-bottom, .sb-shell-corner, .sb-project-panel),\n  body > .sb-project-action-popup';
  assert.equal(declarations(authorCss,mobile,hidden).get('display'),'none');
  assert.equal(declarations(authorCss,mobile,'.sb-empty > :is(.sb-empty-keyboard, span)').get('display'),'none');
  assert.equal(declarations(authorCss,mobile,'.sb-empty > .sb-empty-touch').get('display'),'block');
  assert.equal(declarations(authorCss,null,'.sb-mobile-board-controls, .sb-empty > .sb-empty-touch').get('display'),'none');
  assert.match(app,/className="sb-board-empty-overlay pointer-events-none[^"]*"/);
  assert.match(app,/className="sb-empty-title sb-empty-touch">This board is empty/);
  const bar=app.match(/className="sb-toolbar-material sb-mobile-board-controls"[\s\S]+?<\/Glass>/)?.[0];
  assert.match(bar,/Moodboard[\s\S]+Styleboard[\s\S]+aria-label="Reset artboard view" onClick=\{resetView\}/);
  assert.match(bar,/className="sb-mobile-board-save"[\s\S]+?onClick=\{saveExplicit\}/);
  assert.match(app,/const saveExplicit = hosted\?\(\)=>void saveHostedWorkspace\(\):saveBoardOnDevice/);
  assert.match(app,/onApprove=\{approveTile\}/);
  assert.match(review,/data-tooltip="Reset requires editor access" aria-label="Reset" onClick=\{requestEditor\}/);
  assert.match(review,/onClick=\{\(\) => void perform\('review-save'\)\}/);
  assert.match(review,/className="sb-review-approve"[\s\S]+?onClick=\{\(\) => toggle\(card\)\}/);
});

test('actual frame selector keeps compact Approve above the visible phone dock, and ignores its hidden desktop node', () => {
  const source=ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  let functionText;
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(source)==='measureChromeFrame') functionText=node.initializer?.getText(source);
    ts.forEachChild(node,visit);
  }
  visit(source);
  assert.ok(functionText);
  const code=ts.transpileModule('('+functionText+')()', {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const stage={left:0,top:0,right:390,bottom:844};
  const node=(bounds,visible=true)=>({getClientRects:()=>visible?[bounds]:[],getBoundingClientRect:()=>bounds});
  const getFrame=(mobileVisible)=>runInNewContext(code, {
    frameBetweenChrome,
    containerRef:{current:node(stage)},
    topChromeRef:{current:null},
    bottomChromeRef:{current:node({left:70,right:320,top:773,bottom:820})},
    mobileChromeRef:{current:node({left:8,right:382,top:697,bottom:798},mobileVisible)},
  });
  const phoneFrame=getFrame(true), desktop=getFrame(false);
  assert.equal(phoneFrame.y+phoneFrame.height,685);
  assert.equal(desktop.y+desktop.height,761);
  assert.equal(phoneFrame.x,12,'retain the compact HUD safety gutter');
  const anchor=placeCompactTileControls({x:210,y:661,width:18,height:10},phoneFrame);
  assert.ok(anchor.y+anchor.height<=685);
  assert.match(app,/new ResizeObserver\(measure\)[\s\S]+?mobileChromeRef\.current/);
});
