export type SharedBoardName = 'moodboard' | 'styleboard';
export type SharedTile = { kind: 'image' | 'video' | 'site'; url: string | null; x: number; y: number; w: number; h: number; approved: boolean };
export type SharedBoard = { width: number; height: number; items: SharedTile[] };
export type ProjectShareSnapshot = { name: string; workspaces: { name: string; boards: Record<SharedBoardName, SharedBoard> }[] };
type TileSource = { kind: SharedTile['kind']; url: string; gx: number; gy: number; gw: number; gh: number; approved?: boolean };
type BoardSource = { width: number; height: number; items: readonly TileSource[] };
export type ShareWorkspaceSource = { name: string; boards: Record<SharedBoardName, BoardSource> };
export type ProjectShareRecord = { readKey: string; revokeKey: string; expiresAt: string };
export const SHARE_DAYS = 7;
export const SHARE_API = '/.netlify/functions/project-share';
export const SHARE_BOARDS: readonly SharedBoardName[] = ['moodboard', 'styleboard'];
const READ_KEY = /^r_[A-Za-z0-9_-]{43}$/;
const REVOKE_KEY = /^a_[A-Za-z0-9_-]{43}$/;
const MAX_TILES = 1200, MAX_WORKSPACES = 32, MAX_BYTES = 256 * 1024;
type ShareCode = 'missing' | 'unavailable' | 'rate' | 'limit' | 'invalid';
export class ProjectShareError extends Error {
  code: ShareCode;
  constructor(code: ShareCode) { super(code); this.code = code; }
}
const invalid = () => { throw new ProjectShareError('invalid'); };
const tooLarge = () => { throw new ProjectShareError('limit'); };
const name = (value: string) => {
  if (typeof value !== 'string' || !value.trim() || value.length > 80) return invalid();
  return value;
};
const extent = (n: number) => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 65536 ? n : invalid();
const point = (n: number) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 131072 ? n : invalid();

export function publicShareMediaUrl(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 4096 || /[\s\\]/u.test(input)) return null;
  try {
    const url = new URL(input);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash
      || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(host)
      || /\.(?:localhost|local|internal|lan|home|localdomain|test|invalid|onion|arpa)$/i.test(host)) return null;
    const path = decodeURIComponent(url.pathname);
    if (/(?:^|\/)(?:private|signed|auth|credentials?|tokens?|access[-_]?token|api[-_]?key)(?:\/|$)/i.test(path)) return null;
    return url.href;
  } catch { return null; }
}

function normalizedTile(tile: SharedTile): SharedTile {
  if (!tile || (tile.kind !== 'image' && tile.kind !== 'video' && tile.kind !== 'site')) return invalid();
  return { kind: tile.kind, url: publicShareMediaUrl(tile.url), x: point(tile.x), y: point(tile.y),
    w: extent(tile.w), h: extent(tile.h), approved: tile.approved === true };
}
function normalizeSnapshot(snapshot: ProjectShareSnapshot): ProjectShareSnapshot {
  if (!snapshot || !Array.isArray(snapshot.workspaces) || !snapshot.workspaces.length) return invalid();
  if (snapshot.workspaces.length > MAX_WORKSPACES) return tooLarge();
  let total = 0;
  const board = (data: SharedBoard) => {
    if (!data || !Array.isArray(data.items)) return invalid();
    total += data.items.length;
    if (total > MAX_TILES) return tooLarge();
    return { width: extent(data.width), height: extent(data.height), items: data.items.map(normalizedTile) };
  };
  return { name: name(snapshot.name), workspaces: snapshot.workspaces.map(workspace => {
    if (!workspace?.boards) return invalid();
    return { name: name(workspace.name), boards: { moodboard: board(workspace.boards.moodboard), styleboard: board(workspace.boards.styleboard) } };
  }) };
}

export function prepareProjectShare(projectName: string, workspaces: readonly ShareWorkspaceSource[], cell: number) {
  if (!Number.isFinite(cell) || cell <= 0) return invalid();
  if (workspaces.length > MAX_WORKSPACES) return tooLarge();
  let total = 0;
  const board = (value: BoardSource): SharedBoard => {
    total += value.items.length;
    if (total > MAX_TILES) return tooLarge();
    return { width: value.width, height: value.height, items: value.items.map(item => ({
      kind: item.kind, url: item.url, x: item.gx * cell, y: item.gy * cell, w: item.gw * cell, h: item.gh * cell, approved: item.approved === true,
    })) };
  };
  const snapshot = normalizeSnapshot({ name: projectName, workspaces: workspaces.map(workspace => ({
    name: workspace.name, boards: { moodboard: board(workspace.boards.moodboard), styleboard: board(workspace.boards.styleboard) },
  })) });
  if (new TextEncoder().encode(JSON.stringify(snapshot)).length > MAX_BYTES) return tooLarge();
  const unavailable = snapshot.workspaces.reduce((sum, workspace) => sum + SHARE_BOARDS.reduce(
    (n, boardName) => n + workspace.boards[boardName].items.filter(tile => tile.url === null).length, 0), 0);
  return { snapshot, unavailable, total };
}

// undefined means editor route; null means a malformed share route. Never load the editor as a fallback for the latter.
export function readProjectShareRoute(hash: string): string | null | undefined {
  if (!hash.startsWith('#project=')) return undefined;
  const key = hash.slice('#project='.length);
  return READ_KEY.test(key) ? key : null;
}
export function projectShareUrl(href: string, key: string) {
  if (!READ_KEY.test(key)) return invalid();
  const url = new URL(href);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = 'project=' + key;
  return url.href;
}
function record(value: ProjectShareRecord): ProjectShareRecord {
  if (!value || !READ_KEY.test(value.readKey) || !REVOKE_KEY.test(value.revokeKey)
    || typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) return invalid();
  return { readKey: value.readKey, revokeKey: value.revokeKey, expiresAt: value.expiresAt };
}
const storageKey = (id: string) => 'sb:share:v1:' + id;
export function getProjectShareRecord(storage: Pick<Storage, 'getItem'>, id: string, now = Date.now()) {
  try {
    const current = record(JSON.parse(storage.getItem(storageKey(id)) ?? 'null'));
    return Date.parse(current.expiresAt) > now ? current : null;
  } catch { return null; }
}
export function saveProjectShareRecord(storage: Pick<Storage, 'setItem'>, id: string, value: ProjectShareRecord) {
  try { storage.setItem(storageKey(id), JSON.stringify(record(value))); return true; } catch { return false; }
}
export function removeProjectShareRecord(storage: Pick<Storage, 'removeItem'>, id: string) {
  try { storage.removeItem(storageKey(id)); } catch { /* Already revoked on the service. */ }
}

async function shareFetch(init: RequestInit, fetcher: typeof fetch) {
  try { return await fetcher(SHARE_API, { ...init, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' }); }
  catch (error) {
    if (init.signal?.aborted) throw error;
    throw new ProjectShareError('unavailable');
  }
}
async function jsonResult(response: Response) {
  if (!response.ok) {
    const status = response.status;
    throw new ProjectShareError(status === 404 ? 'missing' : status === 429 ? 'rate'
      : status === 413 ? 'limit' : status === 400 || status === 422 ? 'invalid' : 'unavailable');
  }
  if (!response.headers.get('content-type')?.includes('application/json')) throw new ProjectShareError('unavailable');
  try { return await response.json(); } catch { throw new ProjectShareError('unavailable'); }
}
export async function publishProjectShare(snapshot: ProjectShareSnapshot, fetcher: typeof fetch = fetch) {
  const clean = normalizeSnapshot(snapshot);
  const body = JSON.stringify(clean);
  if (new TextEncoder().encode(body).length > MAX_BYTES) return tooLarge();
  const response = await shareFetch({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, fetcher);
  // A development SPA fallback can return HTML; never treat it as a created link.
  return record(await jsonResult(response));
}
export async function loadProjectShare(readKey: string, signal?: AbortSignal, fetcher: typeof fetch = fetch) {
  if (!READ_KEY.test(readKey)) throw new ProjectShareError('missing');
  const response = await shareFetch({ method: 'GET', headers: { Authorization: 'Bearer ' + readKey }, signal }, fetcher);
  const value = await jsonResult(response);
  if (typeof value?.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) return invalid();
  return { snapshot: normalizeSnapshot(value.snapshot), expiresAt: value.expiresAt as string };
}
export async function revokeProjectShare(revokeKey: string, fetcher: typeof fetch = fetch) {
  if (!REVOKE_KEY.test(revokeKey)) return invalid();
  const response = await shareFetch({ method: 'DELETE', headers: { Authorization: 'Bearer ' + revokeKey } }, fetcher);
  if (response.status !== 204 && response.status !== 404) await jsonResult(response);
}
