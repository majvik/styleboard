import test from 'node:test';
import assert from 'node:assert/strict';
import { stageProjectBackupMedia } from '../src/project-backup-media.ts';

function indexedMedia({ failOnAdd = 0 } = {}) {
  const original = { id: 'old-resource', blob: new Blob(['old'], { type: 'image/png' }), mime: 'image/png', createdAt: 1 };
  let rows = new Map([[original.id, original]]);
  const calls = { opened: 0, closed: 0, writes: 0, adds: 0, deletes: 0 };
  const open = async () => {
    calls.opened++;
    return {
      close() { calls.closed++; },
      transaction(name, mode) {
        assert.equal(name, 'media');
        assert.equal(mode, 'readwrite');
        calls.writes++;
        const pending = [], isolated = new Map(rows);
        let cancelled = false;
        const tx = {
          error: null,
          abort() { cancelled = true; },
          objectStore(storeName) {
            assert.equal(storeName, name);
            return {
              add(row) {
                pending.push(() => {
                  calls.adds++;
                  if (failOnAdd === calls.adds || isolated.has(row.id)) {
                    tx.error = new DOMException('Synthetic storage exhaustion', 'QuotaExceededError');
                    tx.abort();
                  } else isolated.set(row.id, row);
                });
              },
              delete(id) { pending.push(() => { calls.deletes++; isolated.delete(id); }); },
              get(id) {
                const request = {};
                pending.push(() => { request.result = isolated.get(id); request.onsuccess?.(); });
                return request;
              },
            };
          },
        };
        queueMicrotask(() => {
          while (pending.length && !cancelled) pending.shift()();
          if (cancelled) tx.onabort?.();
          else { rows = isolated; tx.oncomplete?.(); }
        });
        return tx;
      },
    };
  };
  return { open, calls, original, get rows() { return rows; } };
}
const media = () => new Map([
  ['a000001', new Blob([Buffer.from([2, 3])], { type: 'image/gif' })],
  ['a000002', new Blob([Buffer.from([5, 7])], { type: 'video/mp4' })],
]);

test('backup bytes are committed together under fresh IDs, and rollback cannot delete rows it does not own', async () => {
  const idb = indexedMedia(), input = media();
  const stage = await stageProjectBackupMedia(idb.open, 'media', input);
  assert.equal(idb.calls.writes, 1);
  assert.equal(idb.calls.adds, 2);
  assert.equal(idb.calls.closed, 1);
  assert.equal(idb.rows.size, 3);
  for (const [key, url] of stage.urls) {
    assert.match(url, /^idb:\/\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const row = idb.rows.get(url.slice(6));
    assert.equal(row.blob, input.get(key));
    assert.equal(row.mime, input.get(key).type);
  }
  const altered = stage.urls.get('a000001').slice(6);
  idb.rows.set(altered, { ...idb.original, id: altered });
  await stage.rollback();
  await stage.rollback(); // Idempotent for all previously removed rows.
  assert.equal(idb.calls.deletes, 1);
  assert.deepEqual([...idb.rows.keys()], [idb.original.id, altered]);
  assert.equal(idb.rows.get(idb.original.id), idb.original);
  assert.equal(idb.calls.closed, 3);
});

test('a quota failure during the second add exposes no partial originals, and closes the connection', async () => {
  const idb = indexedMedia({ failOnAdd: 2 });
  await assert.rejects(stageProjectBackupMedia(idb.open, 'media', media()), { name: 'QuotaExceededError' });
  assert.equal(idb.calls.adds, 2);
  assert.equal(idb.calls.closed, 1);
  assert.deepEqual([...idb.rows.values()], [idb.original]);
});

test('a project with only links never opens IndexedDB', async () => {
  const idb = indexedMedia();
  const r = await stageProjectBackupMedia(idb.open, 'media', new Map());
  await r.rollback();
  assert.equal(r.urls.size, 0);
  assert.equal(idb.calls.opened, 0);
});
