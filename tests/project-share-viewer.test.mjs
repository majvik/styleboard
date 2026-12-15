import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const {Button,Glass,SegmentedControl,Select}=require('glisse');
const source = readFileSync(new URL('../src/ProjectShareViewer.tsx', import.meta.url), 'utf8');
const board = { width: 1000, height: 500, items: [
  { kind: 'image', url: 'https://images.example.com/demo.png', x: 100, y: 30, w: 200, h: 140, approved: true },
  { kind: 'video', url: 'https://images.example.com/demo.mp4', x: 300, y: 30, w: 200, h: 140 },
  { kind: 'site', url: 'https://site.example.com/', x: 500, y: 30, w: 200, h: 140 },
  { kind: 'site', url: 'https://127.0.0.1/', x: 700, y: 30, w: 200, h: 140 },
] };
const snapshot = { name: 'Fictional studio', workspaces: [{ name: 'Trial', boards: { moodboard: board, styleboard: board } }] };
const flat = x => !x ? [] : Array.isArray(x) ? x.flatMap(flat) : [x, ...flat(x.props?.children)];
const node = (root, pred) => flat(root).find(pred);
const label = (root, title) => node(root, x => (x.type === 'button' || x.type===Button) && flat(x.props.children).some(v => typeof v === 'string' && v.trim() === title));
const external = root => flat(root).filter(x => x.props?.src || x.props?.href);

test('shared viewer withholds media, opens only intentional video, and never renders its read key', async () => {
  let index, slots;
  const effects = [];
  const key = 'synthetic-key-not-for-render';
  const state = new Map();
  const hooks = {
    useRef: current => ({ current }),
    useState(initial) { const i = index++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      const here = slots; return [slots[i], value => here[i] = typeof value === 'function' ? value(here[i]) : value]; },
    useEffect(effect) { effects.push(effect); },
  };
  let call;
  const module = { exports: {} };
  const compiled = ts.transpile(source, { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX });
  new Function('require', 'module', 'exports', compiled)(id => id === 'react' ? hooks
    : id === './project-share' ? { async loadProjectShare(value, signal) { call = { value, signal }; return { snapshot }; } }
    : id.endsWith('.css') ? {} : require(id), module, module.exports);
  function render(Component, props) {
    slots = state.get(Component) ?? [];
    state.set(Component, slots);
    index = 0;
    return Component(props);
  }
  const main = () => render(module.exports.ProjectShareViewer, { readKey: key });
  const canvas = view => node(view, x => x.type?.name === 'ShareCanvas');
  const loading = main();
  assert.ok(flat(loading).includes('Opening shared project'));
  assert.ok(node(loading,x=>x.type===Glass&&x.props.variant==='regular'));
  assert.ok(!JSON.stringify(loading).includes(key));
  const stop = effects.shift()();
  await Promise.resolve();
  assert.equal(call.value, key);
  const loaded = main();
  const view = () => render(loaded.type, loaded.props);
  const boardView = () => { const part = canvas(view()); return render(part.type, part.props); };
  assert.deepEqual(external(boardView()), []);
  assert.equal(node(view(),x=>x.type===Select).props.id,'sb-share-workspace');
  const boardTabs=node(view(),x=>x.type===SegmentedControl);
  assert.equal(boardTabs.props.value,'moodboard');
  boardTabs.props.onValueChange('styleboard');
  assert.equal(node(view(),x=>x.type===SegmentedControl).props.value,'styleboard');
  assert.deepEqual(external(boardView()), []);

  label(view(), 'Load external media').props.onClick();
  const consent = boardView();
  assert.equal(external(consent).length, 1);
  assert.equal(external(consent)[0].props.rel, 'noopener noreferrer');
  assert.equal(external(consent)[0].props.referrerPolicy, 'no-referrer');
  label(consent, 'Load image').props.onClick();
  const image = node(boardView(), x => x.type === 'img');
  assert.equal(image.props.referrerPolicy, 'no-referrer');
  assert.equal(image.props.loading, 'lazy');
  label(boardView(), 'Open video').props.onClick();
  assert.equal(node(boardView(), x => x.type === 'video').props.preload, 'none');
  assert.ok(!JSON.stringify(boardView()).includes(key));
  stop();
  assert.ok(call.signal.aborted);
});
