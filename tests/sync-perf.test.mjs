import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { boardItemGap, mergeBoardItems } from '../src/collaboration.ts';

// Vite resolves extensionless TS imports; this suite runs directly on Node.
const loader = [
  'export function resolve(value, context, next) {',
  '  if (value === "./collaboration" && context.parentURL?.includes("/src/remote.ts")) {',
  '    return next("./collaboration.ts", context);',
  '  }',
  '  return next(value, context);',
  '}',
].join('\n');
register('data:text/javascript,' + encodeURIComponent(loader));

const item = (id, gx, gy = 0, gw = 10, gh = 10) => ({ id, gx, gy, gw, gh, url: 'https://example.test/' + id, kind: 'image' });
const json = (body, status = 200) => Response.json(body, { status });
const ids = items => items.map(it => it.id).sort();

function fakeWindow(t) {
  const priorWindow = globalThis.window;
  const timers = new Map();
  let nextId = 0;
  globalThis.window = {
    setTimeout(cb) { const id = ++nextId; timers.set(id, cb); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  t.after(() => {
    if (priorWindow === undefined) delete globalThis.window;
    else globalThis.window = priorWindow;
  });
  return {
    count: () => timers.size,
    flush() {
      const queued = [...timers.values()];
      timers.clear();
      queued.forEach(fn => fn());
    },
  };
}

test('two quick edits supersede the first save without publishing a fake snapshot', async t => {
  const { remoteSave } = await import('../src/remote.ts?test=rapid');
  const clock = fakeWindow(t);
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return json({ revision: 1 });
  });
  const a = item('a', 0), b = item('b', 10);
  const first = remoteSave('moodboard', [a], 'mock', 0, []);
  const second = remoteSave('moodboard', [a, b], 'mock', 0, []);
  assert.deepEqual(await first, { status: 'superseded' });
  assert.equal(clock.count(), 1);
  assert.equal(sent.length, 0);
  clock.flush();
  assert.equal((await second).status, 'saved');
  assert.equal(sent.length, 1);
  assert.deepEqual(ids(sent[0].items), ['a', 'b']);
});

test('manual save supersedes a pending automatic save, without a second request', async t => {
  const { remoteSave, remoteSaveNow } = await import('../src/remote.ts?test=manual');
  const clock = fakeWindow(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => json({ revision: 1 }));
  const a = item('a', 0);
  const first = remoteSave('styleboard', [a], 'mock', 0, []);
  const manual = remoteSaveNow('styleboard', [a], 'mock', 0, []);
  assert.deepEqual(await first, { status: 'superseded' });
  assert.equal((await manual).status, 'saved');
  assert.equal(clock.count(), 0);
  assert.equal(fetch.mock.callCount(), 1);
});

test('queued stale snapshots do not remove a collaborator tile carried forward by rebasing', async t => {
  const { remoteSaveNow } = await import('../src/remote.ts?test=queue');
  const a = item('a', 0), b = item('b', 10), c = item('c', 20), remote = item('remote', 30);
  const saves = [];
  let revision = 1;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const params = new URL(url, 'https://example.test/').searchParams;
    if (params.get('op') === 'list') return json({ items: [remote], revision });
    const data = JSON.parse(init.body);
    saves.push(data);
    if (data.baseRevision !== revision) return json({ error: 'conflict', revision }, 409);
    return json({ revision: ++revision });
  });
  const first = remoteSaveNow('moodboard', [a], 'mock', 0, []);
  const second = remoteSaveNow('moodboard', [a, b], 'mock', 0, []);
  const third = remoteSaveNow('moodboard', [a, b, c], 'mock', 0, []);
  const [, two, three] = await Promise.all([first, second, third]);
  assert.deepEqual(ids(two.submittedItems), ['a', 'b']);
  assert.deepEqual(ids(three.items), ['a', 'b', 'c', 'remote']);
  assert.deepEqual(saves.map(s => s.baseRevision), [0, 1, 2, 3]);
  assert.deepEqual(ids(saves.at(-1).items), ['a', 'b', 'c', 'remote']);
});

test('poll sends known revision and accepts unchanged or legacy full-board responses', async t => {
  const { remoteLoad, remotePoll } = await import('../src/remote.ts?test=poll');
  const calls = [];
  const replies = [
    { unchanged: true, revision: 4 },
    { items: [], revision: 5 },
    { items: [], revision: 5 },
    { unchanged: true, revision: 99 },
  ];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ params: new URL(url, 'https://example.test/').searchParams, cache: init.cache });
    return json(replies.shift());
  });
  assert.deepEqual(await remotePoll('moodboard', 4, 'fixture-password'), { unchanged: true, revision: 4 });
  assert.deepEqual(await remotePoll('moodboard', 4, 'fixture-password'), { items: [], revision: 5 });
  assert.deepEqual(await remoteLoad('moodboard', 'fixture-password'), { items: [], revision: 5 });
  assert.equal(await remotePoll('moodboard', 5, 'fixture-password'), null);
  assert.deepEqual(calls.map(c => c.params.get('knownRevision')), ['4', '4', null, '5']);
  assert.ok(calls.every(c => c.cache === 'no-store'));
});

test('touching mood tiles are legal; styleboard gaps and real overlaps remain conflicts', () => {
  const a = item('a', 0), flush = item('b', 10), intersects = item('c', 9), spaced = item('d', 11);
  assert.deepEqual(mergeBoardItems([], [a], [flush], boardItemGap('moodboard')).conflicts, []);
  assert.deepEqual(mergeBoardItems([], [a], [flush], boardItemGap('styleboard')).conflicts, ['a,b']);
  assert.deepEqual(mergeBoardItems([], [a], [intersects], boardItemGap('moodboard')).conflicts, ['a,c']);
  assert.deepEqual(mergeBoardItems([], [a], [spaced], boardItemGap('styleboard')).conflicts, []);
});

test('spatial merge matches strict pairwise detection on an irregular seeded board', () => {
  let seed = 99;
  const n = limit => {
    seed = (1664525 * seed + 1013904223) >>> 0;
    return seed % limit;
  };
  const tiles = Array.from({ length: 250 }, (_, i) => item(String(i), n(900), n(600), n(27) + 1, n(37) + 1));
  for (const gap of [0, 1]) {
    const expected = [];
    for (let i = 0; i < tiles.length; i++) {
      const a = tiles[i];
      for (let j = i + 1; j < tiles.length; j++) {
        const b = tiles[j];
        if (a.gx < b.gx + b.gw + gap && b.gx < a.gx + a.gw + gap &&
            a.gy < b.gy + b.gh + gap && b.gy < a.gy + a.gh + gap) {
          expected.push([a.id, b.id].sort().join(','));
        }
      }
    }
    assert.deepEqual(mergeBoardItems(tiles, tiles, tiles, gap).conflicts, expected.sort());
  }
});

test('D1 poll snapshots return only the matching revision or the complete changed board', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const env = {
    CLOUDFLARE_ACCOUNT_ID: 'fixture-account',
    CLOUDFLARE_API_TOKEN: 'fixture-token',
    D1_DATABASE_ID: 'fixture-database', WRITE_PASSWORD: 'fixture-password',
    STYLEBOARD_LEGACY_CLOUD_ENABLED: 'true', STYLEBOARD_LEGACY_CLOUD_ORIGIN: 'https://fixture-board.example.test',
  };
  const oldEnv = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, v] of Object.entries(oldEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const { handler } = await import('../netlify/functions/api.ts?test=poll-snapshot');
  const fetch = t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { sql, params } = JSON.parse(init.body);
    let results = [];
    if (sql.trimStart().startsWith('CREATE TABLE')) db.exec(sql);
    else results = db.prepare(sql).all(...params);
    return json({ success: true, result: [{ results }] });
  });
  const request = async token => {
    const query = new URLSearchParams({ op: 'list', board: 'moodboard' });
    if (token !== undefined) query.set('knownRevision', token);
    return await handler({ rawUrl: 'https://fixture-board.example.test/api?' + query, httpMethod: 'GET', headers: { 'x-pass': 'fixture-password' } });
  };
  assert.deepEqual(JSON.parse((await request()).body), { items: [], revision: 0, artboardMetadataVersion: 1 });
  db.prepare("INSERT INTO sb_items (id,board,url,kind,gx,gy,gw,gh) VALUES ('a','moodboard','https://example.test/a','image',0,0,10,10)").run();
  db.prepare("INSERT INTO sb_item_media_views (item_id,zoom,x,y) VALUES ('a',120,2,3)").run();
  db.prepare("UPDATE sb_board_revisions SET revision=1 WHERE board='moodboard'").run();
  const unchanged = await request('1');
  assert.equal(unchanged.statusCode, 200);
  assert.match(unchanged.headers['Cache-Control'], /no-store/);
  assert.deepEqual(JSON.parse(unchanged.body), { unchanged: true, revision: 1, artboardMetadataVersion: 1 });
  const changed = JSON.parse((await request('0')).body);
  assert.equal(changed.revision, 1);
  assert.deepEqual(ids(changed.items), ['a']);
  assert.deepEqual(changed.items[0].mediaView, { zoom: 120, x: 2, y: 3 });
  assert.deepEqual(JSON.parse((await request()).body), changed);
  assert.deepEqual(JSON.parse((await request('8')).body), changed);
  const calls = fetch.mock.callCount();
  assert.equal((await request('-1')).statusCode, 400);
  assert.equal((await request('9007199254740992')).statusCode, 400);
  assert.equal(fetch.mock.callCount(), calls);
});
