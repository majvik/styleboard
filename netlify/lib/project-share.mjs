import { createHash, createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export const DAY = 86_400_000;
export const LIMITS = Object.freeze({ bytes: 256 * 1024, workspaces: 32, items: 1200, perVisitor: 8, perDay: 48, active: 128, ttl: 7 * DAY });

// Separate from the private cloud board tables. Only digests are indexed.
export const SCHEMA = `CREATE TABLE IF NOT EXISTS sb_project_shares_v1 (
  id INTEGER PRIMARY KEY, read_hash TEXT UNIQUE, revoke_hash TEXT UNIQUE,
  creator_tag TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, payload TEXT
)`;
export const SQL = Object.freeze({
  clean: 'DELETE FROM sb_project_shares_v1 WHERE expires_at <= ? OR (payload IS NULL AND created_at <= ?)',
  insert: `INSERT INTO sb_project_shares_v1 (read_hash, revoke_hash, creator_tag, created_at, expires_at, payload)
    SELECT ?, ?, ?, ?, ?, ?
    WHERE (SELECT COUNT(*) FROM sb_project_shares_v1 WHERE creator_tag = ? AND created_at > ?) < ?
      AND (SELECT COUNT(*) FROM sb_project_shares_v1 WHERE created_at > ?) < ?
      AND (SELECT COUNT(*) FROM sb_project_shares_v1 WHERE payload IS NOT NULL AND expires_at > ?) < ?
    RETURNING id`,
  read: 'SELECT payload, expires_at FROM sb_project_shares_v1 WHERE read_hash = ? AND expires_at > ? AND payload IS NOT NULL LIMIT 1',
  revoke: `UPDATE sb_project_shares_v1 SET payload = NULL, read_hash = NULL, revoke_hash = NULL
    WHERE revoke_hash = ? AND expires_at > ? AND payload IS NOT NULL RETURNING id`,
});

class InputError extends Error { constructor(status, code) { super(code); this.status = status; } }
function bad() { throw new InputError(422, 'invalid_snapshot'); }
function fields(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.keys(obj).length !== keys.length || keys.some(k => !Object.hasOwn(obj,k))) bad();
}
function name(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 120 || /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u.test(v)) bad();
  return v.trim();
}
function number(v, min, max) { if (!Number.isFinite(v) || v < min || v > max) bad(); return v; }
function positive(v) { return number(v, 0.000001, 65536); }
function publicUrl(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > 4096) bad();
  if (!value || /[\s\\?#]/u.test(value)) return null;
  let u; try { u = new URL(value); } catch { return null; }
  const h = u.hostname;
  if (u.protocol !== 'https:' || u.username || u.password || u.port || isIP(h) || h.includes(':') ||
      h.endsWith('.') || !/^[a-z0-9.-]+\.[a-z][a-z0-9-]+$/i.test(h) ||
      /(?:^|\.)(?:localhost|local|intranet|internal|lan|home|localdomain|test|invalid|onion|arpa)$/i.test(h)) return null;
  return u.href;
}
export function normalizeSnapshot(value) {
  fields(value, ['name','workspaces']);
  if (!Array.isArray(value.workspaces) || value.workspaces.length > LIMITS.workspaces) bad();
  let total = 0;
  function board(b) {
    fields(b,['width','height','items']);
    if (!Array.isArray(b.items) || (total += b.items.length) > LIMITS.items) bad();
    return { width: positive(b.width), height: positive(b.height), items: b.items.map(i => {
      fields(i,['kind','url','x','y','w','h','approved']);
      if (!['image','video','site'].includes(i.kind) || typeof i.approved !== 'boolean') bad();
      return { kind:i.kind, url:publicUrl(i.url), x:number(i.x,-131072,131072), y:number(i.y,-131072,131072),
        w:positive(i.w), h:positive(i.h), approved:i.approved };
    }) };
  }
  return { name:name(value.name), workspaces:value.workspaces.map(w => {
    fields(w,['name','boards']); fields(w.boards,['moodboard','styleboard']);
    return {name:name(w.name), boards:{moodboard:board(w.boards.moodboard),styleboard:board(w.boards.styleboard)}};
  }) };
}

async function boundedJSON(request) {
  const size = request.headers.get('content-length');
  if (size !== null && (!/^\d+$/.test(size) || Number(size) > LIMITS.bytes)) throw new InputError(413,'snapshot_too_large');
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      (request.headers.has('content-encoding') && request.headers.get('content-encoding') !== 'identity')) throw new InputError(415,'json_required');
  if (!request.body) throw new InputError(400,'invalid_json');
  const reader = request.body.getReader(), chunks = []; let n = 0;
  try {
    while (true) {
      const {done,value} = await reader.read(); if (done) break;
      if ((n += value.byteLength) > LIMITS.bytes) { await reader.cancel(); throw new InputError(413,'snapshot_too_large'); }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,n)));
  } catch (e) { if (e instanceof InputError) throw e; throw new InputError(400,'invalid_json'); }
  finally { reader.releaseLock(); }
}
const digest = key => createHash('sha256').update('styleboard-project-share:v1\0').update(key).digest('hex');
const response = (status, data, extra = {}) => new Response(data === null ? null : JSON.stringify(data), {status, headers:{
  'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store, max-age=0','Netlify-CDN-Cache-Control':'no-store',
  'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Vary':'Origin',...extra
}});
const notFound = () => response(404,{error:'share_not_found'});
export function configuredOrigin(env) {
  if (!env.STYLEBOARD_SHARE_ORIGIN) return null;
  let url; try { url = new URL(env.STYLEBOARD_SHARE_ORIGIN); } catch { return null; }
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
  const local = env.NETLIFY_DEV === 'true' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname);
  return url.protocol === 'https:' || (local && url.protocol === 'http:') ? url.origin : null;
}
export function createShareHandler({query, now=Date.now, env=process.env}) {
  const origin = configuredOrigin(env);
  return async (request, context = {}) => {
    if (env.STYLEBOARD_SHARE_ENABLED !== 'true' || !origin || !env.STYLEBOARD_SHARE_RATE_SECRET || env.STYLEBOARD_SHARE_RATE_SECRET.length < 32)
      return response(503,{error:'sharing_unavailable'});
    try {
      const url = new URL(request.url);
      if (url.search) return response(400,{error:'query_not_allowed'});
      const browserOrigin = request.headers.get('origin');
      if (url.origin !== origin || (browserOrigin !== null && browserOrigin !== origin)) return response(403,{error:'origin_not_allowed'});
      const method = request.method, at = now();
      if (method === 'POST') {
        if (browserOrigin !== origin || request.headers.has('authorization')) return response(403,{error:'origin_not_allowed'});
        if (typeof context.ip !== 'string' || !isIP(context.ip)) return response(503,{error:'sharing_unavailable'});
        const snapshot = normalizeSnapshot(await boundedJSON(request)), payload = JSON.stringify(snapshot);
        if (Buffer.byteLength(payload) > LIMITS.bytes) return response(413,{error:'snapshot_too_large'});
        const tag = createHmac('sha256',env.STYLEBOARD_SHARE_RATE_SECRET).update('project-share-ip:v1\0' + context.ip).digest('hex');
        const readKey = 'r_' + randomBytes(32).toString('base64url'), revokeKey = 'a_' + randomBytes(32).toString('base64url');
        const expires = at + LIMITS.ttl;
        await query(SQL.clean,[at,at-DAY]);
        const rows = await query(SQL.insert,[digest(readKey),digest(revokeKey),tag,at,expires,payload,tag,at-DAY,LIMITS.perVisitor,at-DAY,LIMITS.perDay,at,LIMITS.active]);
        return rows.length ? response(201,{readKey,revokeKey,expiresAt:new Date(expires).toISOString()}) : response(429,{error:'share_limit'});
      }
      if (method === 'GET' || method === 'DELETE') {
        const match = /^Bearer ([ra]_[A-Za-z0-9_-]{43})$/.exec(request.headers.get('authorization') || '');
        if (!match || match[1][0] !== (method === 'GET' ? 'r' : 'a')) return notFound();
        if (method === 'DELETE' && browserOrigin !== origin) return response(403,{error:'origin_not_allowed'});
        const rows = await query(method === 'GET' ? SQL.read : SQL.revoke,[digest(match[1]),at]);
        if (!rows.length) return notFound();
        return method === 'DELETE' ? response(204,null) :
          response(200,{snapshot:JSON.parse(rows[0].payload),expiresAt:new Date(rows[0].expires_at).toISOString()});
      }
      return response(405,{error:'method_not_allowed'},{Allow:'POST, GET, DELETE'});
    } catch (e) {
      return e instanceof InputError ? response(e.status,{error:e.message}) : response(503,{error:'sharing_unavailable'});
    }
  };
}
