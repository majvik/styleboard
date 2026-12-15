import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import * as projects from '../src/projects.ts';

const require = createRequire(import.meta.url);
const source = readFileSync(new URL('../src/ProjectPanel.tsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/project-panel.css', import.meta.url), 'utf8');
const compiled = transpileModule(source, {
  compilerOptions: { jsx: JsxEmit.ReactJSX, module: ModuleKind.CommonJS, target: ScriptTarget.ES2020 },
}).outputText;

const base = Date.now() - 12 * 60_000;
const one = { id: 'p-first', projectId: 'f-first', name: 'Workspace one', pinned: false, archived: false, editedAt: base, openedAt: base + 60_000 };
const untouched = { ...one, id: 'p-untouched', name: 'Untouched', editedAt: null };
const fixture = { version: 2, active: one.id, projects: [{ id: 'f-first', name: 'Styleboard', pinned: false }],
  workspaces: [one, untouched] };
const active = { state: 'active', expiresAt: Date.now() + 60_000 };

function mount(initial = {}) {
  const commands = [], state = [], refs = [];
  let stateIndex = 0, refIndex = 0, options = initial, element;
  const exports = {};
  runInNewContext(compiled, {
    exports,
    require(module) {
      if (module.endsWith('.css')) return {};
      if (module === './projects') return projects;
      if (module === 'react-dom') return { createPortal: node => node };
      if (module !== 'react') return require(module);
      return {
        useEffect() {},
        useState(init) {
          const i = stateIndex++;
          if (!(i in state)) state[i] = typeof init === 'function' ? init() : init;
          return [state[i], (change) => { state[i] = typeof change === 'function' ? change(state[i]) : change; }];
        },
        useRef(init) {
          const i = refIndex++;
          return (refs[i] ??= { current: init });
        },
      };
    },
    window: { innerWidth: 1280, innerHeight: 900 },
    document: { body: {} },
  });
  function render(next) {
    stateIndex = refIndex = 0;
    if (next) options = next;
    return (element = exports.ProjectPanel({ catalog: fixture, onClose() {}, onCommand(c) { commands.push({...c}); }, ...options }));
  }
  function flatten(node, into = []) {
    if (Array.isArray(node)) node.forEach(child => flatten(child, into));
    else if (node?.props) { into.push(node); flatten(node.props.children, into); }
    return into;
  }
  function workspaceRow(name, group = 'project') {
    return flatten(element).find(node => node.props['data-group'] === group &&
      flatten(node).some(btn => btn.props['data-workspace-id'] && btn.props['aria-label']?.startsWith(name)));
  }
  const focus = [];
  const anchor = { focus: () => focus.push('anchor'), getBoundingClientRect: () => ({top:140,right:310,bottom:174}) };
  const clickMore = (row) => flatten(row).find(n => n.props.className?.includes('sb-project-workspace-more'))
    .props.onClick({ currentTarget: anchor });
  const text = (el) => typeof el === 'string' ? el : Array.isArray(el) ? el.map(text).join('') : el?.props ? text(el.props.children) : '';
  const menuButton = (title) => {
    const popup = flatten(element).find(n=>n.props.id === 'sb-project-action-popup');
    return flatten(popup).find(n => n.type === 'button' && text(n).trim() === title);
  };
  render();
  return { render, flatten, get element() { return element; }, workspaceRow, clickMore, menuButton, commands, focus, anchor };
}

test('all row actions are siblings of open and remain hit-testable while the real timestamp stays visible', () => {
  const ui=mount();
  const row=ui.workspaceRow(one.name);
  const controls=ui.flatten(row);
  const pick=controls.find(n=>n.props['data-workspace-id'] === one.id);
  assert.equal(ui.flatten(pick).filter(n=>n.type==='button').length,1, 'nested action buttons would retarget native clicks');
  controls.find(n=>n.props['aria-label']==='Pin workspace').props.onClick();
  assert.deepEqual(ui.commands,[{kind:'pin-workspace',id:one.id}]);
  const actual=new Date(base).toISOString();
  assert.equal(controls.find(n=>n.type==='time').props.dateTime,actual);
  assert.equal(ui.flatten(ui.workspaceRow(one.name,'recent')).find(n=>n.type==='time').props.dateTime,actual,
    'opening cannot replace last edited time in Recent');
  assert.equal(ui.flatten(ui.workspaceRow(untouched.name)).some(n=>n.type==='time'),false);
  assert.doesNotMatch(css,/sb-project-(?:row-action|workspace-more)[^{]*\{[^}]*pointer-events:\s*none/);
  assert.doesNotMatch(css,/sb-project-thread[^{}]*time[^{}]*\{[^}]*opacity:\s*0/);
  assert.match(css,/sb-project-thread-actions\s*\{\s*grid-column:\s*3/);
  assert.match(css,/any-pointer:\s*coarse/);
});

test('a verified active link adds the leading eye and offers Stop sharing without selecting a workspace', () => {
  const ui=mount({ workspaceSharing:{[one.id]:active}, canCommand:()=>true });
  const row=ui.workspaceRow(one.name);
  const pick=ui.flatten(row).find(n=>n.props['data-workspace-id']===one.id);
  assert.equal(pick.props['aria-label'],one.name+', actively shared');
  assert.equal(pick.props.children[0].props.className,'sb-project-share-mark');
  ui.clickMore(row); ui.render();
  assert.equal(ui.menuButton('Share workspace'),undefined);
  assert.equal(ui.menuButton('Stop sharing').props['data-danger'],true);
  ui.menuButton('Stop sharing').props.onClick();
  assert.deepEqual(ui.commands,[{kind:'stop-sharing-workspace',id:one.id}]);
  assert.deepEqual(ui.focus,['anchor']);
});

test('unverified or expired shares never paint an eye; permission gate controls Share and all mutations', () => {
  for (const status of [{state:'active',expiresAt:Date.now()-1},{state:'inactive'},{state:'checking'},undefined]) {
    const ui=mount({ workspaceSharing:{[one.id]:status}, canCommand:()=>true });
    const row=ui.workspaceRow(one.name);
    assert.equal(ui.flatten(row).some(n=>n.props.className==='sb-project-share-mark'),false);
    ui.clickMore(row); ui.render();
    if (status && status.state!=='checking') {
      ui.menuButton('Share workspace').props.onClick();
      assert.deepEqual(ui.commands,[{kind:'share-workspace',id:one.id}]);
    } else assert.equal(ui.menuButton('Share workspace'),undefined);
  }
  const readonly=mount({ workspaceSharing:{[one.id]:active}, canCommand:c=>c.kind==='open' });
  const row=readonly.workspaceRow(one.name);
  assert.equal(readonly.flatten(row).some(n=>n.props['aria-label']==='Actions for '+one.name),false);
  assert.equal(readonly.flatten(readonly.element).some(n=>n.props['aria-label']==='New project'),false);
  assert.equal(readonly.commands.length,0);
});

test('keyboard context menu opens the same actions, and Escape restores focus without selection', () => {
  const ui=mount();
  const pick=ui.flatten(ui.workspaceRow(one.name)).find(n=>n.props['data-workspace-id']);
  let stopped=0;
  pick.props.onKeyDown({key:'F10',shiftKey:true,currentTarget:ui.anchor,preventDefault(){stopped++},stopPropagation(){stopped++}});
  ui.render();
  assert.equal(stopped,2);
  assert.ok(ui.menuButton('Rename'));
  const popup=ui.flatten(ui.element).find(n=>n.props.id==='sb-project-action-popup');
  popup.props.onKeyDown({key:'Escape',preventDefault(){stopped++},stopPropagation(){stopped++}});
  ui.render();
  assert.equal(ui.menuButton('Rename'),undefined);
  assert.deepEqual(ui.focus,['anchor']);
  assert.deepEqual(ui.commands,[]);
});
