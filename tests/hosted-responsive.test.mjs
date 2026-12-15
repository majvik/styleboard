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

test('bare controls have no shared surface; only phone Save spans safe width and tablet Save docks right', () => {
  const editorChrome = '.sb-editor-chrome > .sb-mobile-board-controls';
  const editorTop = '.sb-editor-chrome > .sb-mobile-board-top';
  const editorSave = '.sb-editor-chrome > .sb-mobile-board-bottom';
  const reviewTop = '.sb-review-top .sb-review-chrome.lg-glass';
  const reviewSave = '.sb-review-page > .sb-review-mobile-save';
  const tablet = declarations(authorCss,mobile,editorChrome);
  assert.equal(tablet.get('width'),'max-content');
  assert.match(tablet.get('max-inline-size'),/var\(--sb-mobile-inset-start\).*var\(--sb-mobile-inset-end\)/);
  assert.equal(tablet.get('--sb-mobile-inset-start'),'calc(env(safe-area-inset-left, 0px) + 16px)');
  assert.equal(tablet.get('--sb-mobile-inset-end'),'calc(env(safe-area-inset-right, 0px) + 16px)');
  assert.match(declarations(authorCss,mobile,editorTop).get('inset-block-start'),/safe-area-inset-top/);
  assert.equal(declarations(authorCss,mobile,editorTop).get('flex-wrap'),'wrap');
  assert.match(declarations(authorCss,mobile,editorSave).get('inset-block-end'),/safe-area-inset-bottom/);
  assert.equal(declarations(authorCss,phone,editorChrome).get('width'),undefined);
  assert.equal(declarations(authorCss,phone,editorTop).get('width'),undefined);
  assert.match(declarations(authorCss,phone,editorSave).get('width'),/^calc\(100%/);
  assert.equal(declarations(authorCss,phone,'.sb-editor-chrome > .sb-mobile-board-bottom .sb-mobile-board-save.lg-button[data-size]').get('inline-size'),'100%');
  assert.equal(declarations(reviewCss,null,reviewTop).get('width'),'fit-content');
  assert.equal(declarations(reviewCss,phone,reviewTop).get('width'),undefined);
  assert.match(declarations(reviewCss,mobile,'.sb-review-top').get('top'),/safe-area-inset-top/);
  assert.equal(declarations(reviewCss,mobile,reviewSave).get('position'),'fixed');
  assert.match(declarations(reviewCss,mobile,reviewSave).get('inset-block-end'),/safe-area-inset-bottom/);
  assert.equal(declarations(reviewCss,mobile,reviewSave).get('width'),'max-content');
  assert.match(declarations(reviewCss,phone,reviewSave).get('width'),/^calc\(100%/);
  assert.equal(declarations(reviewCss,phone,'.sb-review-mobile-save .sb-review-mobile-save-button.lg-button[data-size]').get('inline-size'),'100%');
  assert.equal(declarations(reviewCss,null,'.sb-review-mobile-save').get('display'),'none');
  assert.equal(declarations(reviewCss,null,'.sb-review-toolbar .sb-review-save').get('display'),undefined);
  assert.equal(tablet.get('pointer-events'),'none');
  assert.equal(tablet.get('gap'),'var(--sb-compact-gap)');
  assert.equal(declarations(authorCss,mobile,'.sb-app[data-sb-tablet] .sb-editor-chrome > .sb-mobile-board-bottom').get('inset-inline-start'),'auto');
  assert.equal(declarations(reviewCss,mobile,'.sb-review-page[data-sb-tablet] > .sb-review-mobile-save').get('inset-inline-start'),'auto');
  assert.equal(declarations(reviewCss,mobile,'.sb-review-compact-top').get('gap'),'var(--sb-compact-gap)');
  for (const rule of [tablet,declarations(reviewCss,mobile,reviewSave)]) {
    for (const property of ['background','border','box-shadow','backdrop-filter']) assert.ok(!rule.has(property));
  }
  authorCss.walkRules(rule=>{
    if (rule.selector.includes('[data-sb-tablet]')) {
      assert.doesNotMatch(rule.selector,/\.lg-glass/,'tablet should only select dock layout, not disable material');
      rule.walkDecls(d=>assert.notEqual(d.prop,'backdrop-filter'));
    }
  });
  assert.doesNotMatch(app,/data-glisse-refraction=\{tablet/);
  assert.match(app,/data-glisse-backdrop=\{tablet \? undefined : ''\}/);
  assert.equal(declarations(reviewCss,mobile,'.sb-review-page').get('padding-block-end'),'var(--sb-review-bottom-reserve)');
  assert.equal(declarations(reviewCss,mobile,'.sb-review-cards :is(button, a, video)').get('scroll-margin-block-end'),
    'var(--sb-review-bottom-reserve)');
});

test('small screens replace shortcut hints without adding editor controls or changing their authority', () => {
  const hidden = '.sb-editor-chrome > :is(.sb-editor-top, .sb-editor-bottom, .sb-shell-corner, .sb-project-panel),\n  body > .sb-project-action-popup';
  assert.equal(declarations(authorCss,mobile,hidden).get('display'),'none');
  assert.equal(declarations(authorCss,mobile,'.sb-empty > :is(.sb-empty-keyboard, span)').get('display'),'none');
  assert.equal(declarations(authorCss,mobile,'.sb-empty > .sb-empty-touch').get('display'),'block');
  assert.equal(declarations(authorCss,null,'.sb-mobile-board-controls, .sb-empty > .sb-empty-touch').get('display'),'none');
  assert.match(app,/className="sb-board-empty-overlay pointer-events-none[^"]*"/);
  assert.match(app,/className="sb-empty-title sb-empty-touch">This board is empty/);
  const top=app.match(/<div ref=\{mobileTopChromeRef\}[^>]+>[\s\S]+?<\/div>/)?.[0];
  const bottom=app.match(/<div ref=\{mobileBottomChromeRef\}[^>]+>[\s\S]+?<\/div>/)?.[0];
  assert.match(top,/CompactBoardControls[\s\S]+onValueChange=\{switchBoard\}[\s\S]+resetLabel="Reset artboard view" onReset=\{resetView\}/);
  assert.doesNotMatch(top,/saveExplicit|sb-mobile-board-save|<Glass/);
  assert.match(bottom,/className="sb-mobile-board-save"[\s\S]+?onClick=\{saveExplicit\}/);
  assert.doesNotMatch(bottom,/Moodboard|Styleboard|resetView|<Glass/);
  assert.match(app,/const saveExplicit = hosted\?\(\)=>void saveHostedWorkspace\(\):saveBoardOnDevice/);
  assert.match(app,/onApprove=\{approveTile\}/);
  assert.match(review,/data-tooltip="Reset requires editor access" aria-label="Reset"[\s\S]*?onClick=\{requestEditor\}/);
  assert.match(review,/const saveApprovals = \(\) => void perform\('review-save'\)/);
  const mobileSave=review.match(/<div[^>]*sb-review-mobile-save[^>]*>[\s\S]+?<\/div>/)?.[0];
  assert.match(mobileSave,/onClick=\{saveApprovals\}/);
  assert.doesNotMatch(mobileSave,/requestEditor|Approve.*Unapprove/);
  assert.match(review,/className:'sb-review-approve'[\s\S]+?onClick:\(\) => toggle\(card\)/);
  assert.match(review,/\{compact \? <CompactButton \{\.\.\.approve\} icon=\{icon\}/);
});

test('both visible compact plates are measured, including a wrapped top, without changing desktop HUD bounds', () => {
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
  const getFrame=(compact, wrapped = false)=>runInNewContext(code, {
    frameBetweenChrome,
    containerRef:{current:node(stage)},
    topChromeRef:{current:node({left:70,right:320,top:20,bottom:76})},
    bottomChromeRef:{current:node({left:70,right:320,top:773,bottom:820})},
    mobileTopChromeRef:{current:node({left:60,right:330,top:47,bottom:wrapped?151:103},compact)},
    mobileBottomChromeRef:{current:node({left:8,right:382,top:750,bottom:806},compact)},
  });
  const phoneFrame=getFrame(true), wrapFrame=getFrame(true,true), desktop=getFrame(false);
  assert.equal(phoneFrame.y,115);
  assert.equal(wrapFrame.y,163);
  assert.equal(phoneFrame.y+phoneFrame.height,738);
  assert.equal(wrapFrame.y+wrapFrame.height,738);
  assert.equal(desktop.y,88);
  assert.equal(desktop.y+desktop.height,761);
  assert.equal(phoneFrame.x,12,'retain the compact HUD safety gutter');
  const anchor=placeCompactTileControls({x:210,y:725,width:18,height:10},wrapFrame);
  assert.ok(anchor.y>=163 && anchor.y+anchor.height<=738);
  assert.match(app,/new ResizeObserver\(measure\)[\s\S]+?mobileTopChromeRef\.current, mobileBottomChromeRef\.current/);
  const empty=declarations(authorCss,mobile,'.sb-app .sb-board-empty-overlay');
  assert.match(empty.get('inset-block-start'),/--sb-frame-top/);
  assert.match(empty.get('inset-block-end'),/--sb-frame-bottom-edge/);
});

test('compact Glisse leaves selection as a thumb and gives keyboard one focus outline, including forced colors', () => {
  const chrome = postcss.parse(read('chrome-theme.css'));
  const root = ':where(.sb-app, .sb-access-page, .sb-review-page, .sb-share-viewer, .sb-project-action-popup)\n  :is(button, a[href], summary)';
  const focused = root + ':focus-visible,\nlabel:has(input[type="file"]:focus-visible)';
  assert.equal(declarations(chrome,null,root).get('-webkit-tap-highlight-color'),'transparent');
  assert.equal(declarations(chrome,null,root+':focus:not(:focus-visible)').get('outline'),'none');
  assert.equal(declarations(chrome,null,focused).get('outline'),'2px solid var(--sb-focus-ink)');
  assert.equal(declarations(chrome,null,'.sb-compact-glisse').get('--sb-control-focus-offset'),'-3px');
  assert.equal(declarations(chrome,'(forced-colors: active)',':where(:root, [data-theme])').get('--sb-focus-ink'),'Highlight');
  const selected = '.sb-compact-glisse.lg-segmented .lg-tab[aria-checked="true"]';
  assert.equal(declarations(authorCss,'(forced-colors: active)',selected).get('background-color'),'Highlight');
  assert.equal(declarations(chrome,'(forced-colors: active)',selected + ':focus-visible').get('outline-color'),'HighlightText');
  assert.equal(declarations(authorCss,'(prefers-reduced-motion: reduce)','.sb-compact-glisse.lg-button').get('scale'),'none');
  authorCss.walkRules(rule=>{
    if (!rule.selector.includes('.sb-compact-glisse')) return;
    rule.walkDecls(/^(backdrop-filter|box-shadow|outline)/,d=>{
      assert.ok(d.prop==='outline' || d.prop.startsWith('outline-'),'vendor optical styling is not overridden');
      assert.match(rule.selector,/:focus/,'selection alone never gains a focus outline');
    });
  });
});
