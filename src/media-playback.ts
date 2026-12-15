// Persistent display state, never original media or a signed download URL.
export type PlaybackFrame = { url: string; digest: string; mediaKey?: string };
export type PlaybackState = { autoplay?: boolean; position?: number; x?: number; y?: number; frame?: PlaybackFrame };
export type PlaybackUpdate = Omit<PlaybackState, 'frame'> & { frame?: Blob | null };
export const MAX_FRAME_BYTES = 512 * 1024;
export const isPlaybackBlob = (blob: Blob) => blob.size > 0 && blob.size <= MAX_FRAME_BYTES &&
  (blob.type === 'image/webp' || blob.type === 'image/jpeg');
export const isPlaybackDigest = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const isLocalFrame = (frame: PlaybackFrame) => isPlaybackDigest(frame.digest) &&
  typeof frame.url === 'string' && /^idb:\/\/frame-[a-f0-9]{24}-[a-f0-9]{64}$/.test(frame.url) &&
  frame.url.endsWith('-' + frame.digest);

export async function playbackDigest(blob: Blob): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Strip optional, untrusted metadata without discarding the card itself. */
export function playbackFields(raw: unknown): PlaybackState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
  const value = raw as PlaybackState;
  const state: PlaybackState = {};
  if (typeof value.autoplay === 'boolean') state.autoplay = value.autoplay;
  for (const key of ['position','x','y'] as const) {
    const n = value[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100_000_000)
      state[key] = key === 'position' ? Math.round(n * 1000) / 1000 : Math.round(n);
  }
  return Object.keys(state).length ? state : undefined;
}

export async function persistPlayback(
  id: string, previous: PlaybackState | undefined, update: PlaybackUpdate,
  writeBlob: (id: string, blob: Blob) => Promise<unknown>,
): Promise<PlaybackState | undefined> {
  const patch = playbackFields(update);
  const next = { ...previous, ...patch };
  const blob = update.frame;
  if (id && blob && isPlaybackBlob(blob) && globalThis.crypto?.subtle) {
    const digest = await playbackDigest(blob);
    if (digest !== previous?.frame?.digest) {
      // Reusing identical bytes never mutates a pointer held by undo or another tab.
      const family = (await playbackDigest(new Blob([id]))).slice(0,24);
      const key = 'frame-' + family + '-' + digest;
      await writeBlob(key, blob);
      next.frame = { url: 'idb://' + key, digest };
    }
  }
  return next.frame === previous?.frame && next.autoplay === previous?.autoplay &&
    next.position === previous?.position && next.x === previous?.x && next.y === previous?.y ? previous : next;
}

/** The caller supplies the same scoped database as the card's original. */
export async function putPlaybackBlob(open: () => Promise<IDBDatabase>, storeName: string, id: string, blob: Blob) {
  if (!/^frame-[a-f0-9]{24}-[a-f0-9]{64}$/.test(id) || !isPlaybackBlob(blob)) throw Error('Invalid video or site preview');
  const db = await open();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error('Frame write aborted'));
      const store = tx.objectStore(storeName);
      const family = id.slice(0,-64);
      const found = store.getAll(IDBKeyRange.bound(family, family + '\uffff'));
      found.onsuccess = () => {
        // Never evict originals, imported media or a different card's previews.
        // Keep a small undo window; superseded frames are disposable, not originals.
        const old = found.result.filter(row => row?.frameFamily === family && row.id !== id)
          .sort((a,b) => b.createdAt - a.createdAt);
        for (const row of old.slice(2)) store.delete(row.id);
        store.put({ id, blob, frameFamily:family, mime:blob.type, createdAt:Date.now() });
      };
    });
  } finally { db.close(); }
}
