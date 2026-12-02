import test from 'node:test';
import assert from 'node:assert/strict';

process.env.WRITE_PASSWORD = '';
process.env.CLOUDFLARE_ACCOUNT_ID = 'fixture-account';
process.env.CLOUDFLARE_API_TOKEN = 'fixture-token';
process.env.D1_DATABASE_ID = 'fixture-database';
process.env.R2_ENDPOINT = '';
process.env.R2_ACCESS_KEY_ID = '';
process.env.R2_SECRET_ACCESS_KEY = '';
process.env.R2_BUCKET = '';
process.env.R2_PUBLIC_URL = '';

const { handler } = await import('../netlify/functions/api.ts');
let fetchCalls = [];
let revisionChanges = 1;
globalThis.fetch = async (_url, init = {}) => {
  fetchCalls.push(JSON.parse(init.body || '{}'));
  const payload = fetchCalls.at(-1);
  const results = payload.batch
    ? payload.batch.map((_, index) => ({ success: true, results: [], meta: { changes: index === payload.batch.length - 1 ? revisionChanges : 1 } }))
    : [{ success: true, results: [] }];
  return { ok: true, status: 200, json: async () => ({ success: true, result: results }) };
};

function request(op, method, body, headers = {}) {
  return handler({
    rawUrl: `http://local/.netlify/functions/api?op=${op}`,
    httpMethod: method,
    headers,
    body,
  });
}

test('mutations require POST and malformed JSON fails before upstream calls', async () => {
  fetchCalls = [];
  assert.equal((await request('save', 'GET', '{}')).statusCode, 405);
  assert.equal((await request('clear', 'POST', '{')).statusCode, 400);
  assert.equal((await request('sign-upload', 'POST', '[')).statusCode, 400);
  assert.equal(fetchCalls.length, 0);
});

test('missing password configuration denies mutation without comparing undefined values', async () => {
  fetchCalls = [];
  assert.equal((await request('clear', 'POST', undefined)).statusCode, 401);
  assert.equal((await request('save', 'POST', '{}')).statusCode, 401);
  assert.equal(fetchCalls.length, 0);
});

test('setup status exposes configuration flags only and a stale revision returns 409', async () => {
  const status = await request('setup-status', 'GET');
  const statusBody = JSON.parse(status.body);
  assert.equal(status.statusCode, 200);
  assert.equal(statusBody.d1Configured, true);
  assert.equal(statusBody.r2Configured, false);
  assert.equal(JSON.stringify(statusBody).includes('fixture-token'), false);

  process.env.WRITE_PASSWORD = 'fixture-password';
  revisionChanges = 0;
  const stale = await request('save', 'POST', JSON.stringify({ pass: 'fixture-password', board: 'moodboard', baseRevision: 0, items: [] }));
  assert.equal(stale.statusCode, 409);
  assert.match(fetchCalls.findLast(payload => payload.batch)?.batch[0].sql, /EXISTS.*sb_board_revisions/s);
  revisionChanges = 1;
});

test('legacy body pass remains accepted and invalid media refs cannot reach D1 replacement batch', async () => {
  process.env.WRITE_PASSWORD = 'fixture-password';
  fetchCalls = [];
  const valid = await request('save', 'POST', JSON.stringify({ pass: 'fixture-password', board: 'moodboard', baseRevision: 0, items: [] }));
  assert.equal(valid.statusCode, 200);
  assert.deepEqual(fetchCalls.at(-1).batch.map(statement => statement.sql.split(' ')[0]), ['DELETE', 'UPDATE']);

  const invalid = await request('save', 'POST', JSON.stringify({
    pass: 'fixture-password', board: 'styleboard', baseRevision: 0,
    items: [{ id: 'legacy-local-ref', url: 'idb://fixture', kind: 'image', gx: 0, gy: 0, gw: 4, gh: 4 }],
  }));
  assert.equal(invalid.statusCode, 400);
  assert.equal(fetchCalls.length, 2); // schema + valid save only; invalid payload issues no replacement request
});
