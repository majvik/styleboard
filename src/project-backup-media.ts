type MediaRow = { id: string; blob: Blob; mime: string; createdAt: number; backupRestoreOwner: string };

function uuid() {
  const raw = crypto.getRandomValues(new Uint8Array(16));
  raw[6] = (raw[6] & 0x0f) | 0x40;
  raw[8] = (raw[8] & 0x3f) | 0x80;
  const hex = Array.from(raw, n => n.toString(16).padStart(2, '0')).join('');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

/** New blobs have private IDs, and become readable only after the entire IDB write commits. */
export async function stageProjectBackupMedia(open: () => Promise<IDBDatabase>, storeName: string, assets: ReadonlyMap<string, Blob>) {
  const urls = new Map<string, string>();
  if (!assets.size) return { urls, rollback: async () => {} };
  const owner = uuid(), now = Date.now();
  const rows: MediaRow[] = [];
  for (const [key, blob] of assets) {
    const id = uuid();
    urls.set(key, 'idb://' + id);
    rows.push({ id, blob, mime: blob.type, createdAt: now, backupRestoreOwner: owner });
  }
  async function commit(schedule: (store: IDBObjectStore) => void) {
    const database = await open();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction(storeName, 'readwrite');
        let ownError: unknown;
        tx.oncomplete = () => resolve();
        // IDB's normal request error handling aborts the transaction. Never prevent that default.
        tx.onabort = () => reject(ownError ?? tx.error ?? new Error('Media storage transaction aborted.'));
        try { schedule(tx.objectStore(storeName)); }
        catch (error) { ownError = error; try { tx.abort(); } catch { reject(error); } }
      });
    } finally { database.close(); }
  }
  await commit(store => {
    for (const row of rows) store.add(row); // Collision fails the entire transaction; never replace an existing asset.
  });
  const rollback = () => commit(store => {
    for (const { id } of rows) {
      const request = store.get(id);
      request.onsuccess = () => {
        if (request.result?.backupRestoreOwner === owner) store.delete(id);
      };
    }
  });
  return { urls, rollback };
}
