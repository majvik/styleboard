import { UNAVAILABLE_PROJECT_MEDIA,playbackFields } from './hosted-workspace.ts';
import { makeExportZip } from './export-zip';
import { validCanvasSize, type CanvasBoard, type CanvasSize } from './editor-artboard';
import {
  PROJECT_TOMBSTONE_PREFIX, WORKSPACE_VIEW_KEY, readProjectCatalogForWrite,
  newProjectId, newWorkspaceId, projectStorageKey, type ProjectCatalog, type WorkspaceView,
} from './projects';

const MiB = 1024 * 1024;
export const PROJECT_BACKUP_SUFFIX = '.styleboard.zip';
export const PROJECT_BACKUP_LIMITS = {
  fileBytes: 96 * MiB,
  mediaBytes: 384 * MiB,
  manifestBytes: 8 * MiB,
  workspaces: 250,
  cards: 25_000,
  assets: 20_000,
} as const;
const manifestPath = 'styleboard-project.json';
const boardNames = ['moodboard', 'styleboard'] as const;
const assetName = /^a[0-9]{6}$/;
const storedRef = /^backup-media:(a[0-9]{6})$/;
const idbRef = /^idb:\/\/[a-z0-9-]{1,128}$/i;
const localDataRef = /^data:(?:image|video)\/[a-z0-9.+-]+[;,]/i;
const objectRef = /^blob:[^\u0000-\u0020\\]+$/;
const maxBackupBytes = PROJECT_BACKUP_LIMITS.mediaBytes + PROJECT_BACKUP_LIMITS.manifestBytes + 4 * MiB;

export type BackupTile = {
  id: string; url: string; kind: 'image' | 'video' | 'site';
  gx: number; gy: number; gw: number; gh: number; approved: boolean;
  natW?: number; natH?: number; natR?: number;
  mediaView?: { zoom: number; x: number; y: number }; board?: CanvasBoard;
  playback?: ReturnType<typeof playbackFields>;
};
type WorkspaceSource = {
  id: string; name: string; pinned: boolean; archived: boolean; editedAt: number | null; openedAt?: number;
  view: WorkspaceView;
  boards: Record<CanvasBoard, { canvas: CanvasSize; items: readonly BackupTile[] }>;
};
export type BackupProjectInput = { name: string; pinned: boolean; workspaces: readonly WorkspaceSource[] };
type AssetRecord = { id: string; type: string; bytes: number };
type Manifest = {
  format: 'styleboard-project'; version: 1;
  project: BackupProjectInput; assets: AssetRecord[];
};
export type ParsedProjectBackup = {
  project: BackupProjectInput;
  assets: ReadonlyMap<string, Blob>;
  externalReferences: number;
  possiblyExpiringReferences: number;
  unavailableMedia: number;
  localAssets: number;
};
export type ProjectBackupErrorCode = 'invalid' | 'limit' | 'missing-media' | 'storage' | 'changed';
export class ProjectBackupError extends Error {
  constructor(public readonly code: ProjectBackupErrorCode, message: string) { super(message); }
}
const invalid = (message = 'This is not a valid Styleboard project backup.') => { throw new ProjectBackupError('invalid', message); };
const tooLarge = () => { throw new ProjectBackupError('limit', 'Project backup exceeds the size or item limit. Nothing was imported or downloaded.'); };
const storageError = () => { throw new ProjectBackupError('storage', 'This browser could not store the full project. No new project was created.'); };
const changed = () => { throw new ProjectBackupError('changed', 'The project list changed in another tab. Open the backup again to retry.'); };

function record(value: unknown): Record<string, unknown> {
  if (!value || Array.isArray(value) || typeof value !== 'object') return invalid();
  return value as Record<string, unknown>;
}
function bounded(value: unknown, min: number, max: number, integer = true) {
  if (typeof value !== 'number' || !(integer ? Number.isSafeInteger(value) : Number.isFinite(value)) || value < min || value > max) return invalid();
  return value;
}
function bool(value: unknown) {
  if (typeof value !== 'boolean') return invalid();
  return value;
}
function label(value: unknown) {
  if (typeof value !== 'string' || value.length > 80 || !value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return invalid();
  return value;
}
function identifier(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z0-9_.:-]{1,128}$/i.test(value)) return invalid();
  return value;
}
function timestamp(value: unknown) {
  return bounded(value, 1, 8_640_000_000_000_000);
}
function mediaType(value: unknown, kind?: BackupTile['kind']) {
  if (typeof value !== 'string' || !/^(?:image|video)\/[a-z0-9][a-z0-9.+-]{0,61}$/.test(value)
    || (kind && !value.startsWith(kind + '/'))) return invalid('An attached original has an unsupported media type.');
  return value;
}
function isLocalSource(url: string) {
  return idbRef.test(url) || localDataRef.test(url) || objectRef.test(url);
}
function webReference(url: string) {
  if (url.length > 16_384 || !/^https?:\/\//i.test(url) || /[\s\\\u0000-\u001f\u007f]/.test(url)) return invalid('A card has an unsupported URL.');
  try {
    const parsed = new URL(url);
    if (!parsed.hostname || parsed.username || parsed.password) return invalid('A card URL contains embedded credentials or is invalid.');
    return parsed;
  } catch (error) {
    if (error instanceof ProjectBackupError) throw error;
    return invalid('A card has an unsupported URL.');
  }
}
function normalizeView(value: unknown): WorkspaceView {
  const view = record(value);
  if (view.board !== 'moodboard' && view.board !== 'styleboard') return invalid();
  const raw = record(view.cameras);
  const cameras: WorkspaceView['cameras'] = {};
  for (const board of boardNames) {
    if (raw[board] === undefined) continue;
    const c = record(raw[board]);
    cameras[board] = { scale: bounded(c.scale, .00001, 10, false), tx: bounded(c.tx, -1e9, 1e9, false), ty: bounded(c.ty, -1e9, 1e9, false) };
  }
  return { board: view.board, cameras };
}
type ReferenceCheck = (url: string, kind: BackupTile['kind']) => void;
function normalizeProject(value: unknown, validateRef: ReferenceCheck): BackupProjectInput {
  const p = record(value);
  if (!Array.isArray(p.workspaces)) return invalid();
  if (p.workspaces.length > PROJECT_BACKUP_LIMITS.workspaces) return tooLarge();
  let total = 0;
  const ids = new Set<string>();
  const workspaces = p.workspaces.map(source => {
    const w = record(source), id = identifier(w.id);
    if (ids.has(id)) return invalid();
    ids.add(id);
    const rawBoards = record(w.boards);
    const readBoard = (board: CanvasBoard) => {
      const current = record(rawBoards[board]), rawCanvas = record(current.canvas);
      const canvas = { w: bounded(rawCanvas.w, 1, 65536), h: bounded(rawCanvas.h, 1, 65536) };
      if (!validCanvasSize(board, canvas) || !Array.isArray(current.items)) return invalid();
      total += current.items.length;
      // The backup ceiling is separate from the editor's limit on adding new cards.
      if (total > PROJECT_BACKUP_LIMITS.cards) return tooLarge();
      const itemIds = new Set<string>();
      const items = current.items.map(raw => {
        const tile = record(raw), id = identifier(tile.id);
        if (itemIds.has(id)) return invalid('A board contains duplicate card IDs.');
        itemIds.add(id);
        const { kind, url } = tile;
        if ((kind !== 'image' && kind !== 'video' && kind !== 'site') || typeof url !== 'string') return invalid();
        validateRef(url, kind);
        // Keep valid historic geometry even when items extend beyond the saved artboard.
        const clean: BackupTile = { id, url, kind, board,
          gx: bounded(tile.gx, -8192, 8192), gy: bounded(tile.gy, -8192, 8192),
          gw: bounded(tile.gw, 1, 8192), gh: bounded(tile.gh, 1, 8192),
          approved: tile.approved === true || tile.approved === 1,
        };
        if (tile.approved !== undefined && ![true, false, 1, 0].includes(tile.approved as boolean | number)) return invalid();
        if (tile.natW !== undefined) clean.natW = bounded(tile.natW, 1, 1_000_000);
        if (tile.natH !== undefined) clean.natH = bounded(tile.natH, 1, 1_000_000);
        if (tile.natR !== undefined) clean.natR = bounded(tile.natR, 1e-6, 1e6, false);
        if (tile.mediaView !== undefined) {
          const view = record(tile.mediaView);
          clean.mediaView = { zoom: bounded(view.zoom, 50, 300), x: bounded(view.x, -100, 100, false), y: bounded(view.y, -100, 100, false) };
        }
        // External backups carry positions and autoplay, never owner frame capabilities.
        const playback = playbackFields(tile.playback);
        if (kind !== 'image' && playback) clean.playback = playback;
        return clean;
      });
      return { canvas, items };
    };
    return { id, name: label(w.name), pinned: bool(w.pinned), archived: bool(w.archived),
      editedAt: w.editedAt === null ? null : timestamp(w.editedAt),
      ...(w.openedAt === undefined ? {} : { openedAt: timestamp(w.openedAt) }),
      view: normalizeView(w.view), boards: { moodboard: readBoard('moodboard'), styleboard: readBoard('styleboard') },
    };
  });
  return { name: label(p.name), pinned: bool(p.pinned), workspaces };
}

function cards(project: BackupProjectInput) {
  return project.workspaces.flatMap(w => boardNames.flatMap(board => w.boards[board].items));
}
function externalStats(project: BackupProjectInput) {
  let externalReferences = 0, possiblyExpiringReferences = 0, unavailableMedia = 0;
  for (const tile of cards(project)) {
    if (storedRef.test(tile.url)) continue;
    if (tile.url === UNAVAILABLE_PROJECT_MEDIA) { unavailableMedia++; continue; }
    const url = webReference(tile.url);
    externalReferences++;
    if ([...url.searchParams.keys()].some(key => /token|expire|auth|signatur|^(?:sig|key)$|^x-(?:amz|goog)-/i.test(key))) possiblyExpiringReferences++;
  }
  return { externalReferences, possiblyExpiringReferences, unavailableMedia };
}
function bytesEntry(asset: AssetRecord) { return 'media/' + asset.id + '.bin'; }
async function readOriginal(fn: (url: string) => Promise<Blob | null | undefined>, url: string, budget: number) {
  let cancel: () => void = () => {};
  try {
    return await Promise.race([fn(url), new Promise<undefined>(resolve => {
      const timer = setTimeout(resolve, budget);
      cancel = () => clearTimeout(timer);
    })]);
  } catch { return undefined; }
  finally { cancel(); }
}

export async function createProjectBackup(source: BackupProjectInput,
  readLocalMedia: (url: string) => Promise<Blob | null | undefined>) {
  const project = normalizeProject(source, (url, kind) => {
    if (url === UNAVAILABLE_PROJECT_MEDIA) return;
    if (!isLocalSource(url)) { webReference(url); return; }
    if (kind === 'site') invalid('A site card cannot contain an attached media original.');
    if (url.length > 3 * PROJECT_BACKUP_LIMITS.fileBytes + 256) tooLarge();
  });
  const assets: AssetRecord[] = [];
  const files: { path: string; data: Blob }[] = [];
  const seen = new Map<string, AssetRecord>();
  const deadline = Date.now() + 90_000;
  let bytes = 0;
  for (const tile of cards(project)) {
    if (!isLocalSource(tile.url)) continue;
    let asset = seen.get(tile.url);
    if (!asset) {
      if (assets.length >= PROJECT_BACKUP_LIMITS.assets) return tooLarge();
      const budget = Math.min(12_000, deadline - Date.now());
      const blob = budget > 0 ? await readOriginal(readLocalMedia, tile.url, budget) : undefined;
      if (!(blob instanceof Blob) || !blob.size) {
        throw new ProjectBackupError('missing-media', 'An attached original is missing or could not be read. Restore it on the board before creating a full backup.');
      }
      bytes += blob.size;
      if (blob.size > PROJECT_BACKUP_LIMITS.fileBytes || bytes > PROJECT_BACKUP_LIMITS.mediaBytes) return tooLarge();
      asset = { id: 'a' + String(assets.length + 1).padStart(6, '0'), type: mediaType(blob.type, tile.kind), bytes: blob.size };
      seen.set(tile.url, asset);
      assets.push(asset);
      // The generic binary suffix avoids opening potentially active backups as web documents.
      files.push({ path: bytesEntry(asset), data: blob });
    }
    mediaType(asset.type, tile.kind);
    tile.url = 'backup-media:' + asset.id;
  }
  const manifest: Manifest = { format: 'styleboard-project', version: 1, project, assets };
  const entry = new Blob([JSON.stringify(manifest)], { type: 'application/json' });
  if (entry.size > PROJECT_BACKUP_LIMITS.manifestBytes) return tooLarge();
  const blob = await makeExportZip([{ path: manifestPath, data: entry }, ...files]);
  if (blob.size > maxBackupBytes) return tooLarge();
  return { blob, ...externalStats(project), localAssets: assets.length };
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ ((i & 1) ? 0xedb88320 : 0);
  return i >>> 0;
});
async function crc32(blob: Blob) {
  let crc = 0xffffffff;
  for (let offset = 0; offset < blob.size; offset += 256 * 1024) {
    for (const byte of new Uint8Array(await blob.slice(offset, offset + 256 * 1024).arrayBuffer())) {
      crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}
const decoder = new TextDecoder('utf-8', { fatal: true });
function zipPath(name: string) { return name === manifestPath || /^media\/a[0-9]{6}\.bin$/.test(name); }
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, i) => byte === b[i]);
async function part(file: Blob, start: number, end: number) {
  return new Uint8Array(await file.slice(start, end).arrayBuffer());
}
async function storedZip(file: Blob) {
  if (!(file instanceof Blob) || file.size < 22) return invalid();
  if (file.size > maxBackupBytes) return tooLarge();
  const end = new DataView((await part(file, file.size - 22, file.size)).buffer);
  const count = end.getUint16(10, true), centralBytes = end.getUint32(12, true), centralStart = end.getUint32(16, true);
  if (end.getUint32(0, true) !== 0x06054b50 || end.getUint32(4, true) !== 0 || end.getUint16(8, true) !== count
    || end.getUint16(20, true) !== 0 || !count || centralStart + centralBytes + 22 !== file.size) return invalid();
  if (count > PROJECT_BACKUP_LIMITS.assets + 1 || centralBytes > 2 * MiB) return tooLarge();
  const central = await part(file, centralStart, centralStart + centralBytes), cd = new DataView(central.buffer);
  const entries = new Map<string, Blob>();
  let cursor = 0, canonicalOffset = 0, mediaBytes = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > cd.byteLength || cd.getUint32(cursor, true) !== 0x02014b50) return invalid();
    const flags = cd.getUint16(cursor + 8, true), method = cd.getUint16(cursor + 10, true),
      crc = cd.getUint32(cursor + 16, true), size = cd.getUint32(cursor + 20, true),
      nameBytes = cd.getUint16(cursor + 28, true), local = cd.getUint32(cursor + 42, true);
    if ((flags !== 0 && flags !== 0x800) || method !== 0 || size !== cd.getUint32(cursor + 24, true)
      || cd.getUint32(cursor + 30, true) !== 0 || cd.getUint16(cursor + 34, true) !== 0
      || !nameBytes || nameBytes > 32 || cursor + 46 + nameBytes > cd.byteLength
      || local !== canonicalOffset || local + 30 + nameBytes + size > centralStart) return invalid();
    const centralName = central.subarray(cursor + 46, cursor + 46 + nameBytes);
    let name: string;
    try { name = decoder.decode(centralName); } catch { return invalid(); }
    if (!zipPath(name) || entries.has(name)) return invalid();
    if (name === manifestPath ? size > PROJECT_BACKUP_LIMITS.manifestBytes
      : size > PROJECT_BACKUP_LIMITS.fileBytes || (mediaBytes += size) > PROJECT_BACKUP_LIMITS.mediaBytes) return tooLarge();
    const head = await part(file, local, local + 30 + nameBytes);
    const lh = new DataView(head.buffer);
    if (lh.getUint32(0, true) !== 0x04034b50 || lh.getUint16(6, true) !== flags || lh.getUint16(8, true) !== 0
      || lh.getUint32(14, true) !== crc || lh.getUint32(18, true) !== size || lh.getUint32(22, true) !== size
      || lh.getUint16(26, true) !== nameBytes || lh.getUint16(28, true) !== 0
      || !sameBytes(head.subarray(30), centralName)) return invalid();
    const dataStart = local + 30 + nameBytes;
    const data = file.slice(dataStart, dataStart + size);
    if (await crc32(data) !== crc) return invalid('The project backup is damaged or incomplete.');
    entries.set(name, data);
    canonicalOffset = dataStart + size;
    cursor += 46 + nameBytes;
  }
  if (cursor !== centralBytes || canonicalOffset !== centralStart || !entries.has(manifestPath)) return invalid();
  return entries;
}

export async function readProjectBackup(file: Blob): Promise<ParsedProjectBackup> {
  const files = await storedZip(file);
  let raw: Record<string, unknown>;
  try { raw = record(JSON.parse(decoder.decode(await files.get(manifestPath)!.arrayBuffer()))); }
  catch { return invalid(); }
  if (raw.format !== 'styleboard-project' || raw.version !== 1 || !Array.isArray(raw.assets)) return invalid();
  if (raw.assets.length > PROJECT_BACKUP_LIMITS.assets) return tooLarge();
  const assets = new Map<string, Blob>();
  for (const value of raw.assets) {
    const source = record(value), id = identifier(source.id);
    const asset = { id, type: mediaType(source.type), bytes: bounded(source.bytes, 1, PROJECT_BACKUP_LIMITS.fileBytes) };
    const blob = files.get(bytesEntry(asset));
    if (!assetName.test(id) || assets.has(id) || !blob || blob.size !== asset.bytes) return invalid();
    assets.set(id, blob.slice(0, blob.size, asset.type));
  }
  if (files.size !== assets.size + 1) return invalid();
  const used = new Set<string>();
  const project = normalizeProject(raw.project, (url, kind) => {
    const ref = storedRef.exec(url);
    if (url === UNAVAILABLE_PROJECT_MEDIA) return;
    if (!ref) { webReference(url); return; }
    const asset = assets.get(ref[1]);
    if (!asset || kind === 'site') return invalid();
    mediaType(asset.type, kind);
    used.add(ref[1]);
  });
  if (assets.size !== used.size) return invalid();
  return { project, assets, ...externalStats(project), localAssets: assets.size };
}

type BackupRestoreOptions = {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Must compare the captured catalog state and publish synchronously, once. */
  commitCatalog: (priorSnapshot: string | null, next: ProjectCatalog) => boolean;
  /** Must stage originals atomically into fresh IDB IDs; a rejection must not leave partial writes. */
  stageMedia: (assets: ReadonlyMap<string, Blob>) => Promise<{ urls: Map<string, string>; rollback: () => Promise<void> }>;
};
export async function restoreProjectBackup(backup: ParsedProjectBackup, { storage, commitCatalog, stageMedia }: BackupRestoreOptions) {
  if (backup.assets.size > PROJECT_BACKUP_LIMITS.assets) return tooLarge();
  let totalBytes = 0;
  for (const [id, blob] of backup.assets) {
    if (!assetName.test(id) || !(blob instanceof Blob) || !blob.size) return invalid();
    totalBytes += blob.size;
    if (blob.size > PROJECT_BACKUP_LIMITS.fileBytes || totalBytes > PROJECT_BACKUP_LIMITS.mediaBytes) return tooLarge();
    mediaType(blob.type);
  }
  const expectedAssets = new Set<string>();
  const prepared = normalizeProject(backup.project, (url, kind) => {
    const ref = storedRef.exec(url);
    if (url === UNAVAILABLE_PROJECT_MEDIA) return;
    if (!ref) { webReference(url); return; }
    const blob = backup.assets.get(ref[1]);
    if (!(blob instanceof Blob) || !blob.size || kind === 'site') return invalid();
    mediaType(blob.type, kind);
    expectedAssets.add(ref[1]);
  });
  if (expectedAssets.size !== backup.assets.size) return invalid();
  const staged: { key: string; value: string }[] = [];
  const freshWorkspaceIds=new Set<string>();
  let publishing=false;
  let media: Awaited<ReturnType<BackupRestoreOptions['stageMedia']>> | undefined;
  try {
    // A corrupt or changed catalog must not consume time/quota staging large media.
    const starting=readProjectCatalogForWrite(storage);
    if (backup.assets.size) media = await stageMedia(backup.assets);
    const seenUrls = new Set<string>();
    for (const asset of backup.assets.keys()) {
      const replacement = media?.urls.get(asset);
      if (!replacement || !idbRef.test(replacement) || seenUrls.has(replacement)) return storageError();
      seenUrls.add(replacement);
    }
    if(!starting.matches())return changed();
    const prior=starting.catalog;
    const previous=starting.raw;
    const id = newProjectId();
    if (prior.projects.some(p => p.id === id)) return changed();
    const workspaces = prepared.workspaces.map(workspace => {
      const fresh = newWorkspaceId();
      if (prior.workspaces.some(w => w.id === fresh) || freshWorkspaceIds.has(fresh) || storage.getItem(PROJECT_TOMBSTONE_PREFIX + fresh)) return changed();
      freshWorkspaceIds.add(fresh);
      const stage = (key: string, data: unknown) => {
        const full = projectStorageKey(fresh, key), value = JSON.stringify(data);
        if (storage.getItem(full) !== null) return changed();
        staged.push({ key: full, value });
        storage.setItem(full, value);
      };
      for (const board of boardNames) {
        const data = workspace.boards[board];
        const items = data.items.map(tile => {
          const ref = storedRef.exec(tile.url);
          return { ...tile, id: newWorkspaceId().slice(2), url: ref ? media!.urls.get(ref[1])! : tile.url, board };
        });
        stage('styleboard:' + board, items);
        stage('sb:canvas:' + board, { version: 2, ...data.canvas });
      }
      stage(WORKSPACE_VIEW_KEY, workspace.view);
      return { id: fresh, projectId: id, name: workspace.name, pinned: workspace.pinned,
        archived: workspace.archived, editedAt: workspace.editedAt, ...(workspace.openedAt === undefined ? {} : { openedAt: workspace.openedAt }) };
    });
    const next = { ...prior, projects: [...prior.projects, { name: prepared.name, pinned: prepared.pinned, id }],
      workspaces: [...prior.workspaces, ...workspaces] };
    if(!starting.matches())return changed();
    publishing=true;
    if (!commitCatalog(previous, next)) return changed();
    return next;
  } catch (error) {
    if(publishing) {
      // A writer can throw after publishing, or a different tab can preserve
      // our new IDs in its own update. Never delete anything a catalog can see.
      let mayBeReferenced=true;
      try {
        const current=readProjectCatalogForWrite(storage).catalog;
        mayBeReferenced=current.workspaces.some(workspace=>freshWorkspaceIds.has(workspace.id));
      } catch { /* An unreadable catalog cannot establish safe rollback. */ }
      if(mayBeReferenced)throw new ProjectBackupError('changed','Restore was not confirmed. Check the project list before trying again; restored files were kept.');
    }
    for (const { key, value } of staged) {
      try { if (storage.getItem(key) === value) storage.removeItem(key); } catch { /* No catalog ever points to failed staging. */ }
    }
    try { await media?.rollback(); } catch { /* Unreferenced fresh blobs do not affect existing workspaces. */ }
    if (error instanceof ProjectBackupError) throw error;
    return storageError();
  }
}
