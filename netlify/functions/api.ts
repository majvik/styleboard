// netlify/functions/api.ts
import type { Handler } from '@netlify/functions';
import { handleStyleboardAi } from '../lib/styleboard-ai.ts';

// AWS SDK signs browser uploads to Cloudflare R2.
import { S3Client, PutObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID || '';
const CF_API_TOKEN = process.env.CLOUDFLARE_API_TOKEN || '';
const D1_DATABASE_ID = process.env.D1_DATABASE_ID || '';

// Cloudflare R2 configuration
const R2_ENDPOINT = process.env.R2_ENDPOINT || (CF_ACCOUNT_ID ? `https://${CF_ACCOUNT_ID}.r2.cloudflarestorage.com` : '');
const R2_ACCESS_KEY = process.env.R2_ACCESS_KEY_ID || '';
const R2_SECRET_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
const R2_BUCKET = process.env.R2_BUCKET || '';
const R2_PUBLIC_URL = process.env.R2_PUBLIC_URL || '';
const R2_REGION = process.env.R2_REGION || 'auto';

// R2 uses the S3 API with path-style bucket addressing.
const s3 = new S3Client({
  region: R2_REGION,
  credentials: { accessKeyId: R2_ACCESS_KEY || 'unconfigured', secretAccessKey: R2_SECRET_KEY || 'unconfigured' },
  endpoint: R2_ENDPOINT || undefined,
  forcePathStyle: true,
});

async function d1Query(sql: string, params: unknown[] = []) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN || !D1_DATABASE_ID) throw new Error('Cloudflare D1 is not configured');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  const result = await response.json() as { success?: boolean; errors?: Array<{ message?: string }>; result?: Array<{ results?: any[] }> };
  if (!response.ok || !result.success) throw new Error(result.errors?.[0]?.message || `D1 request failed (${response.status})`);
  return result.result?.[0]?.results || [];
}
async function d1Batch(batch: Array<{ sql: string; params?: unknown[] }>) {
  if (!CF_ACCOUNT_ID || !CF_API_TOKEN || !D1_DATABASE_ID) throw new Error('Cloudflare D1 is not configured');
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${D1_DATABASE_ID}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${CF_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ batch }),
  });
  const result = await response.json() as { success?: boolean; errors?: Array<{ message?: string }>; result?: Array<{ success?: boolean; results?: any[]; meta?: { changes?: number } }> };
  if (!response.ok || !result.success || result.result?.some(statement => statement.success === false)) throw new Error(result.errors?.[0]?.message || `D1 batch failed (${response.status})`);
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
  }), cors());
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

function cryptoRandom() {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `id_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

export const handler: Handler = async (event) => {
  const url = new URL(event.rawUrl);
  const op = url.searchParams.get('op') || 'list';
  if (op.startsWith('design-')) {
    return handleStyleboardAi(op, event, {
      env: process.env, db: CF_ACCOUNT_ID && CF_API_TOKEN && D1_DATABASE_ID ? d1Query : undefined,
    });
  }


  // CORS
  if (event.httpMethod === 'OPTIONS') {
    return ok(200, '', { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-pass', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' });
  }

  try {
    if (op === 'setup-status') {
      const d1Configured = !!(CF_ACCOUNT_ID && CF_API_TOKEN && D1_DATABASE_ID);
      const r2Configured = !!(R2_ENDPOINT && R2_ACCESS_KEY && R2_SECRET_KEY && R2_BUCKET && R2_PUBLIC_URL);
      const writePasswordConfigured = !!process.env.WRITE_PASSWORD;
      return ok(200, JSON.stringify({
        d1Configured,
        r2Configured,
        writePasswordConfigured,
        ready: d1Configured && r2Configured && writePasswordConfigured,
        artboardMetadataVersion: ARTBOARD_METADATA_VERSION,
      }), cors());
    }
    if (op === 'verify-setup') {
      const d1Configured = !!(CF_ACCOUNT_ID && CF_API_TOKEN && D1_DATABASE_ID);
      const r2Configured = !!(R2_ENDPOINT && R2_ACCESS_KEY && R2_SECRET_KEY && R2_BUCKET && R2_PUBLIC_URL);
      const checks = await Promise.allSettled([
        d1Configured ? d1Query('SELECT 1 AS ok') : Promise.reject(new Error('not configured')),
        r2Configured ? s3.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, MaxKeys: 1 })) : Promise.reject(new Error('not configured')),
      ]);
      return ok(200, JSON.stringify({
        d1Reachable: checks[0].status === 'fulfilled',
        r2Reachable: checks[1].status === 'fulfilled',
        writePasswordConfigured: !!process.env.WRITE_PASSWORD,
      }), cors());
    }
    const savesArtboard = op === 'save-artboard';
    const mutating = op === 'clear' || op === 'save' || savesArtboard || op === 'sign-upload';
    if (mutating && event.httpMethod !== 'POST') return err(405, 'POST required');
    let body: any = {};
    if (mutating && event.body) {
      try { body = JSON.parse(event.body); }
      catch { return err(400, 'Invalid JSON body'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return err(400, 'Invalid JSON body');
    }
    const authorized = () => !!process.env.WRITE_PASSWORD &&
      (pickHeader(event.headers as any, 'x-pass') || body.pass || '') === process.env.WRITE_PASSWORD;
    // ─────────────────────────────────────────────────────────────
    // 1) ПОДПИСЬ ЗАГРУЗКИ В S3 (Supabase Storage S3-совместимый)
    // ─────────────────────────────────────────────────────────────
    if (op === 'sign-upload') {
      if (!authorized()) {
        return { statusCode: 401, headers: { ...cors(), 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'unauthorized' }) };
      }

      // Проверяем, что S3 переменные определены
      if (!R2_ENDPOINT || !R2_ACCESS_KEY || !R2_SECRET_KEY || !R2_BUCKET || !R2_PUBLIC_URL) {
        return { statusCode: 503, headers: { ...cors(), 'Content-Type': 'application/json' }, body: JSON.stringify({ error: 'Cloudflare R2 is not configured' }) };
      }

      const board: BoardKey = body.board === 'styleboard' ? 'styleboard' : 'moodboard';
      const id: string = body.id || cryptoRandom();
      const mime: string = typeof body.mime === 'string' && body.mime ? body.mime : 'application/octet-stream';
      if (!/^(image|video)\/[a-z0-9.+-]+$/i.test(mime)) return err(400, 'Only image and video uploads are supported');
      const subtype = mime.split('/')[1].toLowerCase();
      const ext = subtype === 'jpeg' ? 'jpg' : subtype === 'quicktime' ? 'mov' : subtype === 'x-msvideo' ? 'avi' : subtype === 'x-matroska' ? 'mkv' : subtype;
      const objectKey = `${board}/${id}.${ext}`;

      // Подписываем однократный PUT на 5 минут
      const cmd = new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: objectKey,
        ContentType: mime,
      });
      const signedUrl = await getSignedUrl(s3, cmd, { expiresIn: 60 * 5 });

      // Публичный URL (для чтения) через Supabase public endpoint:
      const publicUrl = `${R2_PUBLIC_URL.replace(/\/$/, '')}/${objectKey}`;

      return {
        statusCode: 200,
        headers: { ...cors(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ signedUrl, publicUrl, id, objectKey })
      };
    }

    // ─────────────────────────────────────────────────────────────
    // 2) CRUD в БД (как и раньше)
    // ─────────────────────────────────────────────────────────────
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
        return ok(200, JSON.stringify({ unchanged: true, revision, ...metadata }), { ...cors(), 'Cache-Control': 'no-store' });
      }
      const items = rows.filter((row: any) => row.id !== null).map(({ mediaZoom, mediaX, mediaY, artboardWidth: _width, artboardHeight: _height, ...item }: any) => ({
        ...item,
        ...(mediaZoom == null ? {} : { mediaView: { zoom: mediaZoom, x: mediaX, y: mediaY } }),
      }));
      return ok(200, JSON.stringify({ items, revision, ...metadata }), { ...cors(), 'Cache-Control': 'no-store' });
    }

    if (op === 'clear') {
      if (!authorized()) return err(401, 'Unauthorized');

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
      return ok(200, JSON.stringify({ ok: true }), cors());
    }

    if (op === 'save' || savesArtboard) {
      if (!authorized()) return err(401, 'Unauthorized');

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
      const validItems = items.every((it: any) => {
        if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !it.id.trim() || typeof it.url !== 'string') return false;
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
      if (!validItems) return err(400, 'Invalid item; save local media through R2 and use external HTTP(S) URLs');

      const widthCells = Math.floor((artboard?.width ?? LEGACY_ARTBOARD_LIMIT) / GRID);
      const heightCells = Math.floor((artboard?.height ?? LEGACY_ARTBOARD_LIMIT) / GRID);
      if (items.some((it: any) => it.gx > widthCells - it.gw || it.gy > heightCells - it.gh)) {
        return artboard ? err(400, 'An item is outside the saved artboard dimensions') : upgradeRequired();
      }

      // Keep every write, including metadata and the revision bump, in one
      // D1 batch. Each statement is a no-op on stale revision; old clients
      // are also blocked when the stored metadata marks a large artboard.
      const revision = body.baseRevision as number;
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

      await ensureD1Schema();
      const results = await d1Batch(batch);
      const revisionChanges = results[results.length - 1]?.meta?.changes;
      if (revisionChanges !== 1) {
        const latestRows = await d1Query('SELECT r.revision, a.width AS artboardWidth, a.height AS artboardHeight FROM sb_board_revisions r LEFT JOIN sb_board_artboards a ON a.board = r.board WHERE r.board = ?', [board]);
        const latestArtboard = readArtboard(latestRows[0]);
        if (!artboard && isLargeArtboard(latestArtboard)) return upgradeRequired();
        return ok(409, JSON.stringify({
          error: 'Board changed on the server; reload or explicitly replace with your version.',
          revision: Number(latestRows[0]?.revision ?? revision),
          artboardMetadataVersion: ARTBOARD_METADATA_VERSION,
          ...(latestArtboard ? { artboard: latestArtboard } : {}),
        }), cors());
      }
      return ok(200, JSON.stringify({
        ok: true, revision: revision + 1,
        ...(artboard ? { artboardMetadataVersion: ARTBOARD_METADATA_VERSION, artboard } : {}),
      }), cors());
    }

    return err(400, 'Unknown op');
  } catch (e) {
    return err(500, 'Internal: ' + (e as Error).message);
  }
};

function cors() {
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type, x-pass', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
}
function ok(status: number, body = '', headers: Record<string,string> = {}) { return { statusCode: status, headers: { 'Content-Type': 'application/json', ...headers }, body }; }
function err(status: number, msg: string) { return ok(status, JSON.stringify({ error: msg }), cors()); }
