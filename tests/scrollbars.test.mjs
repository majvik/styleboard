import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import postcss from 'postcss';
import { installStyleboardScrollbars, SCROLLBAR_FADE_MS, SCROLLBAR_IDLE_MS } from '../src/scrollbars.ts';

function fixture({ desktop=true, forced=false, reduced=false }={}) {
  let now=0,next=0;
  const timers=new Map(), subscriptions=new Map(), animations=[];
  const screens={
    '(hover: hover) and (pointer: fine)': desktop,
    '(forced-colors: active)': forced,
    '(prefers-reduced-motion: reduce)': reduced,
  };
  const monitors=new Map();
  class Element {
    constructor(ownerDocument,native=false){
      this.ownerDocument=ownerDocument;this.native=native;this.isConnected=true;this.attrs=new Set();
    }
    closest(){return this.native?this:null;}
    matches(selector){assert.equal(selector,":focus-visible");return Boolean(this.keyboardFocus);}
    setAttribute(key){this.attrs.add(key);}
    removeAttribute(key){this.attrs.delete(key);}
    animate(keyframes,options){
      const animation={target:this,keyframes,options,cancelled:false,cancel(){this.cancelled=true;}};
      animations.push(animation);return animation;
    }
  }
  const doc={
    defaultView:{
      Element,performance:{now:()=>now},setTimeout(task,wait){const id=++next;timers.set(id,{task, at:now+wait});return id;},
      clearTimeout:id=>timers.delete(id),
      matchMedia(query){
        const listeners=new Set();
        const object={matches:screens[query],addEventListener:(_,fn)=>listeners.add(fn),removeEventListener:(_,fn)=>listeners.delete(fn),
          set(matches){this.matches=matches;for(const cb of listeners) cb();},listeners};
        monitors.set(query,object);return object;
      },
    },
    addEventListener(name,fn,options){subscriptions.set(name,{fn,options});},
    removeEventListener(name,fn,capture){if(subscriptions.get(name)?.fn===fn){assert.equal(capture,true);subscriptions.delete(name);}},
  };
  const root=doc.documentElement=new Element(doc);
  function tick(ms){
    const until=now+ms;
    while(true){
      const due=[...timers.entries()].filter(([,x])=>x.at<=until).sort(([,a],[,b])=>a.at-b.at)[0];
      if(!due)break;
      const [id,x]=due;now=x.at;timers.delete(id);x.task();
    }
    now=until;
  }
  return {doc,root,Element,tick,monitors,animations,subscriptions,timers,scroll:target=>subscriptions.get('scroll')?.fn({target})};
}
const css=readFileSync(new URL('../src/scrollbars.css',import.meta.url),'utf8');
const main=readFileSync(new URL('../src/main.tsx',import.meta.url),'utf8');
const sidebar=readFileSync(new URL('../src/project-panel.css',import.meta.url),'utf8');
const active=(el)=>el.attrs.has('data-sb-scrolling');
test('first-party CSS provides fixed narrow thumb geometry, both engines, and a transparent idle/track',()=>{
  assert.match(main,/installStyleboardScrollbars\(document\)/);
  assert.match(main,/import\.meta\.hot\.dispose\(stopScrollbars\)/);
  const ast=postcss.parse(css);
  const property=ast.nodes.find(node=>node.type==='atrule'&&node.name==='property');
  assert.equal(property.params,'--sb-scrollbar-visible');
  assert.ok(property.nodes.some(x=>x.prop==='inherits'&&x.value==='true'));
  assert.ok(property.nodes.some(x=>x.prop==='initial-value'&&x.value==='0'));
  const webkit=ast.nodes.find(node=>node.type==='atrule'&&node.name==='supports');
  assert.equal(webkit.params,'selector(::-webkit-scrollbar)');
  assert.match(webkit.toString(),/scrollbar-width: auto;[\s\S]*scrollbar-color: auto;/);
  assert.match(webkit.toString(),/::-webkit-scrollbar \{\s+width: 8px;\s+height: 8px;/);
  assert.match(webkit.toString(),/border-radius: 999px/);
  assert.match(ast.toString(),/scrollbar-width: thin/);
  assert.match(ast.toString(),/scrollbar-color: rgb\([^\n]+--sb-scrollbar-visible[^\n]+ transparent/);
  assert.match(ast.toString(),/:focus-visible/);
  assert.match(ast.toString(),/\[data-theme="light"\]/);
  assert.match(ast.toString(),/\[data-theme="dark"\]/);
  assert.match(ast.toString(),/\[data-scrollbar="native"\]/);
  assert.doesNotMatch(ast.toString(),/\b(?:overflow|scrollbar-gutter):|(?:scrollbar-width|display):\s*none/);
  assert.match(sidebar,/overflow: auto;/);
  assert.doesNotMatch(sidebar,/scrollbar-width|scrollbar-color/);
});
test('one capture listener shows only the actual scrolling pane, then fades per pane after its last scroll',()=>{
  const f=fixture();
  const stop=installStyleboardScrollbars(f.doc);
  assert.deepEqual(f.subscriptions.get('scroll').options,{capture:true,passive:true});
  assert.equal(f.root.attrs.has('data-sb-scrollbars'),true);
  const a=new f.Element(f.doc),b=new f.Element(f.doc);
  assert.equal(active(a),false);
  f.scroll(a); assert.equal(active(a),true);assert.equal(active(b),false);
  f.tick(225);f.scroll(a);f.scroll(b);
  assert.equal(f.timers.size,2);
  f.tick(SCROLLBAR_IDLE_MS-1);
  assert.equal(active(a),true); assert.equal(active(b),true);assert.equal(f.animations.length,0);
  f.tick(1);assert.equal(active(a),false);assert.equal(active(b),false);assert.equal(f.animations.length,2);
  assert.deepEqual(f.animations[0].keyframes,{'--sb-scrollbar-visible':['1','0']});
  assert.deepEqual(f.animations[0].options,{duration:SCROLLBAR_FADE_MS,easing:'ease-out'});
  f.scroll(a); assert.equal(f.animations.find(animation=>animation.target===a).cancelled,true);assert.equal(active(a),true);
  stop();assert.equal(f.subscriptions.size,0);assert.equal(f.timers.size,0);
  assert.equal(active(a),false);assert.equal(f.root.attrs.size,0);
});
test('document scroll, native opt-out, unrelated documents, reduced motion and high contrast stay safe',()=>{
  const f=fixture({reduced:true});
  const stop=installStyleboardScrollbars(f.doc);
  f.scroll(f.doc);assert.equal(active(f.root),true);
  const native=new f.Element(f.doc,true), outside=new f.Element({});
  f.scroll(native);f.scroll(outside);
  assert.equal(active(native),false);assert.equal(active(outside),false);
  f.tick(SCROLLBAR_IDLE_MS);assert.equal(active(f.root),false);assert.equal(f.animations.length,0);
  f.scroll(f.doc);assert.equal(active(f.root),true);
  f.monitors.get('(forced-colors: active)').set(true);
  assert.equal(f.root.attrs.size,0);assert.equal(f.timers.size,0);assert.equal(f.subscriptions.size,0);
  f.monitors.get('(forced-colors: active)').set(false);
  assert.equal(f.subscriptions.size,1);
  f.monitors.get('(hover: hover) and (pointer: fine)').set(false);
  assert.equal(f.subscriptions.size,0);assert.equal(f.root.attrs.size,0);
  stop();
});
test('touch-first and forced-colors environments start with the platform scrollbar',()=>{
  for(const options of [{desktop:false},{forced:true}]){
    const f=fixture(options);const stop=installStyleboardScrollbars(f.doc);
    assert.equal(f.subscriptions.size,0);assert.equal(f.root.attrs.size,0);stop();
  }
});

test('the keyboard-focused scroller stays readable rather than fading to transparent',()=>{
  const f=fixture();
  const stop=installStyleboardScrollbars(f.doc);
  const focused=new f.Element(f.doc);focused.keyboardFocus=true;
  f.scroll(focused);f.tick(SCROLLBAR_IDLE_MS);
  assert.equal(f.animations.length,0);
  assert.equal(active(focused),false); // CSS visibility now comes from :focus-visible.
  stop();
});
