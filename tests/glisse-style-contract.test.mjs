import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SegmentedControl,Select} from 'glisse';
import {parse} from 'postcss';

const directory=new URL('../src/',import.meta.url);
const read=name=>readFileSync(new URL(name,directory),'utf8');

test('authored actions share a keyboard outline; no surface or pointer state adds a competing stroke',()=>{
  const names=readdirSync(directory).filter(x=>x.endsWith('.css'));
  for(const name of names.filter(x=>!['chrome-theme.css','field-focus.css'].includes(x))){
    parse(read(name)).walkRules(rule=>{
      if(rule.selector==='.sb-settings-window .sb-settings-title:focus')return;
      if(!/:focus|:focus-within|data-focus-ring/.test(rule.selector))return;
      rule.walkDecls(/^(outline|box-shadow|--tw-ring)/,decl=>assert.fail(name+' has a separate focus indicator: '+rule.selector+' '+decl.prop));
    });
  }
  const root=parse(read('chrome-theme.css'));
  let outlines=0;
  root.walkDecls('outline',decl=>{
    if(decl.value==='none'){assert.match(decl.parent.selector,/:focus:not\(:focus-visible\)/);return;}
    outlines++;
    assert.match(decl.parent.selector,/:focus-visible/);
    assert.equal(decl.value,'2px solid var(--sb-focus-ink)');
  });
  assert.equal(outlines,1);
  assert.match(read('chrome-theme.css'),/@media \(forced-colors: active\)[\s\S]+--sb-focus-ink: Highlight/);
  assert.ok(read('main.tsx').indexOf('chrome-theme.css')>read('main.tsx').indexOf('field-focus.css'));
});

test('review and legacy share selectors use stock material with native selection semantics',()=>{
  const tabs=renderToStaticMarkup(createElement(SegmentedControl,{items:[{value:'moodboard',label:'Moodboard'},{value:'styleboard',label:'Styleboard'}],value:'styleboard','aria-label':'Boards'}));
  assert.match(tabs,/role="radiogroup"/);
  assert.match(tabs,/lg-tab-bar-glass/);
  assert.match(tabs,/role="radio"[^>]+aria-checked="true"/);
  const select=renderToStaticMarkup(createElement(Select,{id:'share-fixture',items:[{value:'0',label:'First'}],value:'0'}));
  assert.match(select,/lg-glass lg-select/);
  assert.match(select,/<select id="share-fixture"[^>]*>/);
  const share=read('ProjectShareViewer.tsx'),review=read('HostedReviewGate.tsx');
  assert.match(share,/<Select id="sb-share-workspace"/);
  assert.match(share,/<SegmentedControl className="sb-share-tabs"/);
  assert.match(review,/<SegmentedControl className="sb-review-board-tabs"/);
  assert.match(review,/<Button[^>]+className="sb-review-save"/);
});

test('only one Glisse material per desktop corner; approval color never shares the focus rule',()=>{
  const app=read('App.tsx');
  assert.equal(Array.from(app.matchAll(/<Button className="sb-toolbar-material sb-shell-corner sb-shell-corner-(?:left|right)"/g)).length,2);
  assert.doesNotMatch(app,/<Glass className="sb-toolbar-material sb-shell-corner/);
  assert.match(read('chrome-theme.css'),/--sb-approved-color: #10b981/);
  for(const file of ['styles.css','hosted-review.css','project-share-viewer.css']){
    assert.match(read(file),/var\(--sb-approved-color\)/);
  }
  assert.match(app,/data-glisse-backdrop=\{tablet \? undefined : ''\}/);
  assert.doesNotMatch(read('hosted-access.css'),/\.sb-mobile-board-controls[^}]*backdrop-filter:/);
});

test('project navigator, menu portal and passive tooltip opt out of refracting the editor while retaining Glisse',()=>{
  const project=read('ProjectPanel.tsx'),tips=read('EditorTooltips.tsx');
  assert.match(project,/<Glass[^>]+id="sb-projects-panel"[^>]+role="complementary"[^>]+data-glisse-refraction="off"/);
  assert.match(project,/<Glass[^>]+id="sb-project-action-popup"[^>]+data-theme="dark"[^>]+data-glisse-refraction="off"/);
  assert.match(tips,/<Glass[^>]+role="tooltip"[^>]+data-glisse-refraction="off"/);
  assert.match(tips,/createPortal[\s\S]+tip.host/);
  assert.doesNotMatch(read('ProjectShareViewer.tsx')+read('ProjectShareDialog.tsx'),/className="(?:sb-share-viewer )?sb-share-status"/);
  assert.match(read('ProjectShareDialog.tsx'),/className="sb-project-share-feedback" role="status"/);
});
