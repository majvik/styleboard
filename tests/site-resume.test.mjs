import test from 'node:test';
import assert from 'node:assert/strict';
import { attachSiteScroll, canCaptureSite, siteFrameUrl, startSiteCapture } from '../src/site-resume.ts';

test('autoplay is per site; provider options stay out of arbitrary URLs', () => {
  for (const link of ['https://site.test/a?token=private#foo', 'https://youtu.be.example/x23456789AB',
    'https://vimeo.com/1234/secret', 'https://vimeo.com/1234?private=yes', 'not a URL']) {
    assert.equal(siteFrameUrl(link, true), link);
  }
  const input = 'https://youtu.be/x23456789AB';
  const video = new URL(siteFrameUrl(input, true));
  assert.equal(video.host, 'www.youtube-nocookie.com');
  assert.equal(video.searchParams.get('playlist'), 'x23456789AB');
  for (const key of ['autoplay', 'mute', 'loop', 'playsinline']) assert.equal(video.searchParams.get(key), '1');
  assert.equal(new URL(siteFrameUrl(input)).searchParams.get('autoplay'), '0');
  const embed = new URL(siteFrameUrl('https://player.vimeo.com/video/377?h=xyz', true));
  assert.equal(embed.searchParams.get('h'), 'xyz');
  for (const key of ['autoplay', 'muted', 'loop']) assert.equal(embed.searchParams.get(key), '1');
  assert.equal(siteFrameUrl('https://vimeo.com/377'), 'https://player.vimeo.com/video/377?autoplay=0');
});

function globalFixture(t, globals) {
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
}

test('no attempt to read an opaque sandbox, even if configured URL looks same-origin', () => {
  const opaque = { contentDocument: null, get contentWindow() { assert.fail('must not inspect frame window'); } };
  attachSiteScroll(opaque, { y: 3 }, assert.fail)();
  attachSiteScroll({ get contentDocument() { throw new Error('inaccessible'); } }, undefined, assert.fail)();
});

test('readable documents restore each card separately, deduplicate scroll and cancel on detach', t => {
  let callback;
  globalFixture(t, { window: {
    requestAnimationFrame(fn) { callback = fn; return 34; },
    cancelAnimationFrame(id) { assert.equal(id, 34); callback = undefined; },
  } });
  const doc = Object.assign(new EventTarget(), {
    scrollTo({ left, top }) { this.scrollX = left; this.scrollY = top; },
  });
  const frame = { contentDocument: { defaultView: doc } };
  const received = [];
  const detach = attachSiteScroll(frame, { x: 2, y: 121.4 }, p => received.push(p));
  assert.equal(doc.scrollY, 121);
  doc.dispatchEvent(new Event('scroll'));
  callback();
  assert.equal(received.length, 0);
  doc.scrollY = 250;
  doc.dispatchEvent(new Event('scroll'));
  callback();
  assert.deepEqual(received, [{ x: 2, y: 250 }]);
  doc.dispatchEvent(new Event('scroll'));
  detach();
  assert.equal(callback, undefined);
  const detachOther = attachSiteScroll(frame, { x: NaN, y: 55 }, assert.fail);
  assert.equal(doc.scrollX, 0);
  assert.equal(doc.scrollY, 55);
  detachOther();
});

const turn = () => new Promise(resolve => setImmediate(resolve));
function captureFixture(t, options = {}) {
  const trace = [], frames = [], reasons = [];
  const parent = new EventTarget();
  parent.top = parent;
  parent.innerWidth = 1024;
  parent.innerHeight = 768;
  const frame = Object.assign(new EventTarget(), { tagName: 'IFRAME', isConnected: true, src: 'https://site.test' });
  frame.getBoundingClientRect = () => ({ left: options.cropped ? -38 : 10, top: 10, right: 970, bottom: 730, width: 960, height: 720 });
  let handle, source, tick, rearmed;
  const marker = {};
  const track = Object.assign(new EventTarget(), {
    kind: 'video', readyState: 'live',
    stop() { trace.push('end'); this.readyState = 'ended'; },
    getSettings: () => ({ displaySurface: options.surface || 'browser' }),
    getCaptureHandle: () => ({ handle: options.wrongTab ? 'unknown' : handle }),
    async restrictTo(target) {
      assert.equal(target, marker);
      trace.push('restrict');
      if (options.reject) throw new Error('ineligible');
      await options.restriction;
      trace.push('isolated');
    },
  });
  const stream = { getTracks: () => [track] };
  const devices = {
    setCaptureHandleConfig(config) {
      handle = config.handle;
      if (handle) assert.deepEqual(config.permittedOrigins, ['https://board.test']);
    },
    async getDisplayMedia(config) {
      assert.equal(config.audio, false);
      assert.equal(config.surfaceSwitching, 'exclude');
      trace.push('consent');
      if (options.deny) throw new DOMException('Denied', 'NotAllowedError');
      await options.consent;
      return stream;
    },
  };
  class Video {
    videoWidth = 2400; videoHeight = 1800;
    set srcObject(next) { source = next; if (next) trace.push('attach'); }
    requestVideoFrameCallback(cb) { tick = cb; rearmed?.(); return 2; }
    cancelVideoFrameCallback() { tick = null; }
    async play() { trace.push('play'); }
    pause() {}
  }
  const canvas = {
    getContext: () => ({ drawImage() { trace.push('draw'); } }),
    toBlob(resolve, mime) {
      assert.equal(mime, 'image/jpeg');
      const blob = new Blob([options.pixels || 'first'], { type: mime });
      if (options.deferBlob) { options.deferBlob = () => resolve(blob); return; }
      resolve(blob);
    },
  };
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    createElement: tag => tag === 'video' ? new Video() : canvas,
  });
  globalFixture(t, {
    isSecureContext: true, location: { origin: 'https://board.test' },
    document: doc, window: parent, navigator: { mediaDevices: devices }, HTMLVideoElement: Video,
    RestrictionTarget: { async fromElement(target) { assert.equal(target, frame); return marker; } },
  });
  const cancel = startSiteCapture(frame, blob => frames.push(blob), reason => { reasons.push(reason); rearmed?.(); }, () => trace.push('active'));
  t.after(cancel);
  async function sample() {
    const cb = tick;
    tick = undefined;
    // Resolve when the async JPEG digest actually completes, not after a
    // fixed count of event-loop turns (parallel test runs can delay crypto).
    const { promise, resolve } = Promise.withResolvers();
    rearmed = resolve;
    const timeout = setTimeout(resolve, 3000);
    try {
      cb();
      await promise;
      assert.ok(tick || reasons.length);
    } finally { clearTimeout(timeout); rearmed = undefined; }
  }
  return { trace, reasons, frames, doc, frame, track, canvas, sample, cancel, next: () => tick(), source: () => source };
}

test('unsupported platforms return an explicit fallback without prompting for screen access', async () => {
  assert.equal(canCaptureSite(), false);
  let stop;
  startSiteCapture({}, assert.fail, reason => { stop = reason; });
  await turn();
  assert.equal(stop, 'unsupported');
});

for (const [label, opts, expected] of [
  ['foreign window', { surface: 'window' }, 'wrong-tab'],
  ['different tab', { wrongTab: true }, 'wrong-tab'],
  ['permission declined', { deny: true }, 'denied'],
  ['restriction unavailable', { reject: true }, 'failed'],
]) test(label + ': never attach or encode an unrestricted track', async t => {
  const f = captureFixture(t, opts);
  await turn();
  assert.deepEqual(f.reasons, [expected]);
  assert.ok(!f.trace.includes('attach') && !f.trace.includes('draw'));
  if (!opts.deny) assert.equal(f.track.readyState, 'ended');
  assert.deepEqual(f.frames, []);
});

test('explicit tab consent + exact iframe restriction precede decoding; only changed bounded JPEGs emit', async t => {
  const opts = {};
  const f = captureFixture(t, opts);
  assert.deepEqual(f.trace, ['consent']);
  await turn();
  assert.deepEqual(f.trace, ['consent', 'restrict', 'isolated', 'attach', 'play']);
  await f.sample();
  await f.sample();
  opts.pixels = 'scrolled';
  const flush = f.cancel.flush();
  await f.sample();
  await flush;
  assert.deepEqual(await Promise.all(f.frames.map(blob => blob.text())), ['first', 'scrolled']);
  assert.deepEqual([f.canvas.width, f.canvas.height], [1280, 960]);
  assert.equal(f.trace.filter(event => event === 'active').length, 1);
  f.doc.hidden = true;
  f.doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(f.source(), null);
  assert.equal(f.track.readyState, 'ended');
  assert.deepEqual(f.reasons, ['stopped']);
});

test('late permission after cleanup is discarded with no decoding', async t => {
  const permission = Promise.withResolvers();
  const f = captureFixture(t, { consent: permission.promise });
  f.cancel();
  permission.resolve();
  await turn();
  assert.deepEqual(f.trace, ['consent', 'end']);
  assert.deepEqual(f.reasons, []);
});

test('navigation while restricting never attaches the source', async t => {
  const ready = Promise.withResolvers();
  const f = captureFixture(t, { restriction: ready.promise });
  await turn();
  f.frame.dispatchEvent(new Event('load'));
  ready.resolve();
  await turn();
  assert.equal(f.source(), undefined);
  assert.deepEqual(f.reasons, ['stopped']);
});

test('switching tab or revoking while encoding discards the in-flight JPEG', async t => {
  const opts = { deferBlob: true };
  const f = captureFixture(t, opts);
  await turn();
  f.next();
  opts.wrongTab = true;
  f.track.dispatchEvent(new Event('capturehandlechange'));
  opts.deferBlob();
  await turn();
  assert.deepEqual(f.reasons, ['wrong-tab']);
  assert.equal(f.source(), null);
  assert.deepEqual(f.frames, []);
});

test('Save flushes the latest granted frame, stopped sessions never capture again', async t => {
  const options = {};
  const f = captureFixture(t, options);
  await turn();
  await f.sample();
  options.pixels = 'video-in-site';
  await f.sample();
  assert.equal(f.frames.length, 1, 'coalesce fast screen changes');
  const flush = f.cancel.flush();
  options.pixels = 'at-save';
  await f.sample();
  await flush;
  assert.equal(await f.frames.at(-1).text(), 'at-save');
  const pending = f.cancel.flush();
  f.track.dispatchEvent(new Event('ended'));
  await pending;
  await f.cancel.flush();
  assert.equal(f.frames.length, 2);
  assert.deepEqual(f.reasons, ['stopped']);
  assert.equal(f.trace.filter(event => event === 'consent').length, 1);
});

test('partially visible cards never request consent or replace a full preview with a crop', async t => {
  const options = { cropped: true };
  const entry = captureFixture(t, options);
  await turn();
  assert.deepEqual(entry.trace, []);
  assert.deepEqual(entry.reasons, ['not-in-view']);
  options.cropped = false;
  const running = captureFixture(t, options);
  await turn();
  await running.sample();
  options.cropped = true;
  await running.sample();
  assert.deepEqual(running.reasons, ['not-in-view']);
  assert.equal(running.frames.length, 1);
  assert.equal(running.track.readyState, 'ended');
});
