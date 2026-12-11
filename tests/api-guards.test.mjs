import test from 'node:test';
import assert from 'node:assert/strict';

const origin = 'https://beta.example.test';
const secret = 'fixture-password-only';
Object.assign(process.env, {
  STYLEBOARD_LEGACY_CLOUD_ENABLED: 'true', STYLEBOARD_LEGACY_CLOUD_ORIGIN: origin,
  WRITE_PASSWORD: secret, CLOUDFLARE_ACCOUNT_ID: 'fixture-account',
  CLOUDFLARE_API_TOKEN: 'fixture-token', D1_DATABASE_ID: 'fixture-database',
});
const { handler } = await import('../netlify/functions/api.ts');
let fetchCalls = [];
let revisionChanges = 1;
let providerFault = false;
globalThis.fetch = async (_url, init = {}) => {
  fetchCalls.push(JSON.parse(init.body || '{}'));
  if (providerFault) return Response.json({ success: false, errors: [{ message: 'provider private diagnostic' }] }, { status: 500 });
  const payload = fetchCalls.at(-1);
  const results = payload.batch
    ? payload.batch.map((_, index) => ({ success: true, results: [], meta: { changes: index === payload.batch.length - 1 ? revisionChanges : 1 } }))
    : [{ success: true, results: [] }];
  return Response.json({ success: true, result: results });
};

function request(op, method, body, headers = {}, query = '') {
  return handler({
    rawUrl: origin + '/.netlify/functions/api?op=' + op + query, httpMethod: method,
    headers: { origin, 'content-type': 'application/json', 'x-pass': secret, ...headers }, body,
  });
}
const save = (extra = {}) => JSON.stringify({ board: 'moodboard', baseRevision: 0, items: [], ...extra });

test('public deployment without legacy opt-in never calls D1 even if configured for other features', async () => {
  delete process.env.STYLEBOARD_LEGACY_CLOUD_ENABLED;
  fetchCalls = [];
  try {
    for (const [op, method] of [['list', 'GET'], ['setup-status', 'GET'], ['verify-setup', 'GET'], ['save', 'POST'], ['sign-upload', 'POST']]) {
      const result = await request(op, method);
      assert.equal(result.statusCode, 503);
      assert.equal(JSON.parse(result.body).code, 'legacy_cloud_disabled');
    }
    const ai = await request('design-status', 'GET');
    assert.equal(ai.statusCode, 200);
    assert.equal(JSON.parse(ai.body).state, 'disabled');
    assert.equal(fetchCalls.length, 0);
  } finally { process.env.STYLEBOARD_LEGACY_CLOUD_ENABLED = 'true'; }
});

test('direct board, setup, clear, save and sign require the same authenticated header, without wildcard CORS', async () => {
  fetchCalls = [];
  for (const [op, method] of [['list', 'GET'], ['setup-status', 'GET'], ['verify-setup', 'GET'], ['clear', 'POST'], ['save', 'POST'], ['sign-upload', 'POST']]) {
    const result = await request(op, method, method === 'POST' ? save({ pass: secret }) : undefined, { 'x-pass': undefined });
    assert.equal(result.statusCode, 401);
    assert.equal(result.headers['Access-Control-Allow-Origin'], undefined);
    assert.match(result.headers['Cache-Control'], /no-store/);
  }
  assert.equal((await request('list', 'GET', undefined, {}, '&pass=not-a-credential')).statusCode, 400);
  assert.equal((await request('save', 'POST', save({ pass: secret }))).statusCode, 400);
  assert.equal((await request('save', 'POST', save(), { origin: 'https://other.example.test' })).statusCode, 403);
  assert.equal((await request('save', 'POST', save(), { origin: undefined })).statusCode, 403);
  assert.equal((await request('list', 'GET', undefined, { 'sec-fetch-site': 'cross-site' })).statusCode, 403);
  assert.equal(fetchCalls.length, 0);
});

test('write methods and bodies are bounded; R2 signing always fails closed', async () => {
  fetchCalls = [];
  assert.equal((await request('save', 'GET', save())).statusCode, 405);
  assert.equal((await request('save', 'POST', '[')).statusCode, 400);
  assert.equal((await request('save', 'POST', save(), { 'content-type': 'text/plain' })).statusCode, 415);
  assert.equal((await request('save-artboard', 'POST', ' '.repeat(1_000_001))).statusCode, 413);
  const sign = await request('sign-upload', 'POST', JSON.stringify({ board: 'moodboard', id: 'template', mime: 'image/png' }));
  assert.equal(sign.statusCode, 503);
  assert.equal(JSON.parse(sign.body).code, 'legacy_upload_disabled');
  assert.equal(fetchCalls.length, 0);
});

test('authorized setup hides credentials, errors are generic, writes still require current revision', async () => {
  const status = await request('setup-status', 'GET');
  assert.equal(status.statusCode, 200);
  assert.deepEqual(JSON.parse(status.body), {
    d1Configured: true, r2Configured: false, writePasswordConfigured: true, ready: true,
    mediaUploadsEnabled: false, artboardMetadataVersion: 1,
  });
  const verify = await request('verify-setup', 'GET');
  assert.deepEqual(JSON.parse(verify.body), { d1Reachable: true, r2Reachable: false, writePasswordConfigured: true, mediaUploadsEnabled: false });
  providerFault = true;
  try {
    const failed = await request('list', 'GET', undefined, {}, '&board=moodboard');
    assert.equal(failed.statusCode, 503);
    assert.equal(JSON.parse(failed.body).code, 'cloud_unavailable');
    assert.doesNotMatch(failed.body, /private diagnostic/);
  } finally { providerFault = false; }
  revisionChanges = 0;
  try {
    const stale = await request('save', 'POST', save());
    assert.equal(stale.statusCode, 409);
    assert.match(fetchCalls.findLast(payload => payload.batch)?.batch[0].sql, /EXISTS.*sb_board_revisions/s);
  } finally { revisionChanges = 1; }
});

test('header-authenticated valid saves still work; invalid or duplicate IDs never reach D1 replacement', async () => {
  fetchCalls = [];
  assert.equal((await request('save', 'POST', save())).statusCode, 200);
  assert.deepEqual(fetchCalls.at(-1).batch.map(statement => statement.sql.split(' ')[0]), ['DELETE', 'UPDATE']);
  const item = { id: 'fixture-card', url: 'https://example.test/a', kind: 'image', gx: 0, gy: 0, gw: 4, gh: 4 };
  assert.equal((await request('save', 'POST', save({ items: [{ ...item, url: 'idb://fixture' }] }))).statusCode, 400);
  assert.equal((await request('save', 'POST', save({ items: [item, item] }))).statusCode, 400);
  assert.equal(fetchCalls.length, 2);
});
