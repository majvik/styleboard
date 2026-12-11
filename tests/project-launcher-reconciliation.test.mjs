import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

// Just the host methods React DOM's real production reconciler needs in this
// fixture. No browser, service, dependency download, or canvas is involved.
class Element extends EventTarget {
  constructor(name, ownerDocument, nodeType = 1) {
    super();
    Object.assign(this, {
      nodeType, ownerDocument, nodeName: name.toUpperCase(), tagName: name.toUpperCase(), localName: name,
      namespaceURI: 'http://www.w3.org/1999/xhtml', parentNode: null, childNodes: [], style: {},
      attributes: new Map(), text: '',
    });
  }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, anchor) {
    if (child.parentNode) child.parentNode.removeChild(child);
    const index = anchor === null ? this.childNodes.length : this.childNodes.indexOf(anchor);
    assert.notEqual(index, -1);
    this.childNodes.splice(index, 0, child);
    child.parentNode = this;
    return child;
  }
  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    assert.notEqual(index, -1);
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  set textContent(value) {
    this.text = String(value);
    for (const child of [...this.childNodes]) this.removeChild(child);
  }
  get textContent() { return this.text + this.childNodes.map(child => child.textContent).join(''); }
}
class Document extends Element {
  constructor() {
    super('#document', null, 9);
    this.documentElement = new Element('html', this);
    this.body = new Element('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }
  createElement(name) { return new Element(name, this); }
  createElementNS(_namespace, name) { return this.createElement(name); }
  createTextNode(text) {
    const node = new Element('#text', this, 3);
    node.textContent = text;
    return node;
  }
}
const oldDocument = globalThis.document;
const oldWindow = globalThis.window;
const document = new Document();
globalThis.document = document;
globalThis.window = { document, HTMLElement: Element, HTMLIFrameElement: class extends Element {} };
const require = createRequire(import.meta.url);
const oldNodeEnv = process.env.NODE_ENV;
let React, createRoot, flushSync;
try {
  process.env.NODE_ENV = 'production';
  React = require('react');
  ({ createRoot } = require('react-dom/client'));
  ({ flushSync } = require('react-dom'));
} finally {
  if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = oldNodeEnv;
}
test.after(() => {
  if (oldDocument === undefined) delete globalThis.document;
  else globalThis.document = oldDocument;
  if (oldWindow === undefined) delete globalThis.window;
  else globalThis.window = oldWindow;
});

const filename = new URL('../src/App.tsx', import.meta.url);
const text = readFileSync(filename, 'utf8');
const source = ts.createSourceFile('App.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const component = source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'AuthoringApp');
const returned = component?.body?.statements.find(ts.isReturnStatement)?.expression;
assert.ok(returned && ts.isJsxFragment(returned), 'Expected the real AuthoringApp JSX fragment for the reconciliation fixture');
const fragment = returned.getText(source);

function mount(t, jsx = fragment, initialNotice = false) {
  const controls = {};
  const activeEffect = () => {};
  const container = document.createElement('div');
  document.body.appendChild(container);
  function AppInner({ projectsOpen, onProjectsOpen, projectId }) {
    const [board, setBoard] = React.useState('Moodboard');
    controls.open = onProjectsOpen;
    controls.board = setBoard;
    return React.createElement('div', { className:'sb-app', 'data-open':projectsOpen, 'data-board':board, 'data-workspace':projectId },
      projectsOpen && React.createElement('aside', { 'aria-label':'Projects and workspaces' }),
    );
  }
  function EditorTooltips() { return null; }
  const compiled = ts.transpileModule(`
    function Container() {
      const [showNotice,setShowNotice] = React.useState(initialNotice);
      const [projectsOpen,setProjectsOpen] = React.useState(false);
      const [catalog,setCatalog] = React.useState({active:'shared'});
      controls.workspace = active => setCatalog({active});
      controls.notice = setShowNotice;
      const notice='Access notice', demo=true;
      const localStorage=undefined, mediaScope=undefined, hosted=undefined, hostedDraft=undefined;
      const onProjectAction=activeEffect;
      return ${jsx};
    }
    return Container;
  `, { compilerOptions:{jsx:ts.JsxEmit.React,target:ts.ScriptTarget.ES2022} }).outputText;
  const component = new Function('React','AppInner','EditorTooltips','controls','initialNotice','activeEffect','Button',compiled)(
    React,AppInner,EditorTooltips,controls,initialNotice,activeEffect,'button',
  );
  const root=createRoot(container);
  flushSync(()=>root.render(React.createElement(component)));
  t.after(()=>{ root.unmount(); container.parentNode.removeChild(container); });
  const editors = () => container.childNodes.filter(node => node.getAttribute('class') === 'sb-app');
  const states = () => editors().map(node => [node.getAttribute('data-open'),node.getAttribute('data-board')]);
  return {editors,states,open:value=>flushSync(()=>controls.open(value)),board:value=>flushSync(()=>controls.board(value)),
    workspace:value=>flushSync(()=>controls.workspace(value)),notice:value=>flushSync(()=>controls.notice(value))};
}

test('real AuthoringApp fragment keeps a single live editor across Projects and notice changes', t => {
  for (const initialNotice of [false,true]) {
    const ui=mount(t,fragment,initialNotice);
    const original=ui.editors()[0];
    assert.deepEqual(ui.states(),[['false','Moodboard']]);
    ui.board('Styleboard');
    for (const open of [true,false,true,false,true,false]) {
      ui.open(open);
      assert.equal(ui.editors().length,1,'opening or closing Projects must not leave an old editor');
      assert.equal(ui.editors()[0],original,'do not remount the editor to toggle Projects');
      assert.deepEqual(ui.states(),[[String(open),'Styleboard']]);
      assert.equal(original.childNodes.length,Number(open));
    }
    ui.notice(!initialNotice);
    assert.deepEqual(ui.editors(),[original]);
    ui.workspace('other');
    assert.equal(ui.editors().length,1);
    assert.notEqual(ui.editors()[0],original,'switching workspaces must remount the editor, not reuse its local board state');
    assert.equal(original.parentNode,null);
    assert.deepEqual(ui.states(),[['false','Moodboard']]);
  }
});

test('negative control: the former duplicate keys leave 1 → 2 → 3 direct editor nodes', t => {
  const ui=mount(t,`<>
    {showNotice && <div>{notice}</div>}
    <AppInner key={catalog.active} projectsOpen={projectsOpen} onProjectsOpen={setProjectsOpen} projectId={catalog.active} />
    <EditorTooltips key={catalog.active} />
  </>`);
  assert.equal(ui.editors().length,1);
  ui.open(true);
  assert.deepEqual(ui.states(),[['false','Moodboard'],['true','Moodboard']]);
  ui.open(false);
  assert.equal(ui.editors().length,3);
  ui.board('Styleboard');
  assert.deepEqual(ui.states(),[['false','Moodboard'],['true','Moodboard'],['false','Styleboard']]);
});
