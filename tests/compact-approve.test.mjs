import {UNAVAILABLE_PROJECT_MEDIA} from '../src/hosted-workspace.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import postcss from 'postcss';
import { videoHudGeometry } from '../src/editor-overlays.ts';
import { COMPACT_EDITOR_QUERY, placeCompactApproval } from '../src/compact-editor.ts';

const read = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const app = read('App.tsx');
const file = ts.createSourceFile('App.tsx',app,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const statement = file.statements.find(node => ts.isVariableStatement(node)
  && node.declarationList.declarations.some(decl => decl.name.getText(file)==='Tile'));
assert.ok(statement, 'render actual Tile component');
const require = createRequire(import.meta.url);
const code = ts.transpileModule(statement.getText(file), {
  compilerOptions: { target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.React, module:ts.ModuleKind.CommonJS },
}).outputText;
function harness() {
  const controls = [], compactControls = [];
  const Tile = runInNewContext(code + '\nTile;', {
    require, React, UNAVAILABLE_PROJECT_MEDIA, useState:React.useState, useRef:React.useRef, useEffect:React.useEffect, useLayoutEffect:React.useEffect, GRID:16,
    Button: props => {
      controls.push(props);
      const { tint, size, icon, ...button } = props;
      return React.createElement('button', button, icon);
    },
    CompactButton: props => {
      compactControls.push(props);
      const { size, tint, icon, ...button } = props;
      return React.createElement('button',button,icon);
    },
    StyleboardIcon: () => null, Hand: () => null, Skeleton: () => null,
    boardExternalUrl: url => url,
    useTilePlayback: () => ({capture:'idle',siteLive:false,autoplay:false,video:{current:null}}),
    PlaybackButtons: props => React.createElement('span', {'data-preview-controls':props.isVideo && !props.detachedVideo}),
    isIdbUrl: () => false, effectiveMediaKind: tile => tile.kind,
    videoHudGeometry, TILE_HUD_INSET:9, TILE_HUD_BUTTON:32,
    createPortal: html => html,
  });
  const approvals = [];
  const base = {
    item:{id:'approved-card',kind:'image',url:'https://example.com/image.png',gx:0,gy:0,gw:10,gh:10,approved:false},
    displayWidth:160,displayHeight:160,selected:true,compactHud:false,canResize:true,
    compactHudHostRef:{current:{}},inlineApproval:true,mediaAllowed:true,
    onApprove:id => approvals.push(id),
  };
  return { controls, compactControls, approvals, render(overrides) {
    controls.length = 0;compactControls.length = 0;
    return renderToStaticMarkup(React.createElement(Tile,{...base,...overrides}));
  }, base };
}

test('tile mounts only one approval action on compact editor and preserves full desktop HUD', () => {
  const {render, controls, compactControls, approvals, base} = harness();
  const compact = render({compactEditor:true});
  assert.deepEqual(compactControls.map(control => control['aria-label']), ['Approve item']);
  assert.doesNotMatch(compact,/sb-resize-handle|sb-tile-swap-overlay|Copy media|Delete item|Pan media/);
  compactControls[0].onClick();
  assert.deepEqual(approvals,['approved-card']);
  const approved = render({compactEditor:true,item:{...base.item,approved:true}});
  assert.match(approved,/aria-label="Unapprove item" aria-pressed="true"/);
  const small = render({compactEditor:true,compactHud:true,inlineApproval:false,approvalX:26,approvalY:58});
  assert.match(small,/sb-tile-approval-portal[^>]+style="left:26px;top:58px"/);
  assert.deepEqual(compactControls.map(control => control['aria-label']), ['Approve item']);
  assert.equal((render({compactEditor:true, selected:false, inlineApproval:false}).match(/<button/g)||[]).length,0);
  const tablet = render({compactEditor:true,tablet:true});
  assert.match(tablet,/aria-label="Approve item"/);
  assert.equal(controls.length,0,'no extra desktop controls on tablet');
  assert.equal(compactControls.length,1);
  compactControls[0].onClick();
  assert.deepEqual(approvals,['approved-card','approved-card']);
  const desktop = render({compactEditor:false});
  assert.match(desktop,/aria-label="Move tile"/);
  assert.match(desktop,/aria-label="Delete item"/);
  assert.match(desktop,/aria-label="Copy media or link"/);
  assert.equal((desktop.match(/class="sb-resize-handle"/g)||[]).length,8);
});

test('video controls reserve their scaled area only for a mounted player, never a poster', () => {
  const {render,base}=harness();
  const tile={item:{...base.item,kind:'video',url:'https://example.com/file.mp4'},
    displayWidth:3840,displayHeight:2160,videoScale:0.25,isMoodboard:true};
  assert.match(render(tile),/--sb-video-inset:22(?:;|")/);
  assert.doesNotMatch(render({...tile,mediaAllowed:false}),/--sb-video-inset|<video/);
  assert.doesNotMatch(render({...tile,compactEditor:true}),/--sb-video-inset|Move tile/);
});

test('both HUD rows fit around the transformed video controls or detach together', () => {
  const position=(w,h,s,zoom=100,y=0)=>videoHudGeometry(w,h,s,{x:0,y,zoom},9,32);
  assert.deepEqual(position(3840,2160,.1),{bottom:9,compact:false});
  assert.deepEqual(position(3840,2160,.25),{bottom:22,compact:false});
  assert.deepEqual(position(640,360,1),{bottom:72,compact:false});
  assert.deepEqual(position(640,360,1,50),{bottom:9,compact:false});
  assert.deepEqual(position(640,360,1,150),{bottom:18,compact:false});
  assert.deepEqual(position(640,360,1,100,-25),{bottom:9,compact:false});
  assert.equal(position(320,144,1).compact,true);
  assert.equal(position(1600,416,.25).compact,false);
});

test('compact tiles retain native media playback and link content without editor actions', () => {
  const {render, compactControls, base} = harness();
  const video = render({compactEditor:true,item:{...base.item,kind:'video',url:'https://example.com/file.mp4'}});
  assert.match(video,/<video[^>]+controls=""[^>]+preload="none"/);
  assert.match(video,/Video preview image/);
  assert.match(video,/class="sb-compact-preview-actions" role="group" aria-label="Video playback controls"/);
  assert.deepEqual(compactControls.map(control => control['aria-label']), ['Approve item']);
  const link = render({compactEditor:true,item:{...base.item,kind:'site',url:'https://example.com/site'}});
  assert.match(link,/<a class="sb-tile-content-link"[^>]+href="https:\/\/example\.com\/site"[^>]+noopener noreferrer/);
  assert.match(link,/Site preview image/);
  assert.match(link,/aria-label="Site preview controls"/);
  assert.doesNotMatch(link,/sb-tile-open-original|sb-resize-handle|Copy media|Delete item/);
  assert.doesNotMatch(app,/PlaybackDialog/);
  assert.deepEqual(compactControls.map(control => control['aria-label']), ['Approve item']);
});

test('approval placement stays between independent glass plates and blocks stale edit gestures only', () => {
  const frame={x:12,y:71,width:366,height:698};
  assert.deepEqual(placeCompactApproval({x:100,y:130,width:100,height:100},frame,1),{inline:true});
  const clipped = placeCompactApproval({x:355,y:18,width:90,height:16},frame,1);
  assert.deepEqual(clipped,{inline:false,anchor:{x:334,y:71}});
  const bottom = placeCompactApproval({x:10,y:755,width:10,height:10},frame,1);
  assert.equal(bottom.anchor.y + 44, frame.y + frame.height);
  assert.deepEqual(placeCompactApproval({x:10,y:14,width:60,height:30},{...frame,width:42},1),{inline:false});
  assert.ok(read('hosted-access.css').includes('@media ' + COMPACT_EDITOR_QUERY));
  const rules = postcss.parse(read('styles.css'));
  let size = '';
  rules.walkRules('.sb-tile-hud.sb-tile-approval-only', block => block.walkDecls('--sb-hud-button-size', d => { size=d.value; }));
  assert.equal(size,'44px');
  assert.match(app,/if \(compactEditor && editGestureRef.current\) clearStageGestures\(\)/);
  assert.match(app,/const beginTileResize[\s\S]+?if \(compactEditor \|\| !stage/);
  assert.match(app,/const beginTileSwap[\s\S]+?if \(compactEditor \|\| !stage/);
  assert.match(app,/function onStagePointerMove[\s\S]+?gesture.kind === 'pinch'/);
  assert.match(app,/onClick:\(\)=>onApprove\(item.id\)/);
});
