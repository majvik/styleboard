export type BoardKey = 'moodboard' | 'styleboard';
export type ArtboardDimensions = { width: number; height: number };
export type ArtboardMetadataVersion = 1;
export type RemoteArtboardMetadata = { artboard?: ArtboardDimensions; artboardMetadataVersion?: ArtboardMetadataVersion };
export type RemoteSaveOptions = RemoteArtboardMetadata & {
  baseArtboard?: ArtboardDimensions;
  /** Explicitly replace this exact revision, rather than automatically merging. */
  overwrite?: boolean;
};
export type RemoteBoard = RemoteArtboardMetadata & { items: any[]; revision: number };
export type RemotePollResult = RemoteBoard | (RemoteArtboardMetadata & { unchanged: true; revision: number });
export type RemoteSavedResult = RemoteArtboardMetadata & { status: 'saved'; items: any[]; revision: number; merged: boolean; submittedItems: any[]; submittedArtboard?: ArtboardDimensions };
export type RemoteSaveResult = RemoteSavedResult | { status: 'superseded' };
export type SetupStatus = { d1Configured: boolean; r2Configured: boolean; writePasswordConfigured: boolean; ready: boolean; d1Reachable?: boolean; r2Reachable?: boolean; artboardMetadataVersion?: ArtboardMetadataVersion };
import { boardItemGap, mergeBoardItems } from './collaboration';

const API = import.meta.env?.VITE_API_BASE || '/api';
const LEGACY_ARTBOARD_LIMIT = 20_000;
const GRID = 16;

export type RemoteSaveError = Error & {
  status?: number;
  code?: string;
  revision?: number;
  remoteItems?: any[];
  remoteArtboard?: ArtboardDimensions;
  artboardMetadataVersion?: ArtboardMetadataVersion;
};

function decodeMetadata(body: any, board: BoardKey): RemoteArtboardMetadata | null {
  if (body?.artboardMetadataVersion !== 1) return {};
  if (body.artboard === undefined) return { artboardMetadataVersion: 1 };
  const artboard = body.artboard;
  if (!artboard || ![artboard.width, artboard.height].every(side => Number.isSafeInteger(side) && side >= 1_000 && side <= 65_536) ||
      (board === 'moodboard' ? artboard.width * 9 !== artboard.height * 16 : artboard.width !== artboard.height || artboard.width < 1_920)) {
    return null;
  }
  return { artboardMetadataVersion: 1, artboard: { width: artboard.width, height: artboard.height } };
}

function sameArtboard(a?: ArtboardDimensions, b?: ArtboardDimensions) {
  return a === b || (!!a && !!b && a.width === b.width && a.height === b.height);
}

function mergeArtboards(base?: ArtboardDimensions, mine?: ArtboardDimensions, theirs?: ArtboardDimensions) {
  // A legacy endpoint's missing metadata is not evidence that someone reset
  // a session's size. An explicit modern save always carries dimensions.
  if (!mine) return { artboard: theirs, conflict: false };
  if (!theirs || sameArtboard(mine, theirs) || sameArtboard(base, theirs)) return { artboard: mine, conflict: false };
  if (sameArtboard(base, mine)) return { artboard: theirs, conflict: false };
  return { artboard: mine, conflict: true };
}

function outside(items: any[], artboard: ArtboardDimensions) {
  const x = Math.floor(artboard.width / GRID), y = Math.floor(artboard.height / GRID);
  return items.some(item => item.gx > x - item.gw || item.gy > y - item.gh);
}

function upgradeRequired(): RemoteSaveError {
  const error: RemoteSaveError = new Error('The cloud endpoint does not support saving this artboard size. Your edits are still on this device.');
  error.status = 428;
  error.code = 'upgrade_required';
  return error;
}

function makeConflict(message: string, remote: RemoteArtboardMetadata & { revision?: number; items?: any[] }): RemoteSaveError {
  const error: RemoteSaveError = new Error(message);
  error.status = 409;
  error.revision = remote.revision;
  error.remoteItems = remote.items;
  error.remoteArtboard = remote.artboard;
  error.artboardMetadataVersion = remote.artboardMetadataVersion;
  return error;
}

export async function remoteSetupStatus(): Promise<SetupStatus | null> {
  try {
    const response = await fetch(`${API}?op=setup-status`);
    if (!response.ok) return null;
    const status = await response.json();
    return {
      d1Configured: !!status.d1Configured,
      r2Configured: !!status.r2Configured,
      writePasswordConfigured: !!status.writePasswordConfigured,
      ready: !!status.ready,
      ...(status.artboardMetadataVersion === 1 ? { artboardMetadataVersion: 1 as const } : {}),
    };
  } catch { return null; }
}

export async function verifyRemoteSetup(): Promise<Pick<SetupStatus, 'd1Reachable' | 'r2Reachable' | 'writePasswordConfigured'> | null> {
  try {
    const response = await fetch(`${API}?op=verify-setup`);
    if (!response.ok) return null;
    const result = await response.json();
    return { d1Reachable: !!result.d1Reachable, r2Reachable: !!result.r2Reachable, writePasswordConfigured: !!result.writePasswordConfigured };
  } catch { return null; }
}

export async function uploadBlobToS3(board: BoardKey, id: string, blob: Blob, pass: string) {
  const mime = blob.type || 'application/octet-stream';

  // 1) просим у бэка presigned PUT
  const sig = await fetch(`${API}?op=sign-upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pass': pass },
    body: JSON.stringify({ board, id, mime })
  });
  if (!sig.ok) throw new Error(await sig.text());
  const { signedUrl, publicUrl } = await sig.json();

  // 2) грузим прямо в S3 endpoint Supabase
  const put = await fetch(signedUrl, { method: 'PUT', headers: { 'content-type': mime }, body: blob });
  if (!put.ok) throw new Error(`upload failed ${put.status}`);

  return { publicUrl };
}

async function requestBoard(board: BoardKey, knownRevision?: number): Promise<RemotePollResult | null> {
  const params = new URLSearchParams({ op: 'list', board });
  const hasRevision = knownRevision !== undefined && Number.isSafeInteger(knownRevision) && knownRevision >= 0;
  if (hasRevision) params.set('knownRevision', String(knownRevision));
  try {
    const r = await fetch(API + '?' + params, { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    const metadata = decodeMetadata(j, board);
    if (!metadata) return null;
    if (hasRevision && j?.unchanged === true && j.revision === knownRevision) {
      return { unchanged: true, revision: j.revision, ...metadata };
    }
    return Array.isArray(j?.items) && Number.isInteger(j.revision)
      ? { items: j.items, revision: j.revision, ...metadata }
      : null;
  } catch { return null; }
}

export async function remoteLoad(board: BoardKey): Promise<RemoteBoard | null> {
  const data = await requestBoard(board);
  return data && !('unchanged' in data) ? data : null;
}

/** Polls by revision; old API versions may still return a full snapshot. */
export function remotePoll(board: BoardKey, knownRevision: number): Promise<RemotePollResult | null> {
  return requestBoard(board, knownRevision);
}

type PendingSave = { timer: number; resolve: (result: RemoteSaveResult) => void; reject: (error: Error) => void };
const pendingSaves = new Map<BoardKey, PendingSave>();
const saveQueues = new Map<BoardKey, Promise<RemoteSavedResult>>();

async function saveSnapshot(
  board: BoardKey, items: any[], pass: string, baseItems: any[], baseRevision: number,
  options: RemoteSaveOptions, allowMerge: boolean,
): Promise<RemoteSavedResult> {
  const writesMetadata = options.artboardMetadataVersion === 1 && options.artboard !== undefined;
  const legacyBounds = { width: LEGACY_ARTBOARD_LIMIT, height: LEGACY_ARTBOARD_LIMIT };
  if (!writesMetadata && (options.artboard && Math.max(options.artboard.width, options.artboard.height) > LEGACY_ARTBOARD_LIMIT ||
      options.baseArtboard && Math.max(options.baseArtboard.width, options.baseArtboard.height) > LEGACY_ARTBOARD_LIMIT ||
      outside(items, legacyBounds))) throw upgradeRequired();
  const op = writesMetadata ? 'save-artboard' : 'save';
  const submittedArtboard = options.artboard;
  const res = await fetch(API + '?op=' + op, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pass': pass },
    body: JSON.stringify({
      board, items, pass, baseRevision,
      ...(writesMetadata ? { artboard: submittedArtboard, artboardMetadataVersion: 1 } : {}),
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (res.status === 409) {
    const latest = await remoteLoad(board);
    const error = makeConflict(body.error || 'This board changed elsewhere.',
      latest ?? { ...decodeMetadata(body, board), revision: body.revision });
    if (allowMerge && latest) {
      const merged = mergeBoardItems(baseItems, items, latest.items, boardItemGap(board));
      const size = mergeArtboards(options.baseArtboard, submittedArtboard, latest.artboard);
      if (size.conflict || (size.artboard && outside(merged.items, size.artboard))) {
        error.message = 'Conflicting artboard size and tile edits. Review the latest board before saving.';
      } else if (merged.conflicts.length === 0) {
        const saved = await saveSnapshot(board, merged.items, pass, latest.items, latest.revision, {
          ...options, artboard: size.artboard, baseArtboard: latest.artboard,
          artboardMetadataVersion: latest.artboardMetadataVersion,
        }, false);
        return { ...saved, merged: true };
      } else {
        error.message = 'Conflicting edits to ' + merged.conflicts.join(', ') + '. Review the latest board before saving.';
      }
    }
    throw error;
  }
  if (body.code === 'upgrade_required' || (writesMetadata && ((res.status === 400 && body.error === 'Unknown op') || res.status === 404))) {
    throw upgradeRequired();
  }
  if (!res.ok) {
    const error: RemoteSaveError = new Error(body.error || (res.status + ' ' + await res.text().catch(() => '')));
    error.status = res.status;
    throw error;
  }
  if (!Number.isInteger(body.revision)) throw new Error('Server did not return the new board revision');
  const metadata = decodeMetadata(body, board);
  if (!metadata || (writesMetadata && (metadata.artboardMetadataVersion !== 1 || !sameArtboard(metadata.artboard, submittedArtboard)))) {
    throw new Error('The server did not confirm the saved artboard dimensions. Reload the board before retrying.');
  }
  return { status: 'saved', revision: body.revision, items, submittedItems: items, merged: false, ...metadata };
}

function enqueueSave(
  board: BoardKey, items: any[], pass: string, baseRevision: number, baseItems: any[], options: RemoteSaveOptions,
): Promise<RemoteSavedResult> {
  const initial: RemoteSavedResult = {
    status: 'saved', revision: baseRevision, items: baseItems, submittedItems: baseItems, merged: false,
    artboard: options.baseArtboard, submittedArtboard: options.baseArtboard, artboardMetadataVersion: options.artboardMetadataVersion,
  };
  const previousRequest = saveQueues.get(board) ?? Promise.resolve(initial);
  const request: Promise<RemoteSavedResult> = previousRequest.catch(() => initial).then(async previous => {
    const newerQueueSave = !options.overwrite && previous.revision > baseRevision;
    const baseline = newerQueueSave ? previous : initial;
    const rebased = newerQueueSave
      ? mergeBoardItems(previous.submittedItems, items, previous.items, boardItemGap(board))
      : { items, conflicts: [] as string[] };
    const size = newerQueueSave
      ? mergeArtboards(previous.submittedArtboard, options.artboard, previous.artboard)
      : { artboard: options.artboard, conflict: false };
    if (size.conflict || (newerQueueSave && size.artboard && outside(rebased.items, size.artboard))) {
      throw makeConflict('Conflicting queued artboard size and tile edits. Review the latest board before saving.', baseline);
    }
    if (rebased.conflicts.length) {
      throw makeConflict('Conflicting queued edits to ' + rebased.conflicts.join(', ') + '. Review the latest board before saving.', baseline);
    }
    const saved = await saveSnapshot(board, rebased.items, pass, baseline.items, baseline.revision, {
      ...options, artboard: size.artboard, baseArtboard: baseline.artboard,
      artboardMetadataVersion: options.artboardMetadataVersion ?? baseline.artboardMetadataVersion,
    }, !options.overwrite);
    // Keep the caller's original local snapshot as the next queue base. Remote
    // additions introduced by a rebase must not become implicit local deletions.
    return {
      ...saved, submittedItems: items, submittedArtboard: options.artboard,
      merged: saved.merged || rebased.items !== items || !sameArtboard(size.artboard, options.artboard),
    };
  });
  saveQueues.set(board, request);
  return request;
}

export function remoteSaveNow(board: BoardKey, items: any[], pass: string, baseRevision: number, baseItems: any[], options: RemoteSaveOptions = {}): Promise<RemoteSavedResult> {
  const pending = pendingSaves.get(board);
  if (pending) {
    window.clearTimeout(pending.timer);
    pending.resolve({ status: 'superseded' });
    pendingSaves.delete(board);
  }
  return enqueueSave(board, items, pass, baseRevision, baseItems, options);
}

export function remoteSave(board: BoardKey, items: any[], pass: string | null, baseRevision: number, baseItems: any[], options: RemoteSaveOptions = {}): Promise<RemoteSaveResult> {
  if (!pass) return Promise.reject(new Error('Database password is not set'));
  const previous = pendingSaves.get(board);
  if (previous) {
    window.clearTimeout(previous.timer);
    previous.resolve({ status: 'superseded' });
  }

  return new Promise<RemoteSaveResult>((resolve, reject) => {
    const pending: PendingSave = { timer: 0, resolve, reject };
    pending.timer = window.setTimeout(() => {
      if (pendingSaves.get(board) !== pending) return;
      pendingSaves.delete(board);
      enqueueSave(board, items, pass, baseRevision, baseItems, options).then(resolve, reject);
    }, 300);
    pendingSaves.set(board, pending);
  });
}

// helper: обычное чтение как есть (fallback)
async function readAsDataURL(blob: Blob): Promise<string> {
  return await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result || ''));
    fr.onerror = rej;
    fr.readAsDataURL(blob);
  });
}

/**
 * Сжимает изображение до maxSide (по длинной стороне) и кодирует в JPEG/WebP.
 * Следит, чтобы итоговый data:URL занимал не более maxBytes.
 */
export async function blobToDataURL(
  blob: Blob,
  opts: { maxSide?: number; maxBytes?: number; mime?: 'image/webp'|'image/jpeg'; quality?: number } = {}
): Promise<string> {
  const maxSide  = opts.maxSide  ?? 1440;           // под твой layout
  const maxBytes = opts.maxBytes ?? 1_500_000;      // ~1.5 MB на картинку — безопасно для Netlify
  const prefer   = opts.mime     ?? 'image/jpeg';   // можно сменить на 'image/webp'
  let quality    = opts.quality  ?? 0.85;

  // Не картинка — читаем как есть
  if (!blob.type.startsWith('image/')) return readAsDataURL(blob);

  // 1) Декодируем и масштабируем
  const bmp = await createImageBitmap(blob).catch(() => null);
  if (!bmp) return readAsDataURL(blob); // не смогли — вернём «как есть»

  const srcW = bmp.width, srcH = bmp.height;
  const k = Math.min(1, maxSide / Math.max(srcW, srcH));
  const W = Math.max(1, Math.round(srcW * k));
  const H = Math.max(1, Math.round(srcH * k));

  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  // JPEG без альфы — заливаем фон белым, чтобы прозрачность не стала чёрной
  if (prefer === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); }
  ctx.drawImage(bmp, 0, 0, W, H);
  bmp.close?.();

  // 2) Кодируем и постепенно уменьшаем качество, пока не уложимся в лимит
  let dataUrl = canvas.toDataURL(prefer, quality);
  let guard = 8;
  const toBytes = (u: string) => Math.floor(u.length * 0.75); // грубая оценка base64→байты

  while (toBytes(dataUrl) > maxBytes && guard-- > 0) {
    quality = Math.max(0.35, quality - 0.15);
    dataUrl = canvas.toDataURL(prefer, quality);
  }

  // 3) Если всё ещё крупно — дополнительно уменьшим геометрию и перекодируем разок
  if (toBytes(dataUrl) > maxBytes) {
    const shrink = Math.min(1, maxSide / 1024); // ещё шаг к ~1024px
    const W2 = Math.max(1, Math.round(W * shrink));
    const H2 = Math.max(1, Math.round(H * shrink));
    if (W2 !== W || H2 !== H) {
      canvas.width = W2; canvas.height = H2;
      if (prefer === 'image/jpeg') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W2, H2); }
      // перерисуем уже уменьшенную картинку
      ctx.drawImage(ctx.canvas, 0, 0, W2, H2);
      dataUrl = canvas.toDataURL(prefer, quality);
    }
  }

  return dataUrl;
}
