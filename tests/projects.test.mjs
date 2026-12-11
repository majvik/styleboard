import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ScriptTarget, transpileModule } from 'typescript';
import { SHARED_PROJECT, PROJECT_CATALOG_KEY, loadProjectCatalog, projectStorageKey,
  recordProjectAction, saveProjectValue } from '../src/projects.ts';

const first = 'p-' + 'a'.repeat(24), second = 'p-' + 'b'.repeat(24);
const projectBoard = 'styleboard:styleboard';
const workspace = () => {
  const values = new Map([
    ['styleboard:moodboard', '[{"id":"legacy-mood"}]'],
    ['styleboard:styleboard', '[{"id":"legacy-style"}]'],
    ['sb:canvas:styleboard', '{"w":3840,"h":3840}'],
    ['sb:cloud-pending:styleboard', '1'],
    ['unrelated-media-cache', 'unchanged'],
  ]);
  return {
    values, getItem: key => values.get(key) ?? null,
    setItem: (key, val) => { values.set(key, val); }, removeItem: key => values.delete(key),
  };
};

test('existing shared board keys load unmodified; local project boards and sizes do not overlap', () => {
  const db = workspace(), baseline = new Map(db.values);
  assert.equal(loadProjectCatalog(db).active, SHARED_PROJECT);
  assert.equal(projectStorageKey(SHARED_PROJECT, projectBoard), projectBoard);
  for (const [id, name, size] of [[first, 'Editorial', 1920], [second, 'Campaign', 4096]]) {
    recordProjectAction(db, { kind: 'new', id, name, at: 1723400421000 + size });
    assert.ok(saveProjectValue(db, id, 'styleboard:moodboard', JSON.stringify([name])));
    assert.ok(saveProjectValue(db, id, projectBoard, JSON.stringify(['idb:' + name])));
    assert.ok(saveProjectValue(db, id, 'sb:canvas:styleboard', JSON.stringify({ w: size, h: size })));
  }
  assert.equal(loadProjectCatalog(db).active, second);
  recordProjectAction(db, { kind: 'select', id: first });
  assert.equal(loadProjectCatalog(db).active, first, 'reload uses the selected local project');
  assert.match(db.getItem(projectStorageKey(first, projectBoard)), /idb:Editorial/);
  assert.match(db.getItem(projectStorageKey(second, 'styleboard:moodboard')), /Campaign/);
  for (const [key, val] of baseline) assert.equal(db.getItem(key), val);
});

test('pin/rename/archive/restore preserve content date; deletion blocks stale cross-tab writes', () => {
  const db = workspace(), at = 1723400421000;
  recordProjectAction(db, { kind: 'new', id: first, name: 'Editorial', at });
  recordProjectAction(db, { kind: 'edit', id: first, at: at + 1000 });
  saveProjectValue(db, first, projectBoard, 'original local media refs');
  saveProjectValue(db, first, 'sb:canvas:styleboard', 'restorable size');
  for (const action of [{kind:'pin'}, {kind:'rename',name:'New name'}, {kind:'archive'}]) {
    recordProjectAction(db, { ...action, id: first });
    assert.equal(loadProjectCatalog(db).projects.find(p => p.id === first).editedAt, at + 1000);
  }
  assert.equal(loadProjectCatalog(db).active, SHARED_PROJECT);
  assert.equal(saveProjectValue(db, first, projectBoard, 'late archived tab'), false);
  recordProjectAction(db, { kind: 'restore', id: first });
  assert.equal(db.getItem(projectStorageKey(first, projectBoard)), 'original local media refs');
  assert.equal(db.getItem(projectStorageKey(first, 'sb:canvas:styleboard')), 'restorable size');
  assert.equal(recordProjectAction(db, { kind: 'delete', id: SHARED_PROJECT }).removed, false);
  const staleCatalogFromAnotherTab = db.getItem(PROJECT_CATALOG_KEY);
  assert.equal(recordProjectAction(db, { kind: 'delete', id: first }).removed, true);
  db.setItem(PROJECT_CATALOG_KEY, staleCatalogFromAnotherTab);
  assert.equal(loadProjectCatalog(db).projects.some(p => p.id === first), false);
  assert.equal(db.getItem(projectStorageKey(first, projectBoard)), null);
  assert.equal(saveProjectValue(db, first, projectBoard, 'late deleted tab'), false);
  assert.equal(db.getItem(projectBoard), '[{"id":"legacy-style"}]');
  assert.equal(db.getItem('unrelated-media-cache'), 'unchanged');
  assert.ok(db.getItem(PROJECT_CATALOG_KEY));
});

test('actual sidebar delete action requires the exact project name and cannot target shared boards', async () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /<AppInner key=\{catalog.active\}/);
  assert.match(app, /saveBoard\(boardRef.current, itemsRef.current, projectId\)/);
  assert.match(app, /aria-controls="sb-projects-panel" aria-expanded=\{projectsOpen\}/);
  assert.match(app, /if \(!cloudEnabled\) return;\s*const requestedBoard = board/);
  assert.doesNotMatch(app, /(?:\bwindow\.)?(?:confirm|prompt|alert)\(/);
  const fn = app.slice(app.indexOf('async function projectCommand'), app.indexOf('  function switchBoard'));
  const db = workspace();
  recordProjectAction(db, { kind:'new', id:first, name:'Editorial', at:1723400421000 });
  saveProjectValue(db, first, projectBoard, 'project snapshot');
  const projects = loadProjectCatalog(db).projects;
  const local = projects.find(p => p.id === first);
  const shared = projects.find(p => p.id === SHARED_PROJECT);
  let reply, count = 0;
  const context = {
    projectId: SHARED_PROJECT, savingBoard:false, exportTaskRef:{current:{busy:false}}, heavyBusy:false,
    workspaceLive:{current:true}, SHARED_PROJECT, loadProjectCatalog, localStorage:db,
    askEditor: async () => { count++; return reply; }, showToast() {},
    onProjectAction: action => { recordProjectAction(db, action); return true; },
  };
  const action = runInNewContext(transpileModule(fn + '\nprojectCommand;', { compilerOptions: { target: ScriptTarget.ES2020 } }).outputText, context);
  await action('delete', shared);
  assert.equal(count, 0);
  for (const bad of [null, 'Wrong name']) {
    reply = bad;
    await action('delete', local);
    assert.equal(db.getItem(projectStorageKey(first, projectBoard)), 'project snapshot');
  }
  reply = 'Editorial';
  await action('delete', local);
  assert.equal(db.getItem(projectStorageKey(first, projectBoard)), null);
  assert.match(db.getItem(projectBoard), /legacy-style/);
});
