import * as HOSTED from '../src/hosted-workspace.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import * as ZIP from '../src/export-zip.ts';
import * as ART from '../src/editor-artboard.ts';
import * as PROJECTS from '../src/projects.ts';

const fakeRequire = name => ({
  './export-zip': ZIP, './editor-artboard': ART, './projects': PROJECTS, './hosted-workspace.ts': HOSTED,
})[name] ?? assert.fail('Unexpected module: ' + name);
const source = readFileSync(new URL('../src/project-backup.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const api = {};
runInNewContext(outputText, { exports: api, require: fakeRequire, Blob, TextDecoder, URL, setTimeout, clearTimeout });
const { createProjectBackup, readProjectBackup, restoreProjectBackup, PROJECT_BACKUP_LIMITS } = api;

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
// One actual synthetic 16px frame; the same public fixture also tests Styleboard handoff.
const MP4 = Buffer.from([
  'AAAAIGZ0eXBpc29tAAACAGlzb21pc282aXNvMm1wNDEAAAMsbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAAAAAQA',
  'AAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAgAAAi90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAA',
  'AAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAHLbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAABAAAAAAABV',
  'xAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABdm1pbmYAAAAUdm1oZAAAAAEAAAA',
  'AAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAATZzdGJsAAAA6nN0c2QAAAAAAAAAAQAAANptcD',
  'R2AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAABAAEABIAAAASAAAAAAAAAABE0xhdmM2Mi4xMS4xMDAgbXBlZzQAAAAAAAAAA',
  'AAAAAAAGP//AAAAYGVzZHMAAAAAA4CAgE8AAQAEgICAQSARAAAAAAMNQAADDUAFgICALwAAAbABAAABtYkTAAABAAAAASAA',
  'xI2IAA0AhAIUYwAAAbJMYXZjNjIuMTEuMTAwBoCAgAECAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAADDUAAAw1AAAA',
  'AEHN0dHMAAAAAAAAAAAAAABBzdHNjAAAAAAAAAAAAAAAUc3RzegAAAAAAAAAAAAAAAAAAABBzdGNvAAAAAAAAAAAAAAAobX',
  'ZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAAAYXVkdGEAAABZbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAb',
  'WRpcmFwcGwAAAAAAAAAAAAAAAAsaWxzdAAAACSpdG9vAAAAHGRhdGEAAAABAAAAAExhdmY2Mi4zLjEwMAAAAHBtb29mAAAA',
  'EG1maGQAAAAAAAAAAQAAAFh0cmFmAAAAJHRmaGQAAAA5AAAAAQAAAAAAAANMAABAAAAAABEBAQAAAAAAFHRmZHQBAAAAAAA',
  'AAAAAAAAAAAAYdHJ1bgAAAAUAAAABAAAAeAIAAAAAAAAZbWRhdAAAAbMAEAcAAAG2FgUYI9t+AAAAQ21mcmEAAAArdGZyYQ',
  'EAAAAAAAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAANMAQEBAAAAEG1mcm8AAAAAAAAAQw==',
].join(''), 'base64');
const bytes = async blob => Buffer.from(await blob.arrayBuffer());
const syntheticExpiry = 'https://example.invalid/fixture.mov?signature=synthetic-fixture&expires=999';
const tile = (id, url, kind = 'image', fields = {}) => ({ id, url, kind, gx: 2, gy: 2, gw: 6, gh: 4, approved: false, ...fields });
function project() {
  const view = { board: 'styleboard', cameras: { styleboard: { scale: .36, tx: -123, ty: 56 } } };
  const blank = (canvas = { w: 3840, h: 3840 }) => ({ canvas, items: [] });
  const workspace = id => ({ id, name: id === 'workspace1' ? 'Design desk' : 'Archive desk', pinned: true,
    archived: id !== 'workspace1', editedAt: 1234, openedAt: 4567, view: structuredClone(view),
    boards: { moodboard: blank({ w: 1920, h: 1080 }), styleboard: blank({ w: 65536, h: 65536 }) } });
  const a = workspace('workspace1'), b = workspace('workspace2');
  const cover = tile('cover', 'idb://demo-cover', 'image', { natW: 16, natH: 16, natR: 1, mediaView: { zoom: 150, x: -3, y: 1.5 } });
  a.boards.moodboard.items.push(cover);
  a.boards.styleboard.items.push(tile('motion', 'idb://demo-motion', 'video'));
  // Legacy over-cap boards are backed up and restored without clipping.
  for (let i = 0; i < 104; i++) a.boards.styleboard.items.push(tile('web' + i, 'https://example.invalid/reference/' + i, 'site', { gx: i * 7, approved: i === 3 }));
  b.boards.styleboard.items.push(tile('duplicate', cover.url), tile('expired', syntheticExpiry, 'video'));
  return { name: 'Two workspaces', pinned: true, workspaces: [a, b] };
}
function readLocal(ref) {
  if (ref === 'idb://demo-cover') return Promise.resolve(new Blob([GIF], { type: 'image/gif' }));
  if (ref === 'idb://demo-motion') return Promise.resolve(new Blob([MP4], { type: 'video/mp4' }));
  assert.fail('Backup must not read an external URL: ' + ref);
}
async function archive() { return await readProjectBackup((await createProjectBackup(project(), readLocal)).blob); }
const assertCode = (code, validate) => error => error?.code === code && (!validate || validate(error));

test('both boards, archive, >100 drafts, views and original synthetic video/image round-trip byte-exact', async () => {
  const observed = [];
  const input = project();
  const output = await createProjectBackup(input, ref => { observed.push(ref); return readLocal(ref); });
  assert.deepEqual(observed, ['idb://demo-cover', 'idb://demo-motion']);
  assert.equal(input.workspaces[0].boards.moodboard.items[0].url, 'idb://demo-cover', 'no change to editor model');
  assert.equal(output.blob.type, 'application/zip');
  assert.equal(output.localAssets, 2);
  assert.equal(output.externalReferences, 105);
  assert.equal(output.possiblyExpiringReferences, 1);
  const loaded = await readProjectBackup(output.blob);
  const [a, b] = loaded.project.workspaces;
  assert.equal(a.boards.styleboard.items.length, 105);
  assert.equal(a.boards.styleboard.items[0].approved, false);
  assert.equal(a.boards.moodboard.items[0].approved, false);
  assert.equal(a.boards.styleboard.items[4].approved, true);
  assert.equal(a.boards.styleboard.canvas.w, 65536);
  assert.equal(a.boards.moodboard.canvas.h, 1080);
  assert.equal(a.view.cameras.styleboard.tx, -123);
  assert.equal(a.boards.moodboard.items[0].mediaView.y, 1.5);
  assert.equal(b.archived, true);
  assert.equal(a.boards.moodboard.items[0].url, b.boards.styleboard.items[0].url, 'same original is referenced once');
  assert.equal(b.boards.styleboard.items[1].url, syntheticExpiry);
  assert.deepEqual(await bytes(loaded.assets.get('a000001')), GIF);
  assert.deepEqual(await bytes(loaded.assets.get('a000002')), MP4);
  assert.equal(loaded.assets.get('a000002').type, 'video/mp4');
});

test('rejects missing attachments, unsafe URLs and malformed ZIP without a partial result', async () => {
  await assert.rejects(createProjectBackup(project(), async () => null), assertCode('missing-media'));
  const input = project();
  input.workspaces[0].boards.moodboard.items[0].url = 'https://test:password@example.invalid/image.gif';
  await assert.rejects(createProjectBackup(input, readLocal), assertCode('invalid'));
  await assert.rejects(createProjectBackup(project(), async () => new Blob(['x'], { type: 'text/html' })), assertCode('invalid'));
  const good = (await createProjectBackup(project(), readLocal)).blob;
  const data = await bytes(good);
  const checksumCorrupted = Buffer.from(data);
  checksumCorrupted[32 + 'styleboard-project.json'.length] ^= 0x20;
  const methodCorrupted = Buffer.from(data);
  const directory = methodCorrupted.readUInt32LE(methodCorrupted.length - 6);
  methodCorrupted.writeUInt16LE(8, 8);
  methodCorrupted.writeUInt16LE(8, directory + 10);
  const pathCorrupted = Buffer.from(data);
  pathCorrupted.write('../', 30); pathCorrupted.write('../', directory + 46);
  for (const bad of [new Blob([checksumCorrupted]), new Blob([methodCorrupted]), new Blob([pathCorrupted]), good.slice(0, -1), new Blob([new Uint8Array(50)]),
    await ZIP.makeExportZip([{ path: 'styleboard-project.json', data: new Blob(['{}']) }, { path: 'media/a000001.bin', data: new Blob([GIF]) }])]) {
    await assert.rejects(readProjectBackup(bad), assertCode('invalid'));
  }
  const megabyte = new Blob([Buffer.alloc(1024 * 1024)]);
  const tooLarge = new Blob(Array(97).fill(megabyte), { type: 'image/gif' });
  assert.ok(tooLarge.size > PROJECT_BACKUP_LIMITS.fileBytes);
  await assert.rejects(createProjectBackup(project(), async () => tooLarge), assertCode('limit'));
});

function target() {
  const entries = new Map(), files = new Map();
  let calls = 0, rolledBack = 0;
  let policy = () => true;
  let fail = () => false;
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem(key, val) { if (fail(key)) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); entries.set(key, val); },
    removeItem: key => entries.delete(key),
  };
  const old = PROJECTS.newWorkspaceId();
  PROJECTS.recordProjectAction(storage, { kind: 'new-workspace', id: old, projectId: null, name: 'Existing unchanged', at: 1 });
  PROJECTS.saveProjectValue(storage, old, 'styleboard:styleboard', '[{"old":"untouched"}]');
  const start = new Map(entries);
  const opts = { storage, async stageMedia(assets) {
    const urls = new Map();
    for (const [id, file] of assets) { urls.set(id, 'idb://new-'+id); files.set('idb://new-'+id, file); }
    return { urls, async rollback() { rolledBack++; for (const url of urls.values()) files.delete(url); } };
  }, commitCatalog(priorRaw, next) {
    calls++;
    assert.ok(files.size > 0, 'media must finish before publication');
    assert.ok(entries.size > start.size, 'workspace storage must finish before publication');
    if (!policy() || storage.getItem(PROJECTS.PROJECT_CATALOG_KEY) !== priorRaw) return false;
    storage.setItem(PROJECTS.PROJECT_CATALOG_KEY, JSON.stringify(next));
    return true;
  } };
  return { storage, entries, files, opts, old, start, calls: () => calls, rolledBack: () => rolledBack,
    setPolicy: p => { policy = p; }, setFailure: f => { fail = f; } };
}

test('restore only creates fresh local IDs and publishes once after all staged metadata and media', async () => {
  const dest = target();
  const restored = await restoreProjectBackup(await archive(), dest.opts);
  assert.equal(dest.calls(), 1);
  assert.equal(dest.rolledBack(), 0);
  assert.equal(restored.active, dest.old);
  const folder = restored.projects.find(x => x.name === 'Two workspaces');
  assert.match(folder.id, /^f-[a-f0-9]{24}$/);
  const [added, archived] = restored.workspaces.filter(x => x.projectId === folder.id);
  assert.match(added.id, /^p-[a-f0-9]{24}$/);
  assert.equal(archived.archived, true);
  const read = (w, key) => JSON.parse(dest.storage.getItem(PROJECTS.projectStorageKey(w.id, key)));
  const [image] = read(added, 'styleboard:moodboard');
  const style = read(added, 'styleboard:styleboard');
  assert.equal(style.length, 105);
  assert.equal(style[0].kind, 'video');
  assert.match(style[0].id, /^[a-f0-9]{24}$/);
  assert.notEqual(style[0].id, image.id);
  assert.deepEqual(await bytes(dest.files.get(style[0].url)), MP4);
  assert.deepEqual(await bytes(dest.files.get(image.url)), GIF);
  assert.equal(read(added, PROJECTS.WORKSPACE_VIEW_KEY).cameras.styleboard.tx, -123);
  assert.equal(read(added, 'sb:canvas:styleboard').w, 65536);
  assert.equal(read(archived, 'styleboard:styleboard')[1].url, syntheticExpiry);
  for (const [key, val] of dest.start) {
    if (key !== PROJECTS.PROJECT_CATALOG_KEY) assert.equal(dest.storage.getItem(key), val);
  }
});

test('failed staging or concurrent catalog decision rolls back fresh data and never overwrites existing workspaces', async () => {
  const valid = await archive();
  const blocked = target();
  blocked.setFailure(key => key.includes('sb:canvas:styleboard'));
  await assert.rejects(restoreProjectBackup(valid, blocked.opts), assertCode('storage'));
  assert.equal(blocked.calls(), 0);
  assert.equal(blocked.rolledBack(), 1);
  assert.equal(blocked.files.size, 0);
  assert.deepEqual(blocked.entries, blocked.start);
  const raced = target();
  raced.setPolicy(() => {
    PROJECTS.recordProjectAction(raced.storage, { kind: 'rename-workspace', id: raced.old, name: 'Edited by another tab' });
    return false;
  });
  await assert.rejects(restoreProjectBackup(valid, raced.opts), assertCode('changed'));
  assert.equal(PROJECTS.loadProjectCatalog(raced.storage).workspaces.find(w => w.id === raced.old).name, 'Edited by another tab');
  assert.equal(raced.entries.size, raced.start.size);
  assert.equal(raced.files.size, 0);
  assert.equal(raced.rolledBack(), 1);
  const damaged = target();
  damaged.storage.setItem(PROJECTS.PROJECT_CATALOG_KEY, '{broken existing catalog');
  await assert.rejects(restoreProjectBackup(valid, damaged.opts), assertCode('storage'));
  assert.equal(damaged.storage.getItem(PROJECTS.PROJECT_CATALOG_KEY), '{broken existing catalog');
  assert.equal(damaged.files.size, 0);
});


test('detached owner recovery preserves the whole pair, local originals and missing private placements without a credential',async()=>{
  const source=project();
  const board=source.workspaces[0].boards.styleboard;
  board.items=HOSTED.hostedBackupReferences([...board.items,
    {...tile('old-private','', 'image',{gx:26,approved:true}),mediaKey:'hosted/known/secret-storage-marker',version:'old-occurrence-version'},
    {...tile('live-private','/.netlify/functions/hosted-workspace?op=media&id=live-private','video',{gx:40}),mediaKey:'hosted/known/another-marker',version:'live-occurrence-version'},
  ]);
  const packed=await createProjectBackup(source,readLocal);
  assert.equal(packed.unavailableMedia,2);
  const raw=(await bytes(packed.blob)).toString();
  assert.doesNotMatch(raw,/secret-storage-marker|another-marker|\.netlify|occurrence-version/);
  const parsed=await readProjectBackup(packed.blob);
  assert.equal(parsed.unavailableMedia,2);
  const dest=target(), next=await restoreProjectBackup(parsed,dest.opts);
  const fresh=next.workspaces.find(x=>x.name===source.workspaces[0].name).id;
  const get=board=>JSON.parse(dest.storage.getItem(PROJECTS.projectStorageKey(fresh,'styleboard:'+board)));
  assert.equal(get('moodboard').length,source.workspaces[0].boards.moodboard.items.length);
  const missing=get('styleboard').filter(card=>card.url===HOSTED.UNAVAILABLE_PROJECT_MEDIA);
  assert.deepEqual(missing.map(card=>[card.gx,card.approved]),[[26,true],[40,false]]);
  assert.ok(dest.files.size>0);
});

test('a restore which published before throwing retains its board bytes and media',async()=>{
  const dest=target(), valid=await archive();
  const real=dest.opts.commitCatalog;
  dest.opts.commitCatalog=(raw,next)=>{assert.equal(real(raw,next),true);throw Error('after publication');};
  await assert.rejects(restoreProjectBackup(valid,dest.opts),/restored files were kept/);
  assert.equal(dest.rolledBack(),0);
  assert.ok(dest.files.size>0);
  assert.ok(PROJECTS.loadProjectCatalog(dest.storage).workspaces.some(x=>x.id!==dest.old&&x.name==='Design desk'));
});


test('partially malformed catalog rows or duplicate IDs stop unrelated writes and Restore before any staging',async()=>{
  const good='p-'+'1'.repeat(24), other='p-'+'2'.repeat(24);
  const workspace={id:good,name:'Existing Alpha',projectId:null,pinned:false,archived:false,editedAt:null};
  const valid=await archive();
  for(const broken of [
    {version:2,active:good,projects:[],workspaces:[workspace,{...workspace,id:other,name:'   '}]},
    {version:2,active:good,projects:[],workspaces:[workspace,{...workspace,name:'Other duplicate row'}]},
    {version:2,active:good,projects:[null],workspaces:[workspace]},
    {version:2,active:good,projects:[],workspaces:[{...workspace,projectId:'f-shared'}]},
    {version:1,active:good,projects:[workspace,{...workspace,id:other,name:''}]},
  ]){
    const dest=target(), key=broken.version===2?PROJECTS.PROJECT_CATALOG_KEY:PROJECTS.LEGACY_PROJECT_CATALOG_KEY;
    if(broken.version===1)dest.storage.removeItem(PROJECTS.PROJECT_CATALOG_KEY);
    const raw=JSON.stringify(broken);
    dest.storage.setItem(key,raw);
    assert.throws(()=>PROJECTS.recordProjectAction(dest.storage,{kind:'pin-workspace',id:good}),/Unreadable project catalog entries/);
    await assert.rejects(restoreProjectBackup(valid,dest.opts),assertCode('storage'));
    assert.equal(dest.calls(),0);
    assert.equal(dest.files.size,0);
    assert.equal(dest.storage.getItem(key),raw);
    assert.equal(dest.storage.getItem(PROJECTS.projectStorageKey(dest.old,'styleboard:styleboard')),'[{"old":"untouched"}]');
  }
});
