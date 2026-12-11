import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
const chrome = app.slice(app.indexOf('<div className="sb-editor-chrome">'), app.indexOf('aria-label="Artboard viewport"'));
const delegate = readFileSync(new URL('../src/EditorTooltips.tsx', import.meta.url), 'utf8');

test('editor toolbar, dock and Add media actions opt into the shared pointer/focus tooltip', () => {
  for (const hint of ['Switch between Moodboard and Styleboard', 'Canvas width', 'Canvas height',
    'Apply the artboard dimensions', 'Zoom out', 'Zoom in', 'Add media', 'Upload image or video',
    'Paste image from clipboard', 'Decrease shuffle intensity by 10', 'Set shuffle intensity from 0 to 100',
    'Increase shuffle intensity by 10', 'Reset the artboard view']) {
    assert.ok(chrome.includes('data-tooltip="' + hint + '"'), hint);
  }
  assert.match(chrome, /data-tooltip=\{exportingBoard \? 'Preparing export'[\s\S]*?Download ZIP of approved media and links/);
  assert.match(chrome, /data-tooltip=\{saveLabel\}/);
  assert.match(app, /const saveLabel = hosted\?\x27Save workspace to cloud\x27:\x27Save board on this device\x27/);
  assert.ok(delegate.includes("document.addEventListener('pointerover', open, true)"));
  assert.ok(delegate.includes("document.addEventListener('focusin', open, true)"));
});

test('dock tooltips consume Glisse-generated native titles without replacing the controls', () => {
  const block = app.match(/const dockTooltipRef = React\.useCallback\([\s\S]*?\}, \[board, heavyBusy\]\);/);
  assert.ok(block);
  assert.match(chrome, /aria-label="Board tools"\s+ref=\{dockTooltipRef\}/);
  const compiled = ts.transpile(block[0] + '\nrun(dockTooltipRef);', { target: ts.ScriptTarget.ESNext });
  let ref;
  runInNewContext(compiled, { board: 'moodboard', heavyBusy: false, React: { useCallback: f => f }, run: f => { ref = f; } });
  assert.doesNotThrow(() => ref(null));
  const buttons = ['Paste link from clipboard', 'Shuffle'].map(title => ({
    title, dataset: {}, removed: [], removeAttribute(name) { this.removed.push(name); }
  }));
  ref({ querySelectorAll(selector) { assert.equal(selector, '.lg-toolbar-item[title]'); return buttons; } });
  assert.deepEqual(buttons.map(b => b.dataset.tooltip), ['Paste link from clipboard', 'Shuffle']);
  assert.deepEqual(buttons.map(b => b.removed), [['title'], ['title']]);
});

test('nearest nested action wins for pointer and focus, including native top-layer media options', () => {
  class Element {
    constructor({ parent, tooltip, popover } = {}) {
      this.parent = parent; this.dataset = { tooltip }; this.popover = popover;
      this.isConnected = true; this.attrs = new Map();
    }
    closest(selector) {
      if ((selector === '[data-tooltip]' && this.dataset.tooltip) || (selector === '[popover]' && this.popover)) return this;
      return this.parent?.closest(selector) ?? null;
    }
    getBoundingClientRect() { return { left: 0, top: 20, bottom: 40, width: 40 }; }
    getAttribute(key) { return this.attrs.get(key) ?? null; }
    setAttribute(key, value) { this.attrs.set(key, value); }
    removeAttribute(key) { this.attrs.delete(key); }
  }
  class PointerEvent {
    constructor(target, pointerType = 'mouse') { Object.assign(this, { target, pointerType, type: 'pointerover' }); }
  }
  const handlers = {};
  const history = [];
  const body = new Element();
  const group = new Element({ parent: body, tooltip: 'Parent' });
  const popover = new Element({ parent: group, popover: true });
  const upload = new Element({ parent: popover, tooltip: 'Upload image or video' });
  const icon = new Element({ parent: upload });
  const width = new Element({ parent: group, tooltip: 'Canvas width' });
  const moduleBody = delegate.replace(/^import .*\n/gm, '').split('  return tip ? createPortal')[0].replace('export function ', 'function ');
  const compiled = ts.transpile(moduleBody + '\nreturn tip;\n}\nEditorTooltips();', { target: ts.ScriptTarget.ESNext });
  runInNewContext(compiled, {
    Element, Node: Element, PointerEvent, setTimeout: f => f(), clearTimeout() {},
    document: { body, addEventListener(type, cb) { handlers[type] = cb; } },
    window: { innerWidth: 360, innerHeight: 140, addEventListener() {} },
    useState: () => [undefined, value => history.push(value)], useEffect: f => f()
  });
  handlers.pointerover(new PointerEvent(icon, 'touch'));
  assert.equal(history.length, 0);
  handlers.pointerover(new PointerEvent(icon));
  assert.equal(history.at(-1).text, 'Upload image or video');
  assert.equal(history.at(-1).host, popover);
  handlers.focusin({ target: width, type: 'focusin' });
  assert.equal(history.at(-1).text, 'Canvas width');
  assert.equal(history.at(-1).host, body);
  assert.equal(upload.getAttribute('aria-describedby'), null);
  assert.equal(width.getAttribute('aria-describedby'), 'sb-editor-tooltip');
});
