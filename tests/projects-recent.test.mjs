import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROJECT_CATALOG_KEY, SHARED_PROJECT, RECENT_WORKSPACE_LIMIT, loadProjectCatalog, recentWorkspaces, recordProjectAction } from '../src/projects.ts';

const id = n => 'p-' + n.toString(16).padStart(24, '0');
const folder = 'f-' + 'a'.repeat(24);
function setup(count) {
  const values = new Map(), storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  recordProjectAction(storage, {kind:'new-project', id:folder, name:'Folder'});
  for (let i=1;i<=count;i++) recordProjectAction(storage, {kind:'new-workspace',id:id(i),projectId:folder,name:'Workspace '+i,at:i});
  return storage;
}

test('Recent uses durable opened and edited times, filters before limiting, and excludes archived or untouched shared workspaces', () => {
  const db = setup(9);
  recordProjectAction(db,{kind:'select',id:id(2),at:100});
  recordProjectAction(db,{kind:'edit',id:id(1),at:110});
  recordProjectAction(db,{kind:'archive-workspace',id:id(3)});
  const loaded = loadProjectCatalog(db);
  assert.equal(loaded.workspaces.find(w=>w.id===id(2)).openedAt,100);
  assert.deepEqual(recentWorkspaces(loaded.workspaces).slice(0,2).map(w=>w.id),[id(1),id(2)]);
  assert.equal(recentWorkspaces(loaded.workspaces).length,RECENT_WORKSPACE_LIMIT);
  assert.ok(recentWorkspaces(loaded.workspaces).every(w=>w.id!==SHARED_PROJECT&&w.id!==id(3)));
  assert.deepEqual(recentWorkspaces(loaded.workspaces,w=>w.id===id(4)).map(w=>w.id),[id(4)]);
  const first = loaded.workspaces.find(w=>w.id===id(1));
  assert.equal(recentWorkspaces([first,first]).length,1);
});

test('Pin is independent of original order or membership, durable, and toggleable both ways', () => {
  const db = setup(2), before = loadProjectCatalog(db);
  recordProjectAction(db,{kind:'pin-project',id:folder});
  recordProjectAction(db,{kind:'pin-workspace',id:id(1)});
  const after = loadProjectCatalog(db);
  assert.deepEqual(after.workspaces.map(w=>[w.id,w.projectId]),before.workspaces.map(w=>[w.id,w.projectId]));
  assert.deepEqual(after.projects.map(p=>p.id),before.projects.map(p=>p.id));
  assert.equal(after.projects.find(p=>p.id===folder).pinned,true);
  assert.equal(after.workspaces.find(w=>w.id===id(1)).pinned,true);
  recordProjectAction(db,{kind:'pin-project',id:folder});
  recordProjectAction(db,{kind:'pin-workspace',id:id(1)});
  assert.ok(!JSON.parse(db.getItem(PROJECT_CATALOG_KEY)).workspaces.some(w=>w.pinned));
  assert.ok(!loadProjectCatalog(db).projects.some(p=>p.pinned));
});

test('Panel renders Recent first, only shows Pinned when populated, keeps source rows and dispatches Copy project link', () => {
  const ui = readFileSync(new URL('../src/ProjectPanel.tsx',import.meta.url),'utf8');
  assert.ok(ui.indexOf('aria-label="Recent"')<ui.indexOf('aria-label="Pinned"'));
  assert.ok(ui.indexOf('aria-label="Pinned"')<ui.indexOf('aria-label="Projects"'));
  assert.match(ui,/pinned\.length > 0 \|\| pinnedProjects\.length > 0/);
  assert.match(ui,/hidden=\{recentCollapsed && !query\}/);
  assert.match(ui,/localStorage\.setItem\(recentKey/);
  assert.match(ui,/children\.map\(w => row\(w, 'project'\)\)/);
  assert.match(ui,/kind: 'share-project', id: menuProject\.id/);
});
