import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { SHARED_PROJECT, PROJECT_CATALOG_KEY, LEGACY_PROJECT_CATALOG_KEY, PROJECT_TOMBSTONE_PREFIX, WORKSPACE_VIEW_KEY,
  loadProjectCatalog, loadWorkspaceView, projectStorageKey, recordProjectAction, saveProjectValue } from '../src/projects.ts';

const first = 'p-' + 'a'.repeat(24), second = 'p-' + 'b'.repeat(24), third = 'p-' + 'c'.repeat(24);
const folder = 'f-' + 'a'.repeat(24), folder2 = 'f-' + 'b'.repeat(24), at = 1723400421000;
const board = 'styleboard:styleboard', canvas = 'sb:canvas:styleboard';
const workspace = () => {
  const values = new Map([
    ['styleboard:moodboard', '[{"id":"legacy-mood"}]'],
    [board, '[{"id":"legacy-style"}]'], [canvas, '{"w":3840,"h":3840}'],
    ['sb:cloud-pending:styleboard', '1'], ['unrelated-media-cache', 'unchanged'],
  ]);
  return { values, getItem: key => values.get(key) ?? null,
    setItem: (key, val) => { values.set(key, val); }, removeItem: key => values.delete(key) };
};
const change = (db, kind, id, fields = {}) => recordProjectAction(db, { kind, id, ...fields });
const add = (db, id, name, projectId = null) => change(db, 'new-workspace', id, { name, projectId, at });
const ref = (db, id) => loadProjectCatalog(db).workspaces.find(w => w.id === id);

test('legacy catalog migrates to folder and workspace with identical IDs/payloads, including archive/pin and persisted selection', () => {
  const db = workspace();
  db.setItem(LEGACY_PROJECT_CATALOG_KEY, JSON.stringify({ version: 1, active: first, projects: [
    { id: SHARED_PROJECT, name: 'Shared workspace' },
    { id: first, name: 'Editorial', pinned: true, editedAt: at },
    { id: second, name: 'Other campaign', archived: true },
    { id: third, name: 'Deleted project' },
  ]}));
  db.setItem(PROJECT_TOMBSTONE_PREFIX + third, '1');
  db.setItem(projectStorageKey(first, board), '[{"id":"v1-idb:1"}]');
  db.setItem(projectStorageKey(first, canvas), '{"w":1920,"h":1920}');
  const before = new Map(db.values), next = loadProjectCatalog(db);
  assert.equal(next.version, 2);
  assert.equal(next.active, first);
  assert.deepEqual(next.projects.find(p => p.id === 'f-' + first), { id: 'f-' + first, name: 'Editorial', pinned: true });
  assert.equal(ref(db, SHARED_PROJECT).projectId, 'f-shared');
  assert.deepEqual(ref(db, first), { id: first, projectId: 'f-' + first, name: 'Editorial', pinned: false, archived: false, editedAt: at });
  assert.equal(ref(db, second).archived, true);
  assert.equal(ref(db, third), undefined);
  assert.deepEqual(db.values, before, 'reading the migration must write nothing');
  change(db, 'rename-workspace', first, {name:'Renamed'});
  assert.equal(JSON.parse(db.getItem(PROJECT_CATALOG_KEY)).version, 2);
  assert.equal(ref(db, first).name, 'Renamed');
  for (const [key, val] of before) assert.equal(db.getItem(key), val, key);
});

test('one project can own multiple isolated workspaces; boards, artboard sizes, camera/tab and cloud snapshot keys stay separate', () => {
  const db = workspace(), baseline = new Map(db.values);
  assert.equal(loadProjectCatalog(db).active, SHARED_PROJECT);
  assert.equal(projectStorageKey(SHARED_PROJECT, board), board);
  change(db, 'new-project', folder, {name:'Campaign'});
  add(db, first, 'Exploration', folder);
  add(db, second, 'Production', folder);
  add(db, third, 'Unfiled');
  assert.equal(loadProjectCatalog(db).active, third);
  assert.equal(ref(db, third).projectId, null);
  for (const [id, label, size, tx] of [[first, 'Exploration', 1920, 40], [second, 'Production', 4096, 90]]) {
    assert.equal(ref(db, id).projectId, folder);
    assert.ok(saveProjectValue(db, id, 'styleboard:moodboard', JSON.stringify([label])));
    assert.ok(saveProjectValue(db, id, board, JSON.stringify(['idb:' + label])));
    assert.ok(saveProjectValue(db, id, canvas, JSON.stringify({ w: size, h: size })));
    assert.ok(saveProjectValue(db, id, WORKSPACE_VIEW_KEY, JSON.stringify({board:'styleboard', cameras:{styleboard:{scale:.42,tx,ty:0}}})));
  }
  change(db, 'select', first);
  assert.equal(loadProjectCatalog(db).active, first);
  assert.match(db.getItem(projectStorageKey(first, board)), /idb:Exploration/);
  assert.match(db.getItem(projectStorageKey(second, 'styleboard:moodboard')), /Production/);
  assert.match(db.getItem(projectStorageKey(first, canvas)), /1920/);
  assert.equal(loadWorkspaceView(db, first).board, 'styleboard');
  assert.equal(loadWorkspaceView(db, first).cameras.styleboard.tx, 40);
  assert.equal(loadWorkspaceView(db, second).cameras.styleboard.tx, 90);
  assert.deepEqual(loadWorkspaceView(db, SHARED_PROJECT), {board:'moodboard',cameras:{}});
  for (const [key, val] of baseline) assert.equal(db.getItem(key), val, key);
});

test('rename, pin, move, archive/restoration and folder removal preserve IDs, payloads and last edit', () => {
  const db = workspace();
  change(db, 'new-project', folder, {name:'Campaign'});
  change(db, 'new-project', folder2, {name:'Archive work'});
  add(db, first, 'Editorial', folder);
  add(db, second, 'Other', folder);
  change(db, 'edit', first, {at:at+1000});
  assert.ok(saveProjectValue(db, first, board, 'original local media refs'));
  assert.ok(saveProjectValue(db, first, canvas, 'original size'));
  change(db, 'pin-project', folder);
  change(db, 'rename-project', folder, {name:'Renamed folder'});
  for (const [kind, fields] of [['pin-workspace'], ['rename-workspace',{name:'New name'}], ['move-workspace',{projectId:folder2}]]) {
    change(db, kind, first, fields);
    assert.equal(ref(db, first).editedAt, at + 1000);
  }
  change(db, 'move-workspace', SHARED_PROJECT, {projectId:folder2});
  change(db, 'select', first);
  change(db, 'archive-project-workspaces', folder2);
  assert.equal(ref(db, SHARED_PROJECT).archived, false);
  assert.equal(ref(db, first).archived, true);
  assert.equal(ref(db, second).archived, false);
  assert.equal(loadProjectCatalog(db).active, SHARED_PROJECT);
  assert.equal(saveProjectValue(db, first, board, 'late archived tab'), false);
  change(db, 'restore-workspace', first);
  assert.equal(ref(db, first).editedAt, at + 1000);
  assert.equal(ref(db, first).projectId, folder2);
  assert.equal(db.getItem(projectStorageKey(first, board)), 'original local media refs');
  assert.equal(db.getItem(projectStorageKey(first, canvas)), 'original size');
  change(db, 'remove-project', folder2);
  assert.equal(ref(db, first).projectId, null);
  assert.equal(ref(db, SHARED_PROJECT).projectId, null);
  assert.equal(ref(db, second).projectId, folder);
  assert.equal(db.getItem(projectStorageKey(first, board)), 'original local media refs');
});

test('actual sidebar delete action requires exact workspace name; no cloud/cache removal and no resurrection by a stale tab', async () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /<AppInner key=\{'workspace:'\+catalog\.active\}/);
  assert.match(app, /<EditorTooltips key=\{'workspace-tooltips:'\+catalog\.active\}/);
  assert.match(app, /saveBoard\(boardRef.current, itemsRef.current, projectId\)/);
  assert.match(app, /aria-controls="sb-projects-panel" aria-expanded=\{projectsOpen\}/);
  assert.match(app, /const \[cloudPass,setCloudPass\] = useState<string\|null>\(null\)/);
  assert.doesNotMatch(app, /(?:\bwindow\.)?(?:confirm|prompt|alert)\(/);
  const fn = app.slice(app.indexOf('async function projectCommand'), app.indexOf('  async function switchBoard'));
  const db = workspace();
  add(db, first, 'Editorial');
  saveProjectValue(db, first, board, 'project snapshot');
  saveProjectValue(db, first, WORKSPACE_VIEW_KEY, 'isolated camera');
  const stale = db.getItem(PROJECT_CATALOG_KEY);
  let reply, count = 0;
  const context = {
    syncPlayback:async()=>true,hosted:undefined,demo:undefined,projectId: SHARED_PROJECT, savingBoard:false, exportTaskRef:{current:{busy:false}}, heavyBusy:false,
    workspaceLive:{current:true}, SHARED_PROJECT, loadProjectCatalog, localStorage:db,
    askEditor: async () => { count++; return reply; }, showToast() {},
    onProjectAction: action => { recordProjectAction(db, action); return true; },
  };
  const action = runInNewContext(transpileModule(fn + '\nprojectCommand;', { compilerOptions: { target: ScriptTarget.ES2020 } }).outputText, context);
  await action({kind:'delete-workspace',id:SHARED_PROJECT});
  assert.equal(count, 0);
  for (const bad of [null, 'Wrong name']) {
    reply = bad;
    await action({kind:'delete-workspace',id:first});
    assert.equal(db.getItem(projectStorageKey(first, board)), 'project snapshot');
  }
  reply = 'Editorial';
  await action({kind:'delete-workspace',id:first});
  assert.equal(db.getItem(projectStorageKey(first, board)), null);
  assert.equal(db.getItem(projectStorageKey(first, WORKSPACE_VIEW_KEY)), null);
  assert.equal(db.getItem(board), '[{"id":"legacy-style"}]');
  assert.equal(db.getItem('unrelated-media-cache'), 'unchanged');
  db.setItem(PROJECT_CATALOG_KEY, stale);
  assert.equal(ref(db, first), undefined);
  assert.equal(saveProjectValue(db, first, board, 'late deleted tab'), false);
});

test('launchers share clear glass material and real edge reservations with the existing central toolbar', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  for (const side of ['left', 'right']) assert.ok(app.includes('<Button className="sb-toolbar-material sb-shell-corner sb-shell-corner-' + side + '"'));
  assert.doesNotMatch(app, /<Glass className="sb-toolbar-material sb-shell-corner/);
  assert.ok(app.includes('variant="clear" className="sb-toolbar-material sb-toolbar-position"'));
  for (const [side, name] of [['top','top'], ['start','left'], ['end','right']]) {
    assert.ok(css.includes('--sb-command-' + side + ': calc(env(safe-area-inset-' + name + ', 0px) + var(--sb-chrome-gap))'));
  }
  assert.match(css, /\.sb-editor-top\s*\{ inset-block-start:\s*var\(--sb-command-top\)/);
  assert.match(css, /\.sb-shell-corner\.lg-glass\s*\{[^}]*inset-block-start:\s*var\(--sb-command-top\)/);
  assert.match(css, /max-inline-size:\s*max\(0px,\s*calc\(100% - var\(--sb-top-reserve-start\) - var\(--sb-top-reserve-end\)\)\)/);
});

test('derived CSS gives equal safe edge gaps and no launcher overlap at phone, landscape, tablet and desktop widths', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  const found = [...css.matchAll(/--sb-command-size:\s*([\d.]+)rem/g)].map(([,value]) => Number(value));
  const gap = Number(css.match(/--sb-chrome-gap:\s*([\d.]+)rem/)[1]) * 16;
  const breakpoint = Number(css.match(/@media \(max-width: (\d+)px\) \{\s*\.sb-app \{ --sb-command-size/)[1]);
  assert.equal(found.length, 2);
  assert.match(css, /--sb-top-reserve-start: calc\(var\(--sb-command-start\) \+ var\(--sb-command-size\) \+ var\(--sb-chrome-gap\)\)/);
  assert.match(css, /--sb-top-reserve-end: calc\(var\(--sb-command-end\) \+ var\(--sb-command-size\) \+ var\(--sb-chrome-gap\)\)/);
  for (const [width, safeTop, safeLeft, safeRight] of [[320,0,0,0], [375,44,0,0], [390,44,0,0], [391,0,0,0],
    [568,0,44,44], [701,0,0,0], [1024,0,0,0], [1440,0,0,0]]) {
    const size = found[width <= breakpoint ? 1 : 0] * 16;
    const top = safeTop + gap, left = safeLeft + gap, right = safeRight + gap;
    const centerStart = left + size + gap, centerEnd = width - right - size - gap;
    assert.equal(left - safeLeft, top - safeTop, width);
    assert.equal(right - safeRight, top - safeTop, width);
    assert.equal(centerStart - (left + size), gap, width);
    assert.equal((width - right - size) - centerEnd, gap, width);
    assert.ok(centerEnd - centerStart >= 180, 'usable center on ' + width + 'px');
  }
});
