import test from 'node:test';
import assert from 'node:assert/strict';
import { copyTileLink, copyTileMedia } from '../src/media-clipboard.ts';

const PNG = 'image/png';
const JPEG = 'image/jpeg';
const png = new Blob([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 1)], { type: PNG });
const jpeg = new Blob([Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0, 2, 0, 3, 1)], { type: JPEG });
const copyUrl = 'https://media.example.test/reference.png';

function machine({ supports = [PNG], fetchMedia, encodePng, write, writeText } = {}) {
  const calls = [];
  class ClipboardItemMock {
    static supports(type) { return supports.includes(type); }
    constructor(representations) { this.representations = representations; }
  }
  const clipboard = {
    write(items) {
      calls.push({ type: 'write', items });
      if (write) return write(items);
      return Promise.all(items.flatMap(item => Object.values(item.representations)));
    },
    writeText(text) {
      calls.push({ type: 'text', text });
      return writeText ? writeText(text) : Promise.resolve();
    },
  };
  return { calls, clipboard, ClipboardItem: ClipboardItemMock, fetchMedia, encodePng };
}

test('click invokes native write before starting to read IndexedDB and stores unchanged PNG bytes', async () => {
  const platform = machine();
  let resolveLocal;
  let loadStarted = false;
  const outcome = copyTileMedia({
    kind: 'image', url: 'idb://media/1',
    resolveLocalBlob() {
      assert.equal(platform.calls[0].type, 'write');
      loadStarted = true;
      return new Promise(resolve => { resolveLocal = resolve; });
    },
  }, platform);
  assert.equal(platform.calls.length, 1);
  assert.equal(loadStarted, true);
  const representations = platform.calls[0].items[0].representations;
  assert.ok(representations[PNG] instanceof Promise);
  assert.equal(representations['text/plain'], undefined);
  resolveLocal(png);
  assert.equal(await outcome, 'media');
  assert.equal(await representations[PNG], png);
});

test('direct URL image uses an ordinary credentialless CORS fetch and includes portable text', async () => {
  let loadCount = 0;
  let platform;
  platform = machine({
    async fetchMedia(url, options) {
      assert.equal(platform.calls[0].type, 'write');
      assert.equal(url, copyUrl);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.mode, 'cors');
      assert.equal(options.referrerPolicy, 'no-referrer');
      assert.ok(options.signal instanceof AbortSignal);
      loadCount++;
      return new Response(png, { headers: { 'content-type': PNG } });
    },
  });
  assert.equal(await copyTileMedia({ kind: 'image', url: copyUrl }, platform), 'media');
  assert.equal(loadCount, 1);
  const data = platform.calls[0].items[0].representations;
  assert.deepEqual(Object.keys(data), [PNG, 'text/plain']);
  assert.deepEqual(await (await data[PNG]).arrayBuffer(), await png.arrayBuffer());
  assert.equal(await data['text/plain'].text(), copyUrl);
});

test('JPEG conversion starts after native write and delivers PNG without an extra clipboard write', async () => {
  const platform = machine({
    fetchMedia: async () => new Response(jpeg, { headers: { 'content-type': JPEG } }),
    async encodePng(blob, signal) {
      assert.equal(blob.type, JPEG);
      assert.equal(platform.calls[0].type, 'write');
      assert.equal(signal.aborted, false);
      return png;
    },
  });
  const result = copyTileMedia({ kind: 'image', url: 'https://media.example.test/reference.jpg' }, platform);
  assert.equal(platform.calls[0].type, 'write');
  assert.equal(await result, 'media');
  assert.deepEqual(platform.calls.map(x => x.type), ['write']);
  assert.equal(await platform.calls[0].items[0].representations[PNG], png);
});

test('browser-native image and optional raw video are never re-encoded by the helper', async () => {
  const video = new Blob(['recording fixture'], { type: 'video/webm' });
  const platform = machine({ supports: [PNG, JPEG, 'video/webm'], encodePng: async () => assert.fail('native media must not encode') });
  const j = await copyTileMedia({
    kind: 'image', url: 'idb://local.jpg', mimeType: JPEG, resolveLocalBlob: async () => jpeg,
  }, platform);
  const v = await copyTileMedia({
    kind: 'video', url: 'idb://local.webm', mimeType: 'video/webm', resolveLocalBlob: async () => video,
  }, platform);
  assert.deepEqual([j, v], ['media', 'media']);
  assert.equal(await platform.calls[0].items[0].representations[JPEG], jpeg);
  assert.equal(await platform.calls[1].items[0].representations['video/webm'], video);
});

test('known unsupported formats and sites copy text directly without fetching', async () => {
  const platform = machine({ fetchMedia: async () => assert.fail('text-only copies must not fetch') });
  for (const [kind, url] of [
    ['image', 'https://media.example.test/animation.gif'],
    ['video', 'https://media.example.test/clip.mp4'],
    ['site', 'https://media.example.test/reference'],
  ]) {
    const outcome = copyTileMedia({ kind, url }, platform);
    assert.deepEqual(platform.calls.at(-1), { type: 'text', text: url });
    assert.equal(await outcome, 'url');
  }
  assert.ok(platform.calls.every(call => call.type === 'text'));
});

test('CORS failure falls back to original HTTP(S) URL and never reports media copied', async () => {
  const platform = machine({ fetchMedia: async () => { throw new TypeError('CORS'); } });
  assert.equal(await copyTileMedia({ kind: 'image', url: copyUrl }, platform), 'url');
  assert.deepEqual(platform.calls.map(x => x.type), ['write', 'text']);
  assert.equal(platform.calls[1].text, copyUrl);
});

test('binary clipboard exception uses a same-turn text fallback without starting the loader', async () => {
  const platform = machine({
    write() { throw new Error('binary write unavailable'); },
    fetchMedia: async () => assert.fail('loader should not start after binary API throws'),
  });
  const outcome = copyTileMedia({ kind: 'image', url: copyUrl }, platform);
  assert.deepEqual(platform.calls.map(x => x.type), ['write', 'text']);
  assert.equal(await outcome, 'url');
});

test('asynchronous denial reports a required new gesture, never fake success', async () => {
  let secondClick = false;
  const platform = machine({
    write: async () => { throw new Error('image clipboard denied'); },
    writeText: async () => { if (!secondClick) throw new Error('WebKit activation expired'); },
    fetchMedia: async () => new Response(png, { headers: { 'content-type': PNG } }),
  });
  assert.equal(await copyTileMedia({ kind: 'image', url: copyUrl }, platform), 'url-retry');
  secondClick = true;
  assert.equal(await copyTileLink(copyUrl, platform), 'url');
  assert.deepEqual(platform.calls.map(x => x.type), ['write', 'text', 'text']);
});

test('failed local binary has no false link fallback, and unsafe or internal URLs never copy as text', async () => {
  const platform = machine({ fetchMedia: async () => assert.fail('invalid URLs must not fetch') });
  assert.equal(await copyTileMedia({ kind: 'image', url: 'idb://missing', resolveLocalBlob: async () => null }, platform), 'unavailable');
  for (const url of ['blob:https://example.test/temporary', 'idb://missing', 'javascript:alert(1)', 'https://user:pass@example.test/media.png', 'not a URL']) {
    assert.equal(await copyTileLink(url, platform), 'unavailable');
  }
  assert.deepEqual(platform.calls.map(x => x.type), ['write']);
});

test('oversized response is rejected before use and copies only its stable URL', async () => {
  const platform = machine({
    fetchMedia: async () => new Response(png, { headers: { 'content-type': PNG, 'content-length': String(33 * 1024 * 1024) } }),
  });
  assert.equal(await copyTileMedia({ kind: 'image', url: copyUrl }, platform), 'url');
  assert.deepEqual(platform.calls.map(x => x.type), ['write', 'text']);
});

test('the default bounded encoder frees a temporary URL and clears its canvas without a browser', async (t) => {
  const previous = new Map(['document', 'Image', 'createImageBitmap'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ drawImage() { assert.equal(canvas.width, 3); assert.equal(canvas.height, 2); } }),
    toBlob(done, type) { assert.equal(type, PNG); done(png); },
  };
  let objectUrl;
  class DecodedImage {
    naturalWidth = 3;
    naturalHeight = 2;
    set src(url) { objectUrl = url; queueMicrotask(() => this.onload?.()); }
    removeAttribute() {}
  }
  for (const [key, value] of [
    ['document', { createElement: () => canvas }],
    ['Image', DecodedImage],
    ['createImageBitmap', undefined],
  ]) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  const originalRevoke = URL.revokeObjectURL;
  let revoked;
  t.mock.method(URL, 'revokeObjectURL', url => { revoked = url; originalRevoke.call(URL, url); });
  const platform = machine();
  assert.equal(await copyTileMedia({ kind: 'image', url: 'idb://small-jpeg', resolveLocalBlob: async () => jpeg }, platform), 'media');
  assert.match(objectUrl, /^blob:/);
  assert.equal(revoked, objectUrl);
  assert.deepEqual([canvas.width, canvas.height], [0, 0]);
});