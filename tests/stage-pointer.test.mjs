import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { isStageControl, isStageVideo, isStageComment, wantsStagePan } from '../src/stage-pointer.ts';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
const captureText = app.slice(app.indexOf('  function onStagePointerDownCapture('), app.indexOf('  function updateResizeDraft('))
  .replaceAll('event: React.PointerEvent<HTMLDivElement>', 'event').replaceAll(' as HTMLElement', '');
const hit = (...selectors) => ({ closest: raw => selectors.some(selector => raw.split(', ').includes(selector)) ? {} : null });
function route() {
  const calls = [];
  const mouseGestureRef = {current:null}, modifiersRef = {current:{space:true,ctrl:true}};
  const stage = { style:{}, focus:() => calls.push('stage focus'), setPointerCapture:() => calls.push('stage capture'),
    getBoundingClientRect:()=>({left:0,top:0}) };
  const handlers = runInNewContext(captureText + '\n({capture:onStagePointerDownCapture, bubble:onStagePointerDown})', {
    wantsStagePan, isStageControl, mouseGestureRef, modifiersRef, editGestureRef:{current:null}, touchPointersRef:{current:new Map()},
    touchMovedRef:{current:false}, touchGestureRef:{current:null}, cameraRef:{current:{moodboard:{scale:1,tx:0,ty:0}}}, board:'moodboard',
    stagePoint: (x,y) => ({x,y}),
  });
  const click = (target, ordinaryAction, override = {}) => {
    let taken = false;
    const event = {target,currentTarget:stage,pointerType:'mouse',button:0,ctrlKey:false,clientX:0,clientY:0,pointerId:1,
      preventDefault(){ calls.push('prevent default'); },stopPropagation(){ calls.push('stop'); taken=true; },...override};
    handlers.capture(event);
    if (!taken) handlers.bubble(event);
    if (!taken && ordinaryAction) ordinaryAction();
  };
  return {calls,mouseGestureRef,modifiersRef,click};
}

test('actual stage capture/bubble let every tile button win a primary mouse press while modifiers are held', () => {
  for (const label of ['Zoom out media', 'Zoom in media', 'Reset media view', 'Pan media', 'Move tile',
    'Copy media or link', 'Approve item', 'Delete item']) {
    assert.ok(app.includes(label), label);
    const { click, calls, mouseGestureRef } = route();
    click(hit('button'), () => calls.push(label), {ctrlKey:true});
    assert.deepEqual(calls, [label], label);
    assert.equal(mouseGestureRef.current, null);
  }
  assert.match(app, /beginTileSwap[\s\S]{0,600}!fromButton && \(modifiersRef.current.space \|\| event.ctrlKey\)/);
});

test('Space owns both edges over native tile video and starts a pan without consuming ordinary controls', () => {
  const { click, calls, mouseGestureRef, modifiersRef } = route();
  modifiersRef.current.space = false;
  const video = hit('video', '.sb-tile video');
  const start = app.indexOf('    const onKey = (event: KeyboardEvent)');
  const source = app.slice(start, app.indexOf('    const reset = () => {', start));
  let modal = false;
  const onKey = runInNewContext(source.replace('event: KeyboardEvent', 'event') + '\nonKey', {
    isStageControl, isStageVideo, isStageComment, modifiersRef, setSpaceHeld() {}, setCtrlHeld() {},
    document: { querySelector: () => modal },
  });
  const space = (type, target) => {
    let prevented = false;
    onKey({type, target, code:'Space', ctrlKey:false, preventDefault() { prevented = true; }});
    return prevented;
  };
  click(video, () => calls.push('play'));
  assert.deepEqual(calls, ['play']);
  assert.ok(space('keydown', video));
  assert.ok(space('keydown', video), 'repeats stay on the stage');
  assert.ok(space('keyup', video));
  assert.ok(space('keydown', video));
  click(video);
  assert.equal(mouseGestureRef.current?.kind, 'pan');
  assert.ok(space('keyup', hit('.sb-canvas-viewport')));
  assert.equal(modifiersRef.current.space, false);
  assert.equal(wantsStagePan({button:0, pointerType:'mouse', target:video, ctrlKey:false}, false), false);
  for (const control of ['button', 'input', 'textarea', 'select', 'video', 'iframe', '[contenteditable]:not([contenteditable="false"])']) {
    assert.equal(space('keydown', hit(control)), false, control);
    assert.equal(space('keyup', hit(control)), false, control);
  }
  modal = true;
  assert.equal(space('keydown', video), false);
  assert.equal(modifiersRef.current.space, false);
});

test('native touch controls and the compact HUD do not lose input; background and middle pan still work', () => {
  const touch = route();
  touch.click(hit('video'), () => touch.calls.push('play'), {pointerType:'touch'});
  assert.deepEqual(touch.calls, ['play']);
  assert.ok(isStageControl({parentElement:hit('button')}));
  assert.equal(wantsStagePan({target:hit('button','.sb-compact-tile-hud'),pointerType:'mouse',button:1,ctrlKey:false},true),false);
  const pin = hit('button','.sb-card-comments');
  assert.equal(wantsStagePan({target:pin,pointerType:'mouse',button:0,ctrlKey:false},false),false);
  assert.equal(wantsStagePan({target:pin,pointerType:'mouse',button:0,ctrlKey:false},true),true);
  assert.equal(wantsStagePan({target:pin,pointerType:'mouse',button:0,ctrlKey:true},false),true);
  assert.equal(wantsStagePan({target:pin,pointerType:'mouse',button:1,ctrlKey:false},false),true);
  assert.equal(wantsStagePan({target:pin,pointerType:'touch',button:0,ctrlKey:false},true),false);
  for (const [target, button, ctrlKey, space] of [[hit('.sb-tile'),0,false,true],[hit('.sb-tile'),0,true,false],[hit('button'),1,false,false]]) {
    const {click,calls,modifiersRef,mouseGestureRef} = route();
    modifiersRef.current.space = space;
    click(target,null,{button,ctrlKey});
    assert.ok(calls.includes('stage capture'));
    assert.equal(mouseGestureRef.current.kind,'pan');
  }
  const ordinary = route();
  ordinary.modifiersRef.current.space = false;
  ordinary.click(hit('.sb-tile'),()=>ordinary.calls.push('tile'));
  assert.deepEqual(ordinary.calls,['tile'],'stale Ctrl ref does not treat an unmodified press as pan');
  assert.match(app, /addEventListener\('visibilitychange', resetHidden\)/);
});

test('source geometry first pixel of a top HUD button is above its resize corner, exposed corner remains draggable', () => {
  const hud = [...css.matchAll(/\.sb-tile-hud \{([^}]*)\}/g)].map(m=>m[1]).find(rule=>rule.includes('--sb-hud-inset'));
  const resize = css.match(/\.sb-resize-handle\[data-edge\*=" "\] \{([^}]*)\}/)[1];
  const button = css.match(/\.sb-tile-hud \.sb-tile-hud-button \{([^}]*)\}/)[1];
  const z = rule=>Number(rule.match(/z-index:\s*(\d+)/)[1]);
  const inset = Number(hud.match(/--sb-hud-inset-screen,\s*(\d+)/)[1]);
  const corner = Number(resize.match(/calc\((\d+) \* var/)[1]);
  assert.match(hud,/pointer-events:\s*none/);
  assert.match(button,/pointer-events:\s*auto/);
  assert.ok(inset < corner);
  const hits = (x,y) => [[x>=inset&&y>=inset,z(hud),'button'],[x<corner&&y<corner,z(resize),'resize']]
    .filter(([inside])=>inside).sort((a,b)=>b[1]-a[1])[0][2];
  assert.equal(hits(inset,inset),'button');
  assert.equal(hits(1,1),'resize');
});

test('comment keyboard Space can pan on pointer-down without suppressing a native point activation',()=>{
  const { click, calls, mouseGestureRef, modifiersRef } = route();
  modifiersRef.current.space = false;
  const pin=hit('button','.sb-card-comments');
  click(pin,()=>calls.push('comment'));
  assert.deepEqual(calls,['comment']);
  modifiersRef.current.commentSpace=true;
  click(pin,()=>calls.push('unexpected comment'));
  assert.equal(mouseGestureRef.current?.kind,'pan');
  assert.deepEqual(calls,['comment','prevent default','stop','stage focus','stage capture']);
});
