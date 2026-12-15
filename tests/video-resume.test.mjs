import test from 'node:test';
import assert from 'node:assert/strict';
import { attachVideoResume } from '../src/video-resume.ts';
import { collectTileMediaBudget } from '../src/tile-media.ts';

function fixture(overrides = {}, encode) {
  const events = [], frames = [], saved = [];
  const doc = Object.assign(new EventTarget(), {
    hidden: false,
    createElement(tag) {
      assert.equal(tag, 'canvas');
      const canvas = {
        getContext: () => ({ drawImage: (...args) => frames.push(args.slice(1)), getImageData: () => overrides.tainted && (() => { throw new DOMException('Opaque video', 'SecurityError'); })() }),
        toBlob: encode ?? ((done, type) => done(new Blob(['frame'], { type }))),
      };
      return canvas;
    },
  });
  const video = Object.assign(new EventTarget(), {
    ownerDocument: doc, readyState: 3, currentTime: 0, duration: 30, videoWidth: 1920, videoHeight: 1080,
    paused: true, seeking: false, crossOrigin: 'anonymous', src:'https://example.test/clip.mp4', currentSrc:'https://example.test/clip.mp4',
    play() { events.push('play'); this.paused = false; return Promise.resolve(); },
    pause() { events.push('pause'); this.paused = true; this.dispatchEvent(new Event('pause')); },
    load() { events.push('load'); },
    removeAttribute(key) { assert.equal(key, 'crossorigin'); this.crossOrigin = null; },
    ...overrides,
  });
  const attach = (options = {}) => attachVideoResume(video, { onCapture: sample => { saved.push(sample); }, ...options });
  return { doc, video, attach, saved, events, frames, fire: event => video.dispatchEvent(new Event(event)) };
}

test('restart waits for metadata, leaves poster intact and saves only a changed, decoded position', async () => {
  const { video, attach, saved, events, frames, fire } = fixture({ readyState: 0 });
  const player = attach({ position: 13.125 });
  assert.equal(video.currentTime, 0);
  video.readyState = 3;
  fire('loadedmetadata');
  assert.equal(video.currentTime, 13.125);
  await player.flush();
  assert.deepEqual(frames, []);
  assert.deepEqual(events, []);
  video.currentTime = 17.67894;
  fire('pause');
  await player.flush();
  assert.deepEqual(frames, [[0, 0, 640, 360]]);
  assert.equal(saved[0].position, 17.679);
  assert.equal(saved[0].frame.type, 'image/webp');
  video.currentTime = 30;
  fire('ended');
  await player.flush();
  player.dispose();
  assert.deepEqual(saved.map(item => item.position), [17.679, 30]);
});

test('timeupdate is throttled, seek storms do not copy undecoded frames, and unmount drains the last frame', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const { video, attach, saved, frames, fire } = fixture({ paused: false });
  const player = attach();
  for (let i = 1; i <= 49; i++) {
    now += 100; video.currentTime = i / 10; fire('timeupdate');
  }
  assert.equal(frames.length, 0);
  now += 100; video.currentTime = 5; fire('timeupdate');
  await player.flush();
  assert.equal(saved.length, 1);
  video.seeking = true;
  video.currentTime = 11;
  fire('pause');
  assert.equal(frames.length, 1);
  video.seeking = false;
  video.currentTime = 12.5;
  player.dispose();
  player.dispose();
  assert.equal(frames.length, 2);
  video.currentTime = 15; fire('pause');
  await player.flush();
  assert.deepEqual(saved.map(item => item.position), [5, 12.5]);
});

test('late encoder results cannot replace a newer seek; unsupported WebP falls back to JPEG', async () => {
  const queued = [];
  const { attach, video, saved } = fixture({}, (done, type) => {
    if (type === 'image/webp') done(new Blob(['fallback'], { type: 'image/png' }));
    else queued.push(() => done(new Blob(['jpg'], { type })));
  });
  const player = attach();
  video.currentTime = 1; const first = player.flush();
  video.currentTime = 2; const second = player.flush();
  await Promise.resolve();
  assert.equal(queued.length, 2);
  queued[1](); queued[0]();
  await Promise.all([first, second]);
  assert.deepEqual(saved.map(item => [item.position, item.frame.type]), [[2, 'image/jpeg']]);
  player.dispose();
});

test('autoplay waits for viewport, pauses while hidden, resumes muted, and respects a manual stop', async t => {
  let intersect, disconnected = false;
  const previous = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    constructor(callback) { intersect = value => callback([{ isIntersecting: value }]); }
    observe() {}
    disconnect() { disconnected = true; }
  };
  t.after(() => {
    if (previous) globalThis.IntersectionObserver = previous;
    else delete globalThis.IntersectionObserver;
  });
  const { doc, video, attach, events } = fixture();
  let stopped = 0;
  const player = attach({ autoplay: true, onManualPause: () => stopped++ });
  assert.deepEqual(events, []);
  intersect(true);
  assert.ok(video.loop && video.muted && video.playsInline && !video.paused);
  intersect(false);
  assert.equal(stopped, 0);
  doc.hidden = true;
  intersect(true);
  assert.equal(video.paused, true);
  doc.hidden = false; doc.dispatchEvent(new Event('visibilitychange'));
  video.pause();
  assert.equal(stopped, 1);
  assert.equal(video.loop, false);
  intersect(false); intersect(true);
  assert.deepEqual(events, ['play', 'pause', 'play', 'pause']);
  player.setAutoplay(true);
  player.setAutoplay(false);
  assert.equal(stopped, 1);
  player.dispose();
  assert.equal(disconnected, true);
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(events.length, 6);
});

test('autoplay policy rejection exposes native controls without a busy retry loop; Review cannot capture', async () => {
  let blocked = 0;
  const { attach, video, frames } = fixture({ play: async () => { throw new Error('NotAllowedError'); } });
  const player = attach({ autoplay: true, onAutoplayBlocked: () => blocked++, onCapture: undefined });
  await Promise.resolve();
  video.currentTime = 4;
  await player.flush();
  assert.equal(blocked, 1);
  assert.equal(frames.length, 0);
  player.dispose();
});

test('non-CORS source gets a single normal playback retry and position-only fallback', async () => {
  let errors = 0, warnings = 0;
  const { attach, video, events, fire, frames, saved } = fixture({ readyState: 0 }, () => {
    throw new DOMException('Opaque video', 'SecurityError');
  });
  const player = attach({ onError: () => errors++, onCaptureError: () => warnings++ });
  fire('error');
  assert.deepEqual(events, ['load']);
  assert.equal(video.crossOrigin, null);
  assert.equal(errors, 0);
  video.readyState = 3;
  fire('loadedmetadata');
  for (const position of [6, 9]) { video.currentTime = position; await player.flush(); }
  assert.deepEqual(saved, [{ position: 6, frame: null }, { position: 9, frame: null }]);
  assert.equal(warnings, 1);
  assert.equal(frames.length, 1);
  video.readyState = 0; fire('error');
  assert.equal(errors, 1);
  assert.deepEqual(events, ['load']);
  player.dispose();
});

test('explicit Save can retry the same position if the first storage write failed', async () => {
  let attempts = 0;
  const { attach, video } = fixture();
  const player = attach({ onCapture: async () => { if (!attempts++) throw new Error('quota'); } });
  video.currentTime = 3;
  await assert.rejects(player.flush(), /quota/);
  await player.flush();
  assert.equal(attempts, 2);
  player.dispose();
});

test('100-card budget counts a playing manual pin and skips explicitly disabled previews', () => {
  const tiles = Array.from({ length: 100 }, (_, index) => ({
    id: String(index), kind: index < 70 ? 'video' : 'site',
    gx: index === 1 ? -2000 : 0, gy: 0, gw: index === 2 ? 40 : 200, gh: 120,
    playback: { autoplay: (index > 0 && index < 45) || index === 99 },
  }));
  const budget = collectTileMediaBudget(tiles, { scale: 1, tx: 0, ty: 0 }, 1,
    { width: 1000, height: 600, top: 0 }, tile => tile.kind, '68', '69');
  assert.deepEqual([...budget].filter(id => +id < 70).sort(), ['3', '68', '69']);
  assert.equal([...budget].filter(id => +id >= 70).length, 1);
  assert.ok(budget.has('99'));
});

test('remount while an old encoder is pending retains the latest frame and isolates same-id workspaces', async () => {
  const queued = [];
  const previous = fixture({}, (done, type) => queued.push(() => done(new Blob(['old'], { type }))));
  const retired = previous.attach({ sourceKey: 'alpha:moodboard:1' });
  previous.video.currentTime = 1;
  retired.dispose();
  const current = fixture();
  const replacement = current.attach({ sourceKey: 'alpha:moodboard:1' });
  current.video.currentTime = 4;
  const newer = replacement.flush();
  const unrelated = fixture();
  const other = unrelated.attach({ sourceKey: 'beta:moodboard:1' });
  unrelated.video.currentTime = 8;
  await other.flush();
  assert.equal(unrelated.saved[0].position, 8);
  queued[0]();
  await newer;
  assert.equal(previous.saved.length, 0);
  assert.equal(current.saved[0].position, 4);
  replacement.dispose(); other.dispose();
});

test('a submitted write finishes before the replacement; switching back to zero really saves zero', async () => {
  const writes = [];
  let done;
  const wait = new Promise(resolve => { done = resolve; });
  let started;
  const firstStarted = new Promise(resolve => { started = resolve; });
  const a = fixture();
  const old = a.attach({ sourceKey: 'one', onCapture: async ({ position }) => {
    started(); await wait; writes.push(position);
  } });
  a.video.currentTime = 10;
  old.dispose();
  await firstStarted;
  const b = fixture();
  const next = b.attach({ sourceKey: 'one', position: 10, onCapture: ({ position }) => { writes.push(position); } });
  b.video.currentTime = 0;
  const latest = next.flush();
  done();
  await latest;
  assert.deepEqual(writes, [10, 0]);
  next.dispose();
});

test('an immediate Save after scrubbing waits for the seek to finish rather than storing an old frame', async () => {
  const { attach, video, saved, fire } = fixture();
  const player = attach();
  video.seeking = true;
  video.currentTime = 3.45;
  const saving = player.flush();
  assert.equal(saved.length, 0);
  video.seeking = false;
  fire('seeked');
  await saving;
  assert.equal(saved[0].position, 3.45);
  player.dispose();
});

test('manual CORS retry remembers user Play without forcing autoplay or mute', () => {
  const { attach, events, fire, video } = fixture({ readyState: 0 });
  const player = attach();
  fire('play');
  fire('error');
  assert.deepEqual(events, ['load','play']);
  assert.ok(!video.muted && !video.loop);
  player.dispose();
});

test('a saved final poster does not cause a replay to seek directly to the end', () => {
  const { attach, video } = fixture({paused:false, duration:12});
  const player = attach({ position:12 });
  assert.equal(video.currentTime,0);
  player.dispose();
});

test('direct capture reads the clicked frame before pausing and turns off autoplay even at the saved timestamp', async () => {
  const {video,attach,saved,frames,events} = fixture({currentTime:3.25, pause() {
    this.currentTime += 0.01;
    events.push('pause');
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }});
  const player=attach({autoplay:true,position:3.25});
  const pending=player.capturePreview();
  assert.ok(pending instanceof Promise);
  assert.deepEqual(frames,[[0,0,640,360]],'pixels copied synchronously');
  assert.equal(video.paused,true);
  assert.equal(video.loop,false);
  assert.deepEqual(events,['play','pause']);
  await player.flush();
  await pending;
  assert.equal(saved.length,1);
  assert.equal(saved[0].position,3.25);
  assert.equal(saved[0].autoplay,false);
  assert.equal(saved[0].frame.type,'image/webp');
});
test('unreadable, undecoded and stale-source frames synchronously return control to the user gesture', async () => {
  for (const overrides of [{tainted:true}, {readyState:1}, {seeking:true}, {error:new Error('decode')},
    {currentSrc:''}, {currentSrc:'https://example.test/old.mp4'}]) {
    const {video,attach,saved,events} = fixture({currentTime:3,paused:false,...overrides});
    const player=attach();
    assert.equal(player.capturePreview(),null);
    assert.deepEqual(saved,[]);
    assert.deepEqual(events,[]);
    assert.equal(video.paused,false);
  }
});

test('temporary load shedding never writes OFF; manual Pause during suspension does', async () => {
  const {video,attach,fire,events,saved} = fixture();
  let stopped = 0;
  const player = attach({autoplay:true,onManualPause:()=>stopped++});
  video.currentTime = 3;
  player.setAutoplay(true,false);
  assert.ok(video.paused);
  assert.equal(stopped,0);
  await player.flush();
  assert.equal(saved.length,1);
  assert.equal(saved[0].autoplay,undefined);
  player.setAutoplay(true,true);
  assert.ok(!video.paused && video.muted);
  player.setAutoplay(true,false);
  assert.equal(stopped,0);
  await video.play();
  fire('play');
  video.pause();
  assert.equal(stopped,1);
  player.setAutoplay(false,true);
  assert.ok(video.paused);
  assert.deepEqual(events,['play','pause','play','pause','play','pause']);
  player.dispose();
});
