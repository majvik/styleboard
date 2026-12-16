import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { handleStyleboardAi } from '../netlify/lib/styleboard-ai.ts';
import { designButtonMode, designAuthDestination, prepareDesignPreviews } from '../src/styleboard-ai.ts';

const origin = 'https://styleboard.example';
const model = 'fixture/model:free', provider = 'fixture-vision';
const key = 'sk-or-v1-fixture-abcdefghijklmnopqrstuvwxyz123';
const env = { STYLEBOARD_AI_PUBLIC_USE_VERIFIED: 'true', STYLEBOARD_AI_ORIGIN: origin,
  STYLEBOARD_AI_SESSION_SECRET: Buffer.alloc(32, 3).toString('base64url'),
  STYLEBOARD_OPENROUTER_MODEL: model, STYLEBOARD_OPENROUTER_PROVIDER: provider };
const preview = { id: 'R001', path: 'media/001-image.jpg', data: 'data:image/jpeg;base64,/9j/AAAA' };
const suggestion = { direction: 'Use a calm editorial hierarchy.', rationale: 'Editorial density wins over decoration in the evidence.',
  colors: 'Use a neutral background and one deliberate accent.', typography: 'Pair a strong display face with quiet body copy.',
  composition: 'Use stable columns with room around focal content.', components: 'Prioritize simple buttons and thin dividers.',
  avoid: 'Avoid competing accent treatments.', references: ['R001'] };

function fixture(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  let now = Date.parse('2030-01-01T23:59:50Z');
  const calls = [], jar = new Map();
  const api = { source: suggestion, count: 0, gate: null, pricing: '0', rate: false, error: false, deliveredCost: 0 };
  const db = async (sql, params = []) => sqlite.prepare(sql).all(...params);
  let challenge;
  const fetch = async (url, options) => {
    calls.push(url);
    if (url.endsWith('auth/keys')) {
      const body = JSON.parse(options.body);
      assert.equal(body.code_challenge_method, 'S256');
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), challenge);
      return Response.json({ key });
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    if (url.endsWith('/endpoints')) return Response.json({ data: { id: model,
      architecture: { input_modalities: ['image', 'text'], output_modalities: ['text'] },
      endpoints: [{ tag: provider, provider_name: provider, pricing: { prompt: '0', image: api.pricing, request: '0', completion: '0' },
        supported_parameters: ['response_format'] }] } });
    assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
    api.count++;
    const request = JSON.parse(options.body);
    assert.equal(request.model, model);
    assert.deepEqual(request.provider, { only: [provider], allow_fallbacks: false, require_parameters: true,
      data_collection: 'deny', zdr: true, max_price: { prompt: 0, completion: 0, image: 0, request: 0 } });
    assert.doesNotMatch(options.body, /media\/|styleboard\.example|unapproved/);
    if (api.gate) await api.gate;
    if (api.rate) return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    if (api.error) return new Response(null, { status: 503 });
    return Response.json({ model, provider, usage: { cost: api.deliveredCost },
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(api.source) } }] });
  };
  const deps = { db, env, fetch, now: () => now };
  const event = (op, body, search = '', changes = {}) => ({
    rawUrl: origin + '/api?op=' + op + search, httpMethod: ['design-callback', 'design-status','design-tags-status'].includes(op) ? 'GET' : 'POST',
    headers: { origin, 'content-type': 'application/json', cookie: [...jar].map(x => x.join('=')).join('; ') },
    body: body && JSON.stringify(body), ...changes,
  });
  async function call(op, body, search, changes) {
    const result = await handleStyleboardAi(op, event(op, body, search, changes), deps);
    for (const directive of result.multiValueHeaders?.['Set-Cookie'] ?? []) {
      assert.match(directive, /Secure; HttpOnly; SameSite=Lax/);
      assert.doesNotMatch(directive, new RegExp(key));
      const [name, value] = directive.split(';')[0].split('=');
      if (value) jar.set(name, value); else jar.delete(name);
    }
    return { result, data: result.body && JSON.parse(result.body) };
  }
  async function start() {
    const { data } = await call('design-start');
    const auth = new URL(data.authorizing);
    assert.equal(auth.origin, 'https://openrouter.ai');
    assert.equal(auth.searchParams.get('callback_url'), origin + '/api?op=design-callback');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(auth.searchParams.get('expiration'), '1-day');
    assert.equal(auth.searchParams.get('limit'), null);
    challenge = auth.searchParams.get('code_challenge');
    return auth.searchParams.get('state');
  }
  async function connect() {
    const state = await start();
    const { result } = await call('design-callback', null, '&code=mock-code-123&state=' + state);
    assert.equal(result.headers.Location, '/?styleboardAi=connected');
    assert.equal(result.body, '');
  }
  const generate = (previews = [preview]) => call('design-generate', { consent: true, previews });
  return { calls, api, call, start, connect, generate, deps, event, advance(ms) { now += ms; } };
}

test('disabled by default; official OAuth PKCE is bound to the visitor, state, origin and encrypted session', async t => {
  const x = fixture(t);
  const turnedOff = await handleStyleboardAi('design-status', x.event('design-status'), { ...x.deps, env: {} });
  assert.equal(JSON.parse(turnedOff.body).state, 'disabled');
  const denied = await x.call('design-start', {}, '', { headers: { origin: 'https://other.example' } });
  assert.equal(denied.result.statusCode, 403);
  const state = await x.start();
  const invalid = await x.call('design-callback', null, '&code=mock-code-123&state=' + state + 'x');
  assert.equal(invalid.result.headers.Location, '/?styleboardAi=not-connected');
  assert.equal(x.calls.length, 0);
  await x.connect();
  assert.equal((await x.call('design-status')).data.state, 'ready');
  assert.equal(x.calls.length, 1, 'status does not call OpenRouter');
  assert.equal(designAuthDestination('https://openrouter.ai.evil.test/auth'), undefined);
  const noConsent = await x.call('design-generate', { previews: [preview] });
  assert.equal(noConsent.result.statusCode, 400);
  assert.equal(x.calls.length, 1);
});

test('one valid generation across concurrent same-visitor requests, then UTC daily ZIP only', async t => {
  const x = fixture(t);
  await x.connect();
  let resolve;
  x.api.gate = new Promise(done => { resolve = done; });
  const first = x.generate();
  for (let i = 0; i < 50 && !x.api.count; i++) await new Promise(done => setImmediate(done));
  assert.equal(x.api.count, 1);
  assert.equal((await x.generate()).data.state, 'busy');
  resolve();
  const generated = (await first).data;
  assert.equal(generated.state, 'generated');
  assert.match(generated.markdown, /editorial hierarchy[\s\S]*\[R001\]\(media\/001-image\.jpg\)/);
  assert.doesNotMatch(generated.markdown, /fixture|artboard|styleboard|https:/i);
  assert.equal(x.api.count, 1);
  const requests = x.calls.length;
  assert.equal((await x.generate()).data.state, 'daily');
  assert.equal(designButtonMode((await x.call('design-status')).data), 'archive');
  assert.equal(x.calls.length, requests);
  await x.connect();
  assert.equal((await x.call('design-status')).data.state, 'daily', 'reconnect does not reset daily visitor quota');
  x.advance(20_000);
  assert.equal((await x.call('design-status')).data.state, 'ready');
});

test('paid metadata blocks inference; outages release the claim; rate cooldown is distinct', async t => {
  const x = fixture(t);
  await x.connect();
  x.advance(3600_000);
  x.api.pricing = '0.00001';
  assert.equal((await x.generate()).data.state, 'unavailable');
  assert.equal(x.api.count, 0);
  x.api.pricing = '0';
  x.api.error = true;
  assert.equal((await x.generate()).data.state, 'unavailable');
  assert.equal((await x.call('design-status')).data.state, 'ready');
  x.api.error = false;
  x.api.rate = true;
  assert.equal((await x.generate()).data.state, 'rate');
  const previous = x.api.count;
  assert.equal((await x.generate()).data.state, 'rate');
  assert.equal(x.api.count, previous);
  x.advance(61_000);
  x.api.rate = false;
  x.api.source = { ...suggestion, references: ['R404'] };
  assert.equal((await x.generate()).data.state, 'unavailable');
  x.api.source = suggestion;
  x.api.deliveredCost = 1;
  assert.equal((await x.generate()).data.state, 'unavailable');
  x.api.deliveredCost = 0;
  assert.equal((await x.generate()).data.state, 'generated');
});

test('preview selection is bounded across the entire ordered approved archive, never links', async () => {
  const entries = Array.from({ length: 60 }, (_, i) =>
    ({ path: 'media/' + String(i + 1).padStart(3, '0') + '-image.jpg', data: new Blob() }));
  let count = 0;
  const result = await prepareDesignPreviews([...entries, { path: 'links.md', data: new Blob() }], async entry => {
    count++;
    assert.match(entry.path, /^media\//);
    return preview.data;
  });
  assert.equal(count, 24);
  assert.equal(result.available, 60);
  assert.equal(result.previews[0].id, 'R001');
  assert.equal(result.previews.at(-1).id, 'R060');
});

test('OpenRouter tags: explicit consent, sealed PKCE visitor, independent lease/limits, strict known image IDs', async t => {
  const x = fixture(t);
  const generate = previews => x.call('design-tags',{consent:true,previews:previews??[preview]});
  assert.equal((await generate()).data.state,'connect');
  assert.equal(x.calls.length,0);
  await x.connect();
  assert.equal((await x.call('design-tags-status')).data.state,'ready');
  assert.equal((await x.call('design-tags',{previews:[preview]})).result.statusCode,400);
  assert.equal((await generate([{...preview,path:'media/001-video.mp4'}])).result.statusCode,400);
  assert.equal((await generate(Array.from({length:25},()=>preview))).result.statusCode,400);
  assert.equal((await generate([{...preview,data:'https://example.test/secret.jpg'}])).result.statusCode,400);
  assert.equal((await generate([preview,preview])).result.statusCode,400);
  assert.equal(x.api.count,0);
  x.api.source={R001:['Nature','Cool']};
  let unlock;
  x.api.gate = new Promise(done=>{unlock=done;});
  const first=generate();
  for(let i=0;i<50&&!x.api.count;i++)await new Promise(done=>setImmediate(done));
  assert.equal((await generate()).data.state,'busy');
  assert.equal((await x.call('design-status')).data.state,'ready');
  unlock();
  assert.deepEqual((await first).data,{state:'generated',tags:x.api.source});
  x.api.source=suggestion;
  assert.equal((await x.generate()).data.state,'generated');
  assert.equal((await x.call('design-status')).data.state,'daily');
  x.api.source={R001:['Minimal']};
  assert.equal((await generate()).data.state,'generated');
  assert.equal((await x.call('design-status')).data.state,'daily');
  assert.equal((await x.call('design-tags-status')).data.state,'ready');
});

test('OpenRouter tags: paid metadata/cost, malformed output, extra IDs, provider rate cooldown fail closed', async t => {
  const x=fixture(t);
  await x.connect();
  x.advance(86400);
  const generate=async()=> (await x.call('design-tags',{consent:true,previews:[preview]})).data;
  x.api.pricing='0.1';
  x.api.source={R001:['Architecture']};
  assert.equal((await generate()).state,'unavailable');
  assert.equal(x.api.count,0);
  x.api.pricing='0';
  x.api.deliveredCost=0.25;
  assert.equal((await generate()).state,'unavailable');
  x.api.deliveredCost=0;
  for (const bad of [null, {R001:'ABC'}, {R001:['<b>']},{R001:['Unknown']},{R002:['Minimal']},
    {R001:[],R002:['Editorial']},{R001:['Cool'],R002:['Warm']},{R001:['Dark','Warm','Playful','Cool','Textured']}]) {
    x.api.source=bad;
    assert.equal((await generate()).state,'unavailable');
  }
  x.api.rate=true;
  assert.equal((await generate()).state,'rate');
  const before=x.api.count;
  assert.equal((await generate()).state,'rate');
  assert.equal(x.api.count,before);
  assert.equal((await x.call('design-status')).data.state,'ready');
  x.advance(61_000);
  x.api.rate=false;
  x.api.source={R001:['Cool']};
  assert.deepEqual((await generate()).tags,x.api.source);
});
