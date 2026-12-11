// netlify/functions/api.ts
import type { Handler } from '@netlify/functions';
import { handleStyleboardAi } from '../lib/styleboard-ai.ts';

import { createHash, timingSafeEqual } from 'node:crypto';

const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const CF_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const D1_DATABASE_ID = process.env.D1_DATABASE_ID || '';
const d1Configured = !!(CF_ACCOUNT_ID && CF_API_TOKEN && D1_DATABASE_ID);
const BOARD_CARD_LIMIT = 100;
const MAX_LEGACY_BODY_BYTES = 1_000_000;

async function d1Query(sql: string, params: unknown[] = []) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN || !D1_DATABASE_ID) throw new Error('Cloudflare D1 is not configured');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
    headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  if (!response.ok) throw new Error('D1 query failed');
  const result = await response.json() as { success?: boolean; result?: Array<{ success?: boolean; results?: any[] }> };
  if (!result.success || !result.result?.[0] || result.result[0].success === false) throw new Error('D1 query failed');
  return result.result?.[0]?.results || [];
}
async function d1Batch(batch: Array<{ sql: string; params?: unknown[] }>) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN || !D1_DATABASE_ID) throw new Error('Cloudflare D1 is not configured');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(6000),
    headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch }),
  });
  if (!response.ok) throw new Error('D1 batch failed');
  const result = await response.json() as { success?: boolean; result?: Array<{ success?: boolean; results?: any[]; meta?: { changes?: number } }> };
  if (!result.success || result.result?.length !== batch.length || result.result.some(statement => statement.success === false)) throw new Error('D1 batch failed');
  return result.result || [];
}

const ENSURE_SCHEMA = `CREATE TABLE IF NOT EXISTS sb_items (
  id TEXT PRIMARY KEY,
  board TEXT NOT NULL CHECK (board IN ('moodboard', 'styleboard')),
  url TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'video', 'site')),
  gx INTEGER NOT NULL,
  gy INTEGER NOT NULL,
  gw INTEGER NOT NULL,
  gh INTEGER NOT NULL,
  approved INTEGER NOT NULL DEFAULT 0,
  natw REAL,
  nath REAL,
  natr REAL
);
CREATE INDEX IF NOT EXISTS sb_items_board_id ON sb_items(board, id);
CREATE TABLE IF NOT EXISTS sb_item_media_views (
  item_id TEXT PRIMARY KEY REFERENCES sb_items(id) ON DELETE CASCADE,
  zoom INTEGER NOT NULL,
  x REAL NOT NULL,
  y REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sb_board_revisions (
  board TEXT PRIMARY KEY CHECK (board IN ('moodboard', 'styleboard')),
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO sb_board_revisions (board, revision) VALUES ('moodboard', 0), ('styleboard', 0);
CREATE TABLE IF NOT EXISTS sb_board_artboards (
  board TEXT PRIMARY KEY CHECK (board IN ('moodboard', 'styleboard')) REFERENCES sb_board_revisions(board),
  width INTEGER NOT NULL CHECK (width BETWEEN 1000 AND 65536),
  height INTEGER NOT NULL CHECK (height BETWEEN 1000 AND 65536),
  CHECK ((board = 'moodboard' AND width * 9 = height * 16)
      OR (board = 'styleboard' AND width = height AND width >= 1920))
);`;
async function ensureD1Schema() { await d1Query(ENSURE_SCHEMA); }

type BoardKey = 'moodboard' | 'styleboard';
type Artboard = { width: number; height: number };
const ARTBOARD_METADATA_VERSION = 1;
const ARTBOARD_LIMIT = 65_536;
const LEGACY_ARTBOARD_LIMIT = 20_000;
// Persisted tile geometry is expressed in 16px cells on both boards.
const GRID = 16;

function validArtboard(board: BoardKey, value: any): value is Artboard {
  if (!value || typeof value !== 'object') return false;
  const { width, height } = value;
  if (![width, height].every(side => Number.isSafeInteger(side) && side >= 1_000 && side <= ARTBOARD_LIMIT)) return false;
  return board === 'moodboard'
    ? width * 9 === height * 16
    : width === height && width >= 1_920;
}

function readArtboard(row?: { artboardWidth?: number; artboardHeight?: number }): Artboard | undefined {
  return row?.artboardWidth != null && row.artboardHeight != null
    ? { width: Number(row.artboardWidth), height: Number(row.artboardHeight) }
    : undefined;
}

function isLargeArtboard(artboard?: Artboard) {
  return artboard !== undefined && Math.max(artboard.width, artboard.height) > LEGACY_ARTBOARD_LIMIT;
}

function upgradeRequired() {
  return ok(428, JSON.stringify({
    code: 'upgrade_required',
    error: 'Update the editor to save or clear a board larger than 20,000 px.',
  }));
}

// The D1 limit on any one bound string is 2 MB. Keeping JSON inputs at or below
// 512 kB leaves margin, with every chunk in the same transactional restore.
const JSON_CHUNK_LIMIT = 512_000;
function jsonChunks(rows: unknown[][]): string[] | null {
  const chunks: string[] = [];
  let packed: string[] = [], length = 2;
  for (const row of rows) {
    const encoded = JSON.stringify(row);
    const bytes = Buffer.byteLength(encoded);
    if (bytes + 2 > JSON_CHUNK_LIMIT) return null;
    if (length + bytes + (packed.length ? 1 : 0) > JSON_CHUNK_LIMIT) {
      chunks.push('[' + packed.join(',') + ']');
      packed = [];
      length = 2;
    }
    length += bytes + (packed.length ? 1 : 0);
    packed.push(encoded);
  }
  if (packed.length) chunks.push('[' + packed.join(',') + ']');
  return chunks;
}

function pickHeader(headers: Record<string,string|undefined>, name: string) {
  const n = name.toLowerCase();
  for (const [k,v] of Object.entries(headers || {})) if (k.toLowerCase() === n) return v;
  return undefined;
}

function legacyOrigin() {
  if (process.env.STYLEBOARD_LEGACY_CLOUD_ENABLED !== 'true' || !process.env.WRITE_PASSWORD) return;
  let url: URL;
  try { url = new URL(process.env.STYLEBOARD_LEGACY_CLOUD_ORIGIN || ''); } catch { return; }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return;
  const local = process.env.NETLIFY_DEV === 'true' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol === 'https:' || (local && url.protocol === 'http:')) return url.origin;
}
const passwordHash = (value: string) => createHash('sha256').update(value, 'utf8').digest();

export const handler: Handler = async (event) => {
  let url: URL;
  try { url = new URL(event.rawUrl); } catch { return err(400, 'Invalid request'); }
  const op = url.searchParams.get('op') || 'list';
  if (op.startsWith('design-')) {
    return handleStyleboardAi(op, event, { env: process.env, db: d1Configured ? d1Query : undefined });
  }

  // This is the original installation-wide pair of boards, not a multi-tenant
  // workspace service. Public deployments leave it disabled even with D1 set.
  const allowedOrigin = legacyOrigin();
  if (!allowedOrigin) return err(503, 'Legacy cloud is disabled on this site.', 'legacy_cloud_disabled');
  const method = event.httpMethod;
  const origin = pickHeader(event.headers, 'origin');
  const site = pickHeader(event.headers, 'sec-fetch-site');
  if (url.origin !== allowedOrigin || (origin !== undefined && origin !== allowedOrigin) ||
    (site !== undefined && site !== 'same-origin' && site !== 'none') || (method === 'POST' && origin !== allowedOrigin)) {
    return err(403, 'Request origin is not allowed.', 'origin_not_allowed');
  }
  for (const key of url.searchParams.keys()) {
    if (!['op', 'board', 'knownRevision'].includes(key) || url.searchParams.getAll(key).length !== 1) {
      return err(400, 'Unknown or duplicate request parameter.');
    }
  }
  const pass = pickHeader(event.headers, 'x-pass');
  if (!pass || Buffer.byteLength(pass) > 1024 || !timingSafeEqual(passwordHash(pass), passwordHash(process.env.WRITE_PASSWORD!))) {
    return err(401, 'Cloud authorization required.', 'unauthorized');
  }

  const savesArtboard = op === 'save-artboard';
  const saves = op === 'save' || savesArtboard;
  const mutating = op === 'clear' || saves || op === 'sign-upload';
  if (method !== (mutating ? 'POST' : 'GET')) return err(405, mutating ? 'POST required' : 'GET required');
  if (op === 'sign-upload') return err(503, 'Media uploads are disabled on legacy cloud.', 'legacy_upload_disabled');

  try {
    if (op === 'setup-status') {
      return ok(200, JSON.stringify({
        d1Configured, r2Configured: false, writePasswordConfigured: true, ready: d1Configured,
        mediaUploadsEnabled: false, artboardMetadataVersion: ARTBOARD_METADATA_VERSION,
      }));
    }
    if (op === 'verify-setup') {
      if (d1Configured) await d1Query('SELECT 1 AS ok');
      return ok(200, JSON.stringify({
        d1Reachable: d1Configured, r2Reachable: false, writePasswordConfigured: true, mediaUploadsEnabled: false,
      }));
    }
    if (!d1Configured) return err(503, 'Cloud board storage is unavailable.', 'cloud_unavailable');
    let body: any = {};
    if (saves) {
      if (pickHeader(event.headers, 'content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json' || event.isBase64Encoded) {
        return err(415, 'Use a JSON request body.');
      }
      if (!event.body) return err(400, 'Invalid JSON body');
      if (event.body.length > MAX_LEGACY_BODY_BYTES || Buffer.byteLength(event.body) > MAX_LEGACY_BODY_BYTES) {
        return err(413, 'Cloud save is too large.');
      }
      try { body = JSON.parse(event.body); } catch { return err(400, 'Invalid JSON body'); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || 'pass' in body || 'password' in body) return err(400, 'Invalid JSON body');
    }

    if (op === 'list') {
      const board = url.searchParams.get('board');
      if (!board) return err(400, 'board is required');

      if (board !== 'moodboard' && board !== 'styleboard') return err(400, 'invalid board');
      const knownRevisionParam = url.searchParams.get('knownRevision');
      const knownRevision = knownRevisionParam === null ? null : Number(knownRevisionParam);
      if (knownRevisionParam !== null && (!/^(0|[1-9]\d*)$/.test(knownRevisionParam) || !Number.isSafeInteger(knownRevision))) {
        return err(400, 'invalid knownRevision');
      }

      await ensureD1Schema();
      // Keep the revision and items in the same SQL snapshot. If the board is
      // unchanged, the gated LEFT JOIN only returns the revision row.
      const rows = await d1Query(`SELECT i.id, i.board, i.url, i.kind, i.gx, i.gy, i.gw, i.gh, i.approved, i.natw AS natW, i.nath AS natH, i.natr AS natR, r.revision AS revision, a.width AS artboardWidth, a.height AS artboardHeight, v.zoom AS mediaZoom, v.x AS mediaX, v.y AS mediaY FROM sb_board_revisions r LEFT JOIN sb_items i ON i.board = CASE WHEN ? IS NULL OR r.revision <> ? THEN r.board ELSE NULL END LEFT JOIN sb_item_media_views v ON v.item_id = i.id LEFT JOIN sb_board_artboards a ON a.board = r.board WHERE r.board = ? ORDER BY i.id`, [knownRevision, knownRevision, board]);
      const revision = Number(rows[0]?.revision ?? 0);
      const artboard = readArtboard(rows[0]);
      const metadata = { artboardMetadataVersion: ARTBOARD_METADATA_VERSION, ...(artboard ? { artboard } : {}) };
      if (rows.length && knownRevision === revision) {
        return ok(200, JSON.stringify({ unchanged: true, revision, ...metadata }));
      }
      const items = rows.filter((row: any) => row.id !== null).map(({ mediaZoom, mediaX, mediaY, artboardWidth: _width, artboardHeight: _height, ...item }: any) => ({
        ...item,
        ...(mediaZoom == null ? {} : { mediaView: { zoom: mediaZoom, x: mediaX, y: mediaY } }),
      }));
      return ok(200, JSON.stringify({ items, revision, ...metadata }));
    }

    if (op === 'clear') {
      const board = url.searchParams.get('board'); // можно указать конкретный
      if (board && board !== 'moodboard' && board !== 'styleboard') return err(400, 'invalid board');
      await ensureD1Schema();
      // Legacy clear has no artboard contract. For a clear-all request, a
      // protected board blocks both deletes and both revision bumps.
      const guard = 'NOT EXISTS (SELECT 1 FROM sb_board_artboards WHERE (width > 20000 OR height > 20000)' + (board ? ' AND board = ?)' : ')');
      const target = board ? 'board = ? AND ' : '';
      const params = board ? [board, board] : [];
      const results = await d1Batch([
        { sql: 'DELETE FROM sb_items WHERE ' + target + guard, params },
        { sql: "UPDATE sb_board_revisions SET revision = revision + 1 WHERE board IN ('moodboard', 'styleboard') AND " + target + guard, params },
      ]);
      if (results[results.length - 1]?.meta?.changes !== (board ? 1 : 2)) return upgradeRequired();
      return ok(200, JSON.stringify({ ok: true }));
    }

    if (saves) {
      const { board, items } = body;
      if (!board) return err(400, 'board is required');
      if (board !== 'moodboard' && board !== 'styleboard') return err(400, 'invalid board');
      if (!Array.isArray(items)) return err(400, 'items must be an array');
      if (!Number.isSafeInteger(body.baseRevision) || body.baseRevision < 0) return err(428, 'baseRevision required; reload the board before saving');
      let artboard: Artboard | undefined;
      if (savesArtboard) {
        if (body.artboardMetadataVersion !== ARTBOARD_METADATA_VERSION) return upgradeRequired();
        if (!validArtboard(board, body.artboard)) return err(400, 'Invalid artboard dimensions');
        artboard = { width: body.artboard.width, height: body.artboard.height };
      }
      const submittedIDs = new Set<string>();
      const validItems = items.every((it: any) => {
        if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !it.id.trim()
          || submittedIDs.has(it.id) || typeof it.url !== 'string') return false;
        submittedIDs.add(it.id);
        if (!['image', 'video', 'site'].includes(it.kind)) return false;
        if (it.mediaView !== undefined) {
          const view = it.mediaView;
          if (!view || !Number.isInteger(view.zoom) || view.zoom < 50 || view.zoom > 300 ||
              ![view.x, view.y].every(value => Number.isFinite(value) && Math.abs(value) <= 100)) return false;
        }
        if (![it.gx, it.gy, it.gw, it.gh].every(Number.isSafeInteger) || it.gx < 0 || it.gy < 0 || it.gw < 1 || it.gh < 1) return false;
        try {
          const parsed = new URL(it.url);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      });
      if (!validItems) return err(400, 'Invalid item. Keep local-only media on this device or use an external HTTP(S) reference.');

      const widthCells = Math.floor((artboard?.width ?? LEGACY_ARTBOARD_LIMIT) / GRID);
      const heightCells = Math.floor((artboard?.height ?? LEGACY_ARTBOARD_LIMIT) / GRID);
      if (items.some((it: any) => it.gx > widthCells - it.gw || it.gy > heightCells - it.gh)) {
        return artboard ? err(400, 'An item is outside the saved artboard dimensions') : upgradeRequired();
      }

      // Keep every write, including metadata and the revision bump, in one
      // D1 batch. Each statement is a no-op on stale revision; old clients
      // are also blocked when the stored metadata marks a large artboard.
      const revision = body.baseRevision as number;
      await ensureD1Schema();
      if (items.length > BOARD_CARD_LIMIT) {
        // Grandfather an oversized board without trimming it. The SELECT reads
        // IDs and revision in one snapshot; the batch CAS below rejects any
        // interleaving write before it can delete or insert a row.
        const existing = await d1Query(
          'SELECT i.id, r.revision, a.width AS artboardWidth, a.height AS artboardHeight FROM sb_board_revisions r LEFT JOIN sb_items i ON i.board = r.board LEFT JOIN sb_board_artboards a ON a.board = r.board WHERE r.board = ?',
          [board],
        );
        const latestRevision = Number(existing[0]?.revision ?? 0);
        const latestArtboard = readArtboard(existing[0]);
        if (!artboard && isLargeArtboard(latestArtboard)) return upgradeRequired();
        if (latestRevision !== revision) return conflict(latestRevision, latestArtboard);
        const existingIDs = new Set(existing.map(row => row.id).filter(id => typeof id === 'string'));
        if (existingIDs.size <= BOARD_CARD_LIMIT || [...submittedIDs].some(id => !existingIDs.has(id))) {
          return err(413, 'This board can keep its existing cards, but cannot add cards beyond 100.', 'board_card_limit');
        }
      }
      const guard = 'EXISTS (SELECT 1 FROM sb_board_revisions r WHERE r.board = ? AND r.revision = ? AND (? = 1 OR NOT EXISTS (SELECT 1 FROM sb_board_artboards a WHERE a.board = r.board AND (a.width > 20000 OR a.height > 20000))))';
      const guardParams = [board, revision, artboard ? 1 : 0];
      const batch: Array<{ sql: string; params: unknown[] }> = [
        { sql: 'DELETE FROM sb_items WHERE board = ? AND ' + guard, params: [board, ...guardParams] },
      ];
      if (artboard) {
        // Bulk prepared inputs bound total statement count, even for thousands
        // of items. Bind every value; do not build SQL from client data.
        const itemsJson = jsonChunks(items.map((it: any) => [
          it.id, it.url, it.kind, it.gx, it.gy, it.gw, it.gh, it.approved ? 1 : 0, it.natW ?? null, it.natH ?? null, it.natR ?? null,
        ]));
        const viewsJson = jsonChunks(items.filter((it: any) => it.mediaView).map((it: any) => [it.id, it.mediaView.zoom, it.mediaView.x, it.mediaView.y]));
        if (!itemsJson || !viewsJson) return err(413, 'An item exceeds the cloud save size limit');
        for (const json of itemsJson) {
          batch.push({
            sql: "INSERT INTO sb_items (board, id, url, kind, gx, gy, gw, gh, approved, natw, nath, natr) SELECT ?, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]'), json_extract(j.value, '$[4]'), json_extract(j.value, '$[5]'), json_extract(j.value, '$[6]'), json_extract(j.value, '$[7]'), json_extract(j.value, '$[8]'), json_extract(j.value, '$[9]'), json_extract(j.value, '$[10]') FROM json_each(?) j WHERE " + guard,
            params: [board, json, ...guardParams],
          });
        }
        for (const json of viewsJson) {
          batch.push({
            sql: "INSERT INTO sb_item_media_views (item_id, zoom, x, y) SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), json_extract(j.value, '$[3]') FROM json_each(?) j WHERE " + guard,
            params: [json, ...guardParams],
          });
        }
        batch.push({
          sql: 'INSERT INTO sb_board_artboards (board, width, height) SELECT ?, ?, ? WHERE ' + guard + ' ON CONFLICT(board) DO UPDATE SET width = excluded.width, height = excluded.height',
          params: [board, artboard.width, artboard.height, ...guardParams],
        });
      } else {
        for (const it of items) {
          batch.push({
            sql: 'INSERT INTO sb_items (id, board, url, kind, gx, gy, gw, gh, approved, natw, nath, natr) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ' + guard,
            params: [it.id, board, it.url, it.kind, it.gx, it.gy, it.gw, it.gh, it.approved ? 1 : 0, it.natW ?? null, it.natH ?? null, it.natR ?? null, ...guardParams],
          });
          if (it.mediaView) batch.push({
            sql: 'INSERT INTO sb_item_media_views (item_id, zoom, x, y) SELECT ?, ?, ?, ? WHERE ' + guard,
            params: [it.id, it.mediaView.zoom, it.mediaView.x, it.mediaView.y, ...guardParams],
          });
        }
      }
      batch.push({ sql: 'UPDATE sb_board_revisions SET revision = revision + 1 WHERE board = ? AND ' + guard, params: [board, ...guardParams] });

      const results = await d1Batch(batch);
      const revisionChanges = results[results.length - 1]?.meta?.changes;
      if (revisionChanges !== 1) {
        const latestRows = await d1Query('SELECT r.revision, a.width AS artboardWidth, a.height AS artboardHeight FROM sb_board_revisions r LEFT JOIN sb_board_artboards a ON a.board = r.board WHERE r.board = ?', [board]);
        const latestArtboard = readArtboard(latestRows[0]);
        if (!artboard && isLargeArtboard(latestArtboard)) return upgradeRequired();
        return conflict(Number(latestRows[0]?.revision ?? revision), latestArtboard);
      }
      return ok(200, JSON.stringify({
        ok: true, revision: revision + 1,
        ...(artboard ? { artboardMetadataVersion: ARTBOARD_METADATA_VERSION, artboard } : {}),
      }));
    }

    return err(400, 'Unknown op');
  } catch {
    return err(503, 'Cloud board storage is unavailable.', 'cloud_unavailable');
  }
};

function conflict(revision: number, artboard?: Artboard) {
  return ok(409, JSON.stringify({
    error: 'Board changed on the server; reload or explicitly replace with your version.',
    revision, artboardMetadataVersion: ARTBOARD_METADATA_VERSION, ...(artboard ? { artboard } : {}),
  }));
}
function ok(status: number, body: string) {
  return { statusCode: status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store, max-age=0',
    'Netlify-CDN-Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  }, body };
}
function err(status: number, error: string, code?: string) {
  return ok(status, JSON.stringify({ error, ...(code ? { code } : {}) }));
}
