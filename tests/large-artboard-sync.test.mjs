import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { register } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const loader = [
  'export function resolve(value, context, next) {',
  '  if (value === "./collaboration" && context.parentURL?.includes("/src/remote.ts")) {',
  '    return next("./collaboration.ts", context);',
  '  }',
  '  return next(value, context);',
  '}',
].join('\n');
register('data:text/javascript,' + encodeURIComponent(loader));

const moodLarge = { width: 65_536, height: 36_864 };
const moodSmall = { width: 3_840, height: 2_160 };
const styleLarge = { width: 65_536, height: 65_536 };
const tile = (id, gx = 0, gy = 0, extra = {}) => ({ id, gx, gy, gw: 1, gh: 1, url: 'https://example.test/' + id, kind: 'image', ...extra });
const meta = (artboard, baseArtboard, extra = {}) => ({ artboardMetadataVersion: 1, artboard, baseArtboard, ...extra });
const saveBody = (board, baseRevision, items, artboard) => artboard === undefined
  ? { board, baseRevision, items }
  : { board, baseRevision, items, artboardMetadataVersion: 1, artboard };

async function sqliteFixture(t) {
  const values = {
    CLOUDFLARE_ACCOUNT_ID: 'fixture-account', CLOUDFLARE_API_TOKEN: 'fixture-token',
    D1_DATABASE_ID: 'fixture-database', WRITE_PASSWORD: 'fixture-password',
    STYLEBOARD_LEGACY_CLOUD_ENABLED: 'true', STYLEBOARD_LEGACY_CLOUD_ORIGIN: 'https://fixture-board.example.test',
  };
  const old = Object.fromEntries(Object.keys(values).map(k => [k, process.env[k]]));
  Object.assign(process.env, values);
  t.after(() => {
    for (const [k,v] of Object.entries(old)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // Existing installs start from the original schema. The handler must be
  // able to replace a legacy board without a destructive ALTER/migration.
  const schema = await readFile(new URL('../netlify/schema.sql', import.meta.url), 'utf8');
  db.exec(schema.slice(0, schema.indexOf('CREATE TABLE IF NOT EXISTS sb_board_artboards')));
  const { handler } = await import('../netlify/functions/api.ts?fixture=' + encodeURIComponent(t.name));
  const batches = [];
  let beforeBatch;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { sql, params, batch } = JSON.parse(init.body);
    if (!batch) {
      let results = [];
      if (sql.trimStart().startsWith('CREATE TABLE')) db.exec(sql);
      else results = db.prepare(sql).all(...params);
      return Response.json({ success: true, result: [{ results }] });
    }
    batches.push(batch);
    const interleave = beforeBatch; beforeBatch = undefined; interleave?.();
    db.exec('BEGIN');
    try {
      const result = batch.map(stmt => ({
        success: true,
        meta: { changes: Number(db.prepare(stmt.sql).run(...(stmt.params || [])).changes) },
      }));
      db.exec('COMMIT');
      return Response.json({ success: true, result });
    } catch (error) {
      db.exec('ROLLBACK');
      return Response.json({ success: false, errors: [{ message: error.message }] }, { status: 400 });
    }
  });
  const req = async (op, body, board, knownRev, method = body === undefined ? 'GET' : 'POST') => {
    const query = new URLSearchParams({ op });
    if (board) query.set('board', board);
    if (knownRev !== undefined) query.set('knownRevision', String(knownRev));
    const r = await handler({
      rawUrl: 'https://fixture-board.example.test/api?' + query,
      httpMethod: method,
      headers: { 'x-pass': 'fixture-password', origin: 'https://fixture-board.example.test', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.statusCode, json: JSON.parse(r.body) };
  };
  return { req, batches, db, interleaveBeforeBatch: callback => { beforeBatch = callback; } };
}

test('modern save restores full 65k session, dimensions-only empty board and unchanged polls; stale CAS is a no-op', async t => {
  const { req, batches } = await sqliteFixture(t);
  const oldTile = tile('old');
  assert.equal((await req('save', saveBody('moodboard', 0, [oldTile]))).status, 200);
  const fresh = await req('list', undefined, 'moodboard');
  assert.equal(fresh.json.artboardMetadataVersion, 1);
  assert.equal(fresh.json.artboard, undefined);
  const edge = tile('edge', 4095, 2303, { mediaView: { zoom: 150, x: -1, y: 3 } });
  assert.deepEqual((await req('save-artboard', saveBody('moodboard', 1, [edge], moodLarge))).json,
    { ok: true, revision: 2, artboardMetadataVersion: 1, artboard: moodLarge });
  assert.equal(batches.at(-1).length, 5);
  const restored = await req('list', undefined, 'moodboard');
  assert.deepEqual(restored.json.artboard, moodLarge);
  assert.deepEqual(restored.json.items.map(x => x.id), ['edge']);
  assert.deepEqual(restored.json.items[0].mediaView, edge.mediaView);
  assert.equal(restored.json.items[0].artboardWidth, undefined);
  assert.equal(restored.json.items[0].artboardHeight, undefined);
  assert.deepEqual((await req('list', undefined, 'moodboard', 2)).json,
    { unchanged: true, revision: 2, artboardMetadataVersion: 1, artboard: moodLarge });
  const stale = await req('save-artboard', saveBody('moodboard', 1, [], moodSmall));
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.json.artboard, moodLarge);
  assert.deepEqual(await req('list', undefined, 'moodboard'), restored);
  assert.equal((await req('save-artboard', saveBody('moodboard', 2, [], moodLarge))).status, 200);
  assert.deepEqual((await req('list', undefined, 'moodboard')).json,
    { items: [], revision: 3, artboardMetadataVersion: 1, artboard: moodLarge });
});

test('legacy save and clear cannot overwrite a protected board; unrelated legacy board stays compatible', async t => {
  const { req, batches } = await sqliteFixture(t);
  assert.equal((await req('save-artboard', saveBody('moodboard', 0, [tile('edge', 4095)], moodLarge))).status, 200);
  assert.equal((await req('save', saveBody('styleboard', 0, [tile('other')]))).status, 200);
  const before = await Promise.all(['moodboard', 'styleboard'].map(b => req('list', undefined, b)));
  for (const rev of [undefined, 0, 1]) {
    const r = await req('save', saveBody('moodboard', rev, [tile('new')]));
    assert.equal(r.status, 428);
    if (rev !== undefined) assert.equal(r.json.code, 'upgrade_required');
  }
  for (const board of [undefined, 'moodboard']) {
    const r = await req('clear', {}, board);
    assert.equal(r.status, 428);
    assert.equal(r.json.code, 'upgrade_required');
  }
  const batchesBeforeInvalid = batches.length;
  assert.equal((await req('save', saveBody('styleboard', 1, [tile('too-large', 1250)]))).status, 428);
  assert.equal(batches.length, batchesBeforeInvalid);
  assert.deepEqual(await Promise.all(['moodboard', 'styleboard'].map(b => req('list', undefined, b))), before);
  assert.equal((await req('clear', {}, 'styleboard')).status, 200);
  assert.equal((await req('list', undefined, 'styleboard')).json.revision, 2);
});

test('new snapshots validate exact ratio/cap, partial cells and unknown version before a batch', async t => {
  const { req, batches } = await sqliteFixture(t);
  const invalid = [
    saveBody('moodboard', 0, [], { width: 65_552, height: 36_873 }),
    saveBody('moodboard', 0, [], { width: 4_000, height: 2_260 }),
    saveBody('moodboard', 0, [], { width: 1_600, height: 900 }),
    saveBody('styleboard', 0, [], { width: 1_000, height: 1_000 }),
    saveBody('styleboard', 0, [tile('out-of-bounds', 4096)], styleLarge),
    saveBody('moodboard', 0, [tile('partial-edge-cell', 0, 135)], moodSmall),
  ];
  for (const body of invalid) assert.equal((await req('save-artboard', body)).status, 400);
  const unsupported = { ...saveBody('moodboard', 0, [], moodSmall), artboardMetadataVersion: 2 };
  assert.equal((await req('save-artboard', unsupported)).status, 428);
  assert.equal((await req('save-artboard', undefined, 'moodboard')).status, 405);
  assert.equal(batches.length, 0);
  assert.equal((await req('save-artboard', saveBody('moodboard', 0, [tile('last-full-cell', 0, 134)], moodSmall))).status, 200);
});

function seedLegacyCards(db, board, items) {
  const insert = db.prepare('INSERT INTO sb_items (id,board,url,kind,gx,gy,gw,gh) VALUES (?,?,?,?,?,?,?,?)');
  for (const item of items) insert.run(item.id, board, item.url, item.kind, item.gx, item.gy, item.gw, item.gh);
}

test('existing multi-chunk replacement keeps media; a later storage failure rolls back every write', async t => {
  const { req, batches, db } = await sqliteFixture(t);
  const items = Array.from({ length: 1_450 }, (_, i) =>
    tile('x' + i, i, 0, {
      url: 'https://example.test/' + 'é'.repeat(250) + i,
      ...(i % 3 === 0 ? { kind: 'video', mediaView: { zoom: 125, x: 2, y: -3 } } : {}),
    }));
  seedLegacyCards(db, 'styleboard', items);
  const r = await req('save-artboard', saveBody('styleboard', 0, items, styleLarge));
  assert.equal(r.status, 200);
  const inserts = batches.at(-1).filter(stmt => stmt.sql.startsWith('INSERT INTO sb_items'));
  assert.ok(inserts.length > 1);
  assert.ok(inserts.every(stmt => Buffer.byteLength(stmt.params[1]) <= 512_000));
  const snapshot = await req('list', undefined, 'styleboard');
  assert.deepEqual(snapshot.json.artboard, styleLarge);
  assert.equal(snapshot.json.items.length, items.length);
  assert.equal(snapshot.json.items.filter(t => t.mediaView).length, items.filter(t => t.mediaView).length);
  db.exec("CREATE TRIGGER blocked_fixture_insert BEFORE INSERT ON sb_items WHEN NEW.id = 'x1449' BEGIN SELECT RAISE(ABORT, 'fixture storage failure'); END");
  const failed = await req('save-artboard', saveBody('styleboard', 1, items, { width: 45_000, height: 45_000 }));
  assert.equal(failed.status, 503);
  assert.equal(failed.json.code, 'cloud_unavailable');
  assert.doesNotMatch(failed.json.error, /fixture storage failure/);
  assert.deepEqual(await req('list', undefined, 'styleboard'), snapshot);
});

test('server board cap preserves older oversized snapshots and allows only existing IDs until at most 100', async t => {
  const { req, batches, db } = await sqliteFixture(t);
  const items = Array.from({ length: 104 }, (_, i) => tile('card-' + i, i, 0));
  const fresh = await req('save-artboard', saveBody('styleboard', 0, items, styleLarge));
  assert.equal(fresh.status, 413);
  assert.equal(fresh.json.code, 'board_card_limit');
  assert.equal(batches.length, 0);
  assert.equal((await req('save-artboard', saveBody('styleboard', 0, items.slice(0, 100), styleLarge))).status, 200);
  seedLegacyCards(db, 'styleboard', items.slice(100));
  const board = await req('list', undefined, 'styleboard');
  assert.equal(board.json.items.length, 104);
  const atBatches = batches.length;
  for (const candidate of [[...items, tile('new-105', 150)], [...items.slice(1), tile('different-card', 151)]]) {
    assert.equal((await req('save-artboard', saveBody('styleboard', 1, candidate, styleLarge))).json.code, 'board_card_limit');
  }
  assert.equal((await req('save-artboard', saveBody('styleboard', 0, items, styleLarge))).status, 409);
  assert.equal(batches.length, atBatches);
  assert.deepEqual(await req('list', undefined, 'styleboard'), board);
  const changed = items.slice(0, 101).map((item, index) => ({ ...item, gy: 1, approved: index === 100 }));
  assert.equal((await req('save-artboard', saveBody('styleboard', 1, changed, styleLarge))).status, 200);
  let snapshot = await req('list', undefined, 'styleboard');
  assert.equal(snapshot.json.items.length, 101);
  assert.equal(snapshot.json.items.find(item => item.id === 'card-100').approved, 1);
  assert.equal((await req('save-artboard', saveBody('styleboard', 2, changed.slice(0, 99), styleLarge))).status, 200);
  assert.equal((await req('save-artboard', saveBody('styleboard', 3, [...changed.slice(0, 99), tile('new-card', 200)], styleLarge))).status, 200);
  snapshot = await req('list', undefined, 'styleboard');
  assert.equal(snapshot.json.items.length, 100);
  assert.ok(snapshot.json.items.some(item => item.id === 'new-card'));
});

test('oversized cap authorization never survives a concurrent revision change', async t => {
  const { req, db, interleaveBeforeBatch } = await sqliteFixture(t);
  const items = Array.from({ length: 103 }, (_, i) => tile('concurrent-' + i, i, 0));
  seedLegacyCards(db, 'styleboard', items);
  interleaveBeforeBatch(() => {
    db.prepare("DELETE FROM sb_items WHERE id = 'concurrent-102'").run();
    db.prepare("UPDATE sb_board_revisions SET revision = 1 WHERE board = 'styleboard'").run();
  });
  const result = await req('save-artboard', saveBody('styleboard', 0, items, styleLarge));
  assert.equal(result.status, 409);
  const after = await req('list', undefined, 'styleboard');
  assert.equal(after.json.revision, 1);
  assert.equal(after.json.items.length, 102);
  assert.equal(after.json.items.some(item => item.id === 'concurrent-102'), false);
});

test('cloud client never silently downgrades a large save to legacy and requires saved dimensions confirmation', async t => {
  const { remoteSaveNow } = await import('../src/remote.ts?test=no-downgrade');
  const sent = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return url.endsWith('save-artboard')
      ? Response.json({ error: 'Unknown op' }, { status: 400 })
      : Response.json({ revision: 1 });
  });
  await assert.rejects(remoteSaveNow('moodboard', [], 'mock', 0, [], { artboard: moodLarge }), { code: 'upgrade_required' });
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(remoteSaveNow('moodboard', [], 'mock', 0, [], meta(moodLarge)), { code: 'upgrade_required' });
  assert.deepEqual(sent.map(s => s.url), ['/api?op=save-artboard']);
  await remoteSaveNow('moodboard', [], 'mock', 0, [], { artboard: moodSmall });
  assert.equal(sent.at(-1).url, '/api?op=save');
  assert.equal(sent.at(-1).body.artboard, undefined);
  fetch.mock.mockImplementation(async () => Response.json({ revision: 2, artboardMetadataVersion: 1, artboard: moodSmall }));
  await assert.rejects(remoteSaveNow('moodboard', [], 'mock', 1, [], meta(moodLarge)), /did not confirm/);
});

test('client conflict preserves independent size changes and exact overwrite does not merge', async t => {
  const { remoteSaveNow } = await import('../src/remote.ts?test=artboard-cas');
  const first = { width: 24_000, height: 24_000 };
  const latest = { width: 32_000, height: 32_000 };
  const mine = { width: 40_000, height: 40_000 };
  const saveCalls = [];
  const outsideOldBoundary = tile('y', 1_300);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.includes('?op=list')) return Response.json({ items: [outsideOldBoundary], revision: 2, artboardMetadataVersion: 1, artboard: latest });
    const data = JSON.parse(init.body);
    saveCalls.push(data);
    return data.baseRevision !== 2
      ? Response.json({ error: 'stale', revision: 2 }, { status: 409 })
      : Response.json({ revision: 3, artboardMetadataVersion: 1, artboard: data.artboard });
  });
  await assert.rejects(
    remoteSaveNow('styleboard', [], 'mock', 1, [], meta(mine, first)),
    error => error.status === 409 && error.remoteArtboard.width === latest.width && /artboard size/.test(error.message));
  assert.equal(saveCalls.length, 1);
  await assert.rejects(
    remoteSaveNow('styleboard', [], 'mock', 1, [], meta(first, first, { overwrite: true })),
    { status: 409 });
  assert.equal(saveCalls.length, 2);
  const merged = await remoteSaveNow('styleboard', [], 'mock', 1, [], meta(first, first));
  assert.equal(merged.merged, true);
  assert.deepEqual(merged.artboard, latest);
  assert.deepEqual(merged.items.map(i => i.id), ['y']);
  assert.equal(saveCalls.length, 4);
  const next = await remoteSaveNow('styleboard', [], 'mock', 2, [outsideOldBoundary], meta(mine, latest, { overwrite: true }));
  assert.deepEqual(next.items, []);
  assert.deepEqual(saveCalls.at(-1).items, []);
  assert.equal(saveCalls.at(-1).baseRevision, 2);
});
