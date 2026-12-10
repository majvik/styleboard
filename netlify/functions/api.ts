// netlify/functions/api.ts
import type { Handler } from '@netlify/functions';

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
INSERT OR IGNORE INTO sb_board_revisions (board, revision) VALUES ('moodboard', 0), ('styleboard', 0);`;
async function ensureD1Schema() { await d1Query(ENSURE_SCHEMA); }

type BoardKey = 'moodboard' | 'styleboard';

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
    const mutating = op === 'clear' || op === 'save' || op === 'sign-upload';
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
      const rows = await d1Query(`SELECT i.id, i.board, i.url, i.kind, i.gx, i.gy, i.gw, i.gh, i.approved, i.natw AS natW, i.nath AS natH, i.natr AS natR, r.revision AS revision, v.zoom AS mediaZoom, v.x AS mediaX, v.y AS mediaY FROM sb_board_revisions r LEFT JOIN sb_items i ON i.board = CASE WHEN ? IS NULL OR r.revision <> ? THEN r.board ELSE NULL END LEFT JOIN sb_item_media_views v ON v.item_id = i.id WHERE r.board = ? ORDER BY i.id`, [knownRevision, knownRevision, board]);
      const revision = Number(rows[0]?.revision ?? 0);
      if (rows.length && knownRevision === revision) {
        return ok(200, JSON.stringify({ unchanged: true, revision }), { ...cors(), 'Cache-Control': 'no-store' });
      }
      const items = rows.filter((row: any) => row.id !== null).map(({ mediaZoom, mediaX, mediaY, ...item }: any) => ({
        ...item,
        ...(mediaZoom == null ? {} : { mediaView: { zoom: mediaZoom, x: mediaX, y: mediaY } }),
      }));
      return ok(200, JSON.stringify({ items, revision }), { ...cors(), 'Cache-Control': 'no-store' });
    }

    if (op === 'clear') {
      if (!authorized()) return err(401, 'Unauthorized');

      const board = url.searchParams.get('board'); // можно указать конкретный
      if (board && board !== 'moodboard' && board !== 'styleboard') return err(400, 'invalid board');
      await ensureD1Schema();
      if (board) {
        await d1Batch([
          { sql: `DELETE FROM sb_items WHERE board = ?`, params: [board] },
          { sql: `UPDATE sb_board_revisions SET revision = revision + 1 WHERE board = ?`, params: [board] },
        ]);
      } else {
        await d1Batch([
          { sql: `DELETE FROM sb_items` },
          { sql: `UPDATE sb_board_revisions SET revision = revision + 1 WHERE board IN ('moodboard', 'styleboard')` },
        ]);
      }
      return ok(200, JSON.stringify({ ok: true }), cors());
    }

    if (op === 'save') {
      if (!authorized()) return err(401, 'Unauthorized');

      const { board, items } = body;
      if (!board) return err(400, 'board is required');
      if (board !== 'moodboard' && board !== 'styleboard') return err(400, 'invalid board');
      if (!Array.isArray(items)) return err(400, 'items must be an array');
      if (!Number.isInteger(body.baseRevision) || body.baseRevision < 0) return err(428, 'baseRevision required; reload the board before saving');
      const validItems = items.every((it: any) => {
        if (!it || typeof it !== 'object' || typeof it.id !== 'string' || !it.id.trim() || typeof it.url !== 'string') return false;
        if (!['image', 'video', 'site'].includes(it.kind)) return false;
        if (it.mediaView !== undefined) {
          const view = it.mediaView;
          if (!view || !Number.isInteger(view.zoom) || view.zoom < 50 || view.zoom > 300 ||
              ![view.x, view.y].every(value => Number.isFinite(value) && Math.abs(value) <= 100)) return false;
        }
        if (![it.gx, it.gy, it.gw, it.gh].every(Number.isInteger) || it.gx < 0 || it.gy < 0 || it.gw < 1 || it.gh < 1) return false;
        try {
          const parsed = new URL(it.url);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      });
      if (!validItems) return err(400, 'Invalid item; save local media through R2 and use external HTTP(S) URLs');

      await ensureD1Schema();
      const revision = body.baseRevision as number;
      const batch = [
        { sql: `DELETE FROM sb_items WHERE board = ? AND EXISTS (SELECT 1 FROM sb_board_revisions WHERE board = ? AND revision = ?)`, params: [board, board, revision] },
        ...items.map((it: any) => ({
          sql: `INSERT INTO sb_items (id, board, url, kind, gx, gy, gw, gh, approved, natw, nath, natr) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sb_board_revisions WHERE board = ? AND revision = ?)`,
          params: [it.id, board, it.url, it.kind, it.gx, it.gy, it.gw, it.gh, it.approved ? 1 : 0, it.natW ?? null, it.natH ?? null, it.natR ?? null, board, revision],
        })),
        ...items.filter((it: any) => it.mediaView).map((it: any) => ({
          sql: `INSERT INTO sb_item_media_views (item_id, zoom, x, y) SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sb_board_revisions WHERE board = ? AND revision = ?)`,
          params: [it.id, it.mediaView.zoom, it.mediaView.x, it.mediaView.y, board, revision],
        })),
        { sql: `UPDATE sb_board_revisions SET revision = revision + 1 WHERE board = ? AND revision = ?`, params: [board, revision] },
      ];
      const results = await d1Batch(batch);
      const revisionChanges = results[results.length - 1]?.meta?.changes;
      if (revisionChanges !== 1) {
        const latestRows = await d1Query(`SELECT revision FROM sb_board_revisions WHERE board = ?`, [board]);
        return ok(409, JSON.stringify({ error: 'Board changed on the server; reload or explicitly replace with your version.', revision: Number(latestRows[0]?.revision ?? revision) }), cors());
      }
      return ok(200, JSON.stringify({ ok: true, revision: revision + 1 }), cors());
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
