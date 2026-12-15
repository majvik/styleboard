/** Short-lived reuse of editor preview URLs; canonical image/video data never flows through it. */
export type MediaPreviewLease = {
  source: Promise<string | null>;
  prioritize(): void;
  release(): void;
};

type Record = {
  id: string;
  refs: number;
  decodedBytes: number;
  priority: boolean;
  source: MediaPreviewLease['source'];
  resolve(source: string | null): void;
  url?: string;
  bytes?: number;
};

const IDLE_LIMIT = 16;
const IDLE_BYTES = 32 * 1024 * 1024;
const MAX_READS = 8;

/** Keep warm images within an estimated RGBA budget; don't retain unknown sizes or video. */
export function idleImagePreviewCost(kind: string, width?: number, height?: number) {
  return kind === 'image' && width !== undefined && height !== undefined
    && Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0
    ? width * height * 4 : Infinity;
}

export function makeLocalMediaPreviewPool(readBlob: (id: string) => Promise<Blob | null>, urls = URL) {
  const entries = new Map<string, Record>();
  const waiting = new Set<Record>();
  const idle = new Map<string, { record: Record; cost: number }>();
  let idleBytes = 0;
  let running = 0;
  let scheduled = false;

  function removeIdle(id: string) {
    const hold = idle.get(id);
    if (!hold) return;
    idle.delete(id);
    idleBytes -= hold.cost;
  }

  function discard(record: Record) {
    if (entries.get(record.id) === record) {
      entries.delete(record.id);
      removeIdle(record.id);
    }
    waiting.delete(record);
    if (record.url) urls.revokeObjectURL(record.url);
    record.url = undefined;
    record.resolve(null);
  }

  function retainIdle(record: Record) {
    const cost = record.decodedBytes + (record.bytes ?? 0);
    if (cost > IDLE_BYTES || !record.url) {
      discard(record);
      return;
    }
    idle.set(record.id, { record, cost });
    idleBytes += cost;
    while (idleBytes > IDLE_BYTES || idle.size > IDLE_LIMIT) {
      const oldest = idle.values().next().value;
      if (!oldest) break;
      discard(oldest.record);
    }
  }

  function schedule() {
    if (scheduled || !waiting.size) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      while (running < MAX_READS && waiting.size) {
        let record: Record | undefined;
        for (const candidate of waiting) {
          record ??= candidate;
          if (candidate.priority) { record = candidate; break; }
        }
        if (!record) break;
        waiting.delete(record);
        running++;
        void load(record);
      }
    });
  }

  async function load(record: Record) {
    try {
      const blob = await readBlob(record.id);
      // Reads that outlive their workspace or viewport do not create object URLs.
      if (entries.get(record.id) !== record) return;
      if (!blob || !record.refs) { discard(record); return; }
      record.url = urls.createObjectURL(blob);
      record.bytes = blob.size;
      record.resolve(record.url);
    } catch {
      // A fresh lease may retry; missing, failed, or cancelled reads are never warmed.
      discard(record);
    } finally {
      running--;
      schedule();
    }
  }

  function retain(id: string, decodedBytes = Infinity): MediaPreviewLease {
    let entry = entries.get(id);
    if (!entry) {
      let resolve!: Record['resolve'];
      const source = new Promise<string | null>(ready => { resolve = ready; });
      entry = { id, refs: 0, decodedBytes, priority: false, source, resolve };
      entries.set(id, entry);
      waiting.add(entry);
    }
    const record = entry;
    removeIdle(id);
    record.refs++;
    // Different cards can reference one immutable ID; keep the more conservative estimate.
    record.decodedBytes = Math.max(record.decodedBytes, decodedBytes);
    schedule();
    let released = false;
    return {
      source: record.source,
      prioritize() { if (!released) record.priority = true; },
      release() {
        if (released) return;
        released = true;
        record.refs--;
        if (record.refs || entries.get(id) !== record) return;
        if (record.url) retainIdle(record);
        else if (waiting.has(record)) discard(record);
        // If already reading, another tile can still share the operation until it resolves.
      },
    };
  }

  return { retain, clear() { for (const record of entries.values()) discard(record); } };
}

export type LocalMediaPreviewPool = ReturnType<typeof makeLocalMediaPreviewPool>;
