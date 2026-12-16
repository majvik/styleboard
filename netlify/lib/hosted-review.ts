import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';

export const REVIEW_BOARDS = ['moodboard', 'styleboard'] as const;
export type ReviewBoard = typeof REVIEW_BOARDS[number];
export type ReviewCardRef = { board: ReviewBoard; id: string; version: string };
type Query = (sql: string, params: unknown[]) => Promise<Record<string, unknown>[]>;
type Json = Record<string, unknown>;
type CanonicalCard = Json & { id: string; version: string; kind: 'image' | 'site' | 'video'; url?: string; mediaKey?: string };
type CanonicalBoard = { width: number; height: number; items: CanonicalCard[] };
type CanonicalSnapshot = Record<ReviewBoard, CanonicalBoard>;
type Entry = ReviewCardRef & { sourceHash: string };
type ReviewInfo = { workspaceId: string; includePrivateMedia: boolean; expiresAt: string; revision: number };
type Loaded = { info: ReviewInfo; snapshot: CanonicalSnapshot; scope: Map<string, Entry> };
const DAY = 86_400_000;
const MAX_PUBLISHED_CARDS = 1200;
const MAX_APPROVALS = 200;
const WORKSPACE_ID = /^[A-Za-z0-9_-]{1,96}$/;
const CARD_ID = WORKSPACE_ID;
const CARD_VERSION = /^[A-Za-z0-9_-]{16,96}$/;
const READ_KEY = /^r2_[A-Za-z0-9_-]{43}$/;
const REVOKE_KEY = /^a2_[A-Za-z0-9_-]{43}$/;
export const reviewKeyPatterns = Object.freeze({ read: READ_KEY, revoke: REVOKE_KEY });

export const REVIEW_SCHEMA = `CREATE TABLE IF NOT EXISTS sb_hosted_review_links_v1 (
  id INTEGER PRIMARY KEY,
  workspace_id TEXT NOT NULL,
  read_hash TEXT UNIQUE,
  revoke_hash TEXT UNIQUE,
  scope TEXT NOT NULL,
  include_private INTEGER NOT NULL CHECK(include_private IN (0,1)),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
)`;
const table = 'sb_hosted_review_links_v1';
const hosted = 'sb_hosted_workspaces_v1';
// Recheck against the database clock inside SQL, not just when a request
// started. The bound value also covers a server clock ahead of the database.
const cutoff = "MAX(?, CAST(ROUND((julianday('now') - 2440587.5)*86400000) AS INTEGER))";
const issue = (guard:string,quotaGuard:string) => `WITH RECURSIVE stamp(expires,slot) AS (
    SELECT ?,0 UNION ALL SELECT expires+1,slot+1 FROM stamp WHERE slot<15
  ) INSERT INTO ${table}
  (workspace_id,read_hash,revoke_hash,scope,include_private,created_at,expires_at)
  SELECT ?,?,?,?,?,?,(SELECT stamp.expires FROM stamp WHERE NOT EXISTS
    (SELECT 1 FROM ${table} l WHERE l.workspace_id=w.id AND l.expires_at=stamp.expires)
    ORDER BY stamp.expires LIMIT 1)
  FROM ${hosted} AS w WHERE w.id=? AND w.revision=?
    AND NOT EXISTS (SELECT 1 FROM ${table} WHERE workspace_id=w.id AND revoked_at IS NULL AND expires_at>${cutoff})
    AND (SELECT COUNT(*) FROM ${table} WHERE workspace_id=w.id AND created_at>?)<8
    AND (SELECT COUNT(*) FROM ${table} AS quota WHERE quota.created_at>? ${quotaGuard})<48
    AND (SELECT COUNT(*) FROM ${table} AS quota WHERE quota.revoked_at IS NULL AND quota.expires_at>${cutoff} ${quotaGuard})<128
  ${guard} RETURNING id,expires_at`;
const load = (guard:string) => `SELECT w.id AS workspace_id,w.revision,w.snapshot,l.scope,l.include_private,l.expires_at
  FROM ${table} AS l JOIN ${hosted} AS w ON w.id=l.workspace_id
  WHERE l.read_hash=? AND (? IS NULL OR w.id=?) AND l.revoked_at IS NULL AND l.expires_at>${cutoff} ${guard}`;
const check = (guard:string) => `SELECT w.id AS workspace_id,w.revision,l.include_private,l.expires_at
  FROM ${table} AS l JOIN ${hosted} AS w ON w.id=l.workspace_id
  WHERE l.read_hash=? AND (? IS NULL OR w.id=?) AND l.revoked_at IS NULL AND l.expires_at>${cutoff} ${guard}`;
const revokeSql = (guard:string) => `UPDATE ${table} SET read_hash=NULL,revoke_hash=NULL,scope='[]',revoked_at=?
  WHERE revoke_hash=? AND (? IS NULL OR workspace_id=?) AND revoked_at IS NULL AND expires_at>${cutoff}
  ${guard} RETURNING id`;
export const REVIEW_CLEANUP_SQL = `DELETE FROM ${table} WHERE expires_at<=? OR (revoked_at IS NOT NULL AND created_at<=?)`;
function writeItems(board: ReviewBoard) {
  return `json((SELECT json_group_array(json(changed)) FROM (
      SELECT CASE WHEN EXISTS (SELECT 1 FROM selected
        WHERE selected.board='${board}' AND selected.card_id=json_extract(card.value,'$.id')
          AND selected.version=json_extract(card.value,'$.version'))
        THEN json_set(card.value,'$.approved',json('true')) ELSE card.value END AS changed
      FROM json_each(${hosted}.snapshot,'$.${board}.items') AS card ORDER BY CAST(card.key AS INTEGER)
    )))`;
}
const persist = (guard:string) => `WITH selected(board,card_id,version) AS (
  SELECT json_extract(value,'$.board'),json_extract(value,'$.id'),json_extract(value,'$.version') FROM json_each(?)
) UPDATE ${hosted} SET snapshot=json_set(snapshot,
    '$.moodboard.items',${writeItems('moodboard')},'$.styleboard.items',${writeItems('styleboard')}),
  revision=revision+1
WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM ${table} WHERE workspace_id=${hosted}.id AND read_hash=?
  AND revoked_at IS NULL AND expires_at>${cutoff})
${guard} RETURNING revision`;

export class ReviewError extends Error {
  constructor(publicStatus: number, publicCode: string) {
    super(publicCode);
    this.status = publicStatus;
    this.code = publicCode;
  }
  readonly status: number;
  readonly code: string;
}
const missing = () => new ReviewError(404, 'review_not_found');
const invalid = () => new ReviewError(422, 'invalid_review');
const stale = () => new ReviewError(409, 'review_changed');
const unavailable = () => new ReviewError(503, 'review_unavailable');
const asObject = (value: unknown): value is Json => value !== null && typeof value === 'object' && !Array.isArray(value);
const validID = (value: unknown, pattern: RegExp): value is string => typeof value === 'string' && pattern.test(value);
const hash = (domain: string, value: string) => createHash('sha256').update('styleboard:hosted-review:v1:' + domain + '\0').update(value).digest('hex');
const keyHash = (value: string) => hash('capability', value);
const mediaKeyOf = (card: CanonicalCard) => typeof card.mediaKey === 'string' && card.mediaKey.length > 0 && card.mediaKey.length <= 1024 ? card.mediaKey : undefined;
const sourceHash = (card: CanonicalCard) => hash('source', JSON.stringify([card.kind, mediaKeyOf(card) ?? null, mediaKeyOf(card) ? null : card.url ?? null]));
const positionKey = (ref: ReviewCardRef) => ref.board + ':' + ref.id;
const readRevision = (value: unknown) => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw unavailable();
  return value;
};
const safeScope = (scope: string | undefined) => {
  if (scope !== undefined && !validID(scope, WORKSPACE_ID)) throw missing();
  return scope ?? null;
};
function cardRef(value: unknown): ReviewCardRef {
  if (!asObject(value) || Object.keys(value).length !== 3 || !validID(value.id, CARD_ID) ||
    !validID(value.version, CARD_VERSION) || (value.board !== 'moodboard' && value.board !== 'styleboard')) throw invalid();
  return { board: value.board, id: value.id, version: value.version };
}
function approvalsOf(value: unknown) {
  if (!asObject(value) || Object.keys(value).length !== 1 || !Array.isArray(value.approvals) ||
    !value.approvals.length || value.approvals.length > MAX_APPROVALS) throw invalid();
  const refs = value.approvals.map(cardRef);
  if (new Set(refs.map(positionKey)).size !== refs.length) throw invalid();
  return refs;
}
function snapshotFrom(raw: unknown): CanonicalSnapshot {
  if (typeof raw !== 'string') throw unavailable();
  let snapshot: unknown;
  try { snapshot = JSON.parse(raw); } catch { throw unavailable(); }
  if (!asObject(snapshot)) throw unavailable();
  const board = (name: ReviewBoard): CanonicalBoard => {
    const part = snapshot[name];
    if (!asObject(part) || typeof part.width !== 'number' || typeof part.height !== 'number' ||
      !Number.isFinite(part.width) || !Number.isFinite(part.height) ||
      part.width <= 0 || part.height <= 0 || part.width > 65536 || part.height > 65536 || !Array.isArray(part.items)) throw unavailable();
    const ids = new Set<string>();
    const items = part.items.map(value => {
      if (!asObject(value) || !validID(value.id, CARD_ID) || ids.has(value.id) || !validID(value.version, CARD_VERSION) ||
        (value.kind !== 'image' && value.kind !== 'site' && value.kind !== 'video') ||
        (typeof value.url !== 'string' && value.url !== undefined) ||
        (value.mediaKey !== undefined && (typeof value.mediaKey !== 'string' || !value.mediaKey || value.mediaKey.length > 1024))) throw unavailable();
      ids.add(value.id);
      return value as CanonicalCard;
    });
    return { width:part.width, height:part.height, items };
  };
  return { moodboard:board('moodboard'), styleboard:board('styleboard') };
}
function collectScope(snapshot: CanonicalSnapshot) {
  return REVIEW_BOARDS.flatMap(board => snapshot[board].items.map(card => ({
    board, id:card.id, version:card.version, sourceHash:sourceHash(card),
  })));
}
function scopeFrom(raw: unknown) {
  if (typeof raw !== 'string') throw unavailable();
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw unavailable(); }
  if (!Array.isArray(entries) || entries.length > MAX_PUBLISHED_CARDS) throw unavailable();
  const scope = new Map<string, Entry>();
  for (const entry of entries) {
    if (!asObject(entry) || Object.keys(entry).length !== 4 || !validID(entry.sourceHash, /^[0-9a-f]{64}$/)) throw unavailable();
    let ref: ReviewCardRef;
    try { ref = cardRef({ board:entry.board,id:entry.id,version:entry.version }); } catch { throw unavailable(); }
    const key = positionKey(ref);
    if (scope.has(key)) throw unavailable();
    scope.set(key, {...ref,sourceHash:entry.sourceHash});
  }
  return scope;
}
function reviewURL(raw: unknown) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || /[\s\\?#]/u.test(raw)) return '';
  try {
    const url = new URL(raw);
    const host = url.hostname;
    const path = decodeURIComponent(url.pathname);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(host)
      || /\.(?:localhost|local|internal|intranet|lan|home|localdomain|test|invalid|onion|arpa)$/i.test(host)
      || /(?:^|\/)(?:private|signed|auth|credentials?|tokens?|access[-_]?token|api[-_]?key|password|secret|signature)(?:[=/]|$)/i.test(path)
      || /(?:^|\/)[A-Za-z0-9_-]{48,}(?:[./]|$)/.test(path) || /[\x00-\x1f\x7f]/.test(path)) return '';
    return url.href;
  } catch { return ''; }
}
function permittedCard(state: Loaded, ref: ReviewCardRef, live: CanonicalCard | undefined) {
  const entry = state.scope.get(positionKey(ref));
  return entry && live && entry.version === ref.version && live.version === ref.version && sourceHash(live) === entry.sourceHash;
}
const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const isApproved = (card: CanonicalCard) => card.approved === true || card.approved === 1;
function viewerBoard(state: Loaded, board: ReviewBoard) {
  const { width, height, items } = state.snapshot[board];
  return { width, height, items: items.flatMap(card => {
    if (!permittedCard(state, { board,id:card.id,version:card.version }, card)) return [];
    const mediaKey = mediaKeyOf(card);
    const result = {
      id:card.id, version:card.version, kind:card.kind, approved:isApproved(card),
      url:mediaKey ? '' : reviewURL(card.url), ...(mediaKey && state.info.includePrivateMedia ? {privateMedia:true as const} : {}),
      gx:numeric(card.gx), gy:numeric(card.gy), gw:numeric(card.gw), gh:numeric(card.gh),
      natW:numeric(card.natW), natH:numeric(card.natH), natR:numeric(card.natR),
    };
    const view = card.mediaView;
    return [asObject(view) ? {...result,mediaView:{zoom:numeric(view.zoom),x:numeric(view.x),y:numeric(view.y)}} : result];
  }) };
}

/**
 * Database service only. The HTTP adapter must authenticate an editor before
 * publish, enforce method/origin/body bounds, and not expose raw D1 errors.
 * Review calls use only the independent read/revocation capabilities.
 */
export function createHostedReview({ query, now = Date.now, anchorId }: { query: Query; now?: () => number; anchorId?:string }) {
  // Review tokens are global random capabilities. In hosted mode each read,
  // publication and mutation additionally checks deployment membership in SQL.
  if (anchorId!==undefined && !validID(anchorId, WORKSPACE_ID)) throw unavailable();
  const guard = (column:string) => anchorId
    ? ` AND EXISTS (SELECT 1 FROM sb_hosted_members_v1 m WHERE m.workspace_id=${column} AND m.anchor_id=? AND m.archived=0
        AND EXISTS (SELECT 1 FROM sb_hosted_members_v1 a JOIN ${hosted} aw ON aw.id=a.workspace_id
          WHERE a.workspace_id=m.anchor_id AND a.anchor_id=a.workspace_id AND a.archived=0))` : '';
  const bound = (args:unknown[]) => anchorId ? [...args,anchorId] : args;
  const checkLink=check(guard('w.id')), loadLink=load(guard('w.id'));
  const saveLink=persist(guard(hosted+'.id')), closeLink=revokeSql(guard(table+'.workspace_id'));
  // Digest uniqueness is database-wide, but one deployment must not consume
  // another deployment's Review publication budget in a shared database.
  const quotaGuard = anchorId ? ' AND EXISTS (SELECT 1 FROM sb_hosted_members_v1 m WHERE m.workspace_id=quota.workspace_id AND m.anchor_id=?)' : '';
  const publishLink=issue(guard('w.id'),quotaGuard);
  let ready: Promise<unknown> | undefined;
  const run: Query = async (sql, args) => {
    try {
      if (!anchorId) {
        ready ??= query(REVIEW_SCHEMA, []).catch(error => { ready = undefined; throw error; });
        await ready;
      }
      return await query(sql,args);
    } catch { throw unavailable(); }
  };
  const infoFrom = (row: Json | undefined): ReviewInfo => {
    if (!row || !validID(row.workspace_id, WORKSPACE_ID)) throw missing();
    if (typeof row.expires_at !== 'number' || row.expires_at <= now() || !Number.isSafeInteger(row.expires_at)) throw missing();
    return {workspaceId:row.workspace_id, includePrivateMedia:row.include_private === 1,
      revision:readRevision(row.revision), expiresAt:new Date(row.expires_at).toISOString()};
  };
  const hashedRead = (key: string) => {
    if (!validID(key, READ_KEY)) throw missing();
    return keyHash(key);
  };
  const stateFor = async (key: string, workspaceId?: string): Promise<Loaded> => {
    const scope = safeScope(workspaceId);
    const [row] = await run(loadLink,bound([hashedRead(key),scope,scope,now()]));
    return { info:infoFrom(row), snapshot:snapshotFrom(row.snapshot), scope:scopeFrom(row.scope) };
  };
  return {
    async publish(workspaceId: string, options: { revision: number; includePrivateMedia: boolean }) {
      if (!validID(workspaceId, WORKSPACE_ID) || !Number.isSafeInteger(options?.revision) || options.revision < 0 ||
          typeof options.includePrivateMedia !== 'boolean') throw invalid();
      const [workspace] = await run(`SELECT revision,snapshot FROM ${hosted} WHERE id=?`+guard(hosted+'.id'),bound([workspaceId]));
      if (!workspace) throw missing();
      if (readRevision(workspace.revision) !== options.revision) throw stale();
      const snapshot = snapshotFrom(workspace.snapshot);
      const scope = collectScope(snapshot);
      if (scope.length > MAX_PUBLISHED_CARDS) throw new ReviewError(413, 'review_too_large');
      const at = now(), expiry = at + 7*DAY;
      const readKey = 'r2_' + randomBytes(32).toString('base64url'), revokeKey = 'a2_' + randomBytes(32).toString('base64url');
      await run(`DELETE FROM ${table} WHERE (expires_at<=? OR (revoked_at IS NOT NULL AND created_at<=?))`
        + (anchorId ? ` AND workspace_id IN (SELECT workspace_id FROM sb_hosted_members_v1 WHERE anchor_id=?)` : ''),
        bound([at,at-DAY]));
      // ExpiresAt also identifies the active generation for Stop sharing.
      // Keep a small namespace below the true deadline for reissues in the
      // same second. Avoid earlier persisted deadlines, including legacy
      // links, without extending the share beyond the seven-day policy.
      const [created] = await run(publishLink,bound([expiry-1000,workspaceId,keyHash(readKey),keyHash(revokeKey),JSON.stringify(scope),
        options.includePrivateMedia ? 1 : 0,at,workspaceId,options.revision,at,at-DAY,
        ...bound([at-DAY]),...bound([at])]));
      if (!created) {
        const [current] = await run(`SELECT revision FROM ${hosted} WHERE id=?`+guard(hosted+'.id'),bound([workspaceId]));
        if (!current) throw missing();
        if (readRevision(current.revision) !== options.revision) throw stale();
        throw new ReviewError(429, 'review_limit');
      }
      if(typeof created.expires_at!=='number'||!Number.isSafeInteger(created.expires_at)||created.expires_at>expiry)throw unavailable();
      return { readKey,revokeKey,expiresAt:new Date(created.expires_at).toISOString() };
    },
    async resolve(readKey: string, workspaceId?: string) {
      const scope = safeScope(workspaceId);
      const [row] = await run(checkLink,bound([hashedRead(readKey),scope,scope,now()]));
      return infoFrom(row);
    },
    // For comments, the authenticated owner sees this workspace's history.
    // Guests see only the live generation issued to their exact Review key.
    // Return a SQL relation, not a preflight result: expiry, rotation, archive,
    // anchor membership and deletion are checked at the actual read/write.
    commentScope(workspaceId: string, access: {readKey:string} | {ownerUntil:number}) {
      if (!anchorId || !validID(workspaceId, WORKSPACE_ID)) throw missing();
      const guest = 'readKey' in access;
      const clause = guest ? 'l.read_hash=?' : `?>${cutoff}`;
      const proof = guest ? [hashedRead(access.readKey)] : [access.ownerUntil,now()];
      return {
        sql:`SELECT w.id, w.revision, w.snapshot, l.expires_at AS generation FROM ${hosted} w
          LEFT JOIN ${table} l ON l.workspace_id=w.id AND l.read_hash IS NOT NULL
            AND l.revoked_at IS NULL AND l.expires_at>${cutoff}
          WHERE w.id=? AND ${clause} ${guard('w.id')}
          ORDER BY l.expires_at DESC LIMIT 1`,
        params:bound([now(),workspaceId,...proof]),
      };
    },
    // Use ONLY after a password-authenticated editor grant AND restrict the
    // editor's target row to this same workspaceId. This predicate is applied
    // in the same SQL statement as the editor's revision-checked mutation.
    editorGuard(readKey: string, workspaceId: string, timeMs: number) {
      if (!validID(workspaceId, WORKSPACE_ID) || !Number.isSafeInteger(timeMs)) throw missing();
      return { sql: `EXISTS (SELECT 1 FROM ${table} WHERE workspace_id=? AND read_hash=? AND revoked_at IS NULL AND expires_at>${cutoff})`,
        params:[workspaceId,hashedRead(readKey),timeMs] };
    },
    async read(readKey: string, workspaceId?: string) {
      const state = await stateFor(readKey,workspaceId);
      return { ...state.info, snapshot:{moodboard:viewerBoard(state,'moodboard'),styleboard:viewerBoard(state,'styleboard')} };
    },
    // The signing adapter receives private locators separately from the
    // public projection. Resolve and scope them in the same D1 snapshot:
    // one board review must not require one database read per image.
    async readForSigning(readKey: string, workspaceId?: string) {
      const state=await stateFor(readKey,workspaceId);
      const snapshot={moodboard:viewerBoard(state,'moodboard'),styleboard:viewerBoard(state,'styleboard')};
      const privateKeys=new Map<string,string>();
      if(state.info.includePrivateMedia)for(const board of REVIEW_BOARDS){
        for(const item of state.snapshot[board].items){
          const key=mediaKeyOf(item);
          if(key&&permittedCard(state,{board,id:item.id,version:item.version},item))privateKeys.set(board+':'+item.id,key);
        }
      }
      return { ...state.info,snapshot,privateKeys };
    },
    async save(readKey: string, payload: unknown, workspaceId?: string) {
      const hash = hashedRead(readKey);
      const refs = approvalsOf(payload);
      for (let attempt=0; attempt<4; attempt++) {
        const state = await stateFor(readKey,workspaceId);
        const byBoard = {
          moodboard:new Map(state.snapshot.moodboard.items.map(item => [item.id,item])),
          styleboard:new Map(state.snapshot.styleboard.items.map(item => [item.id,item])),
        };
        const approved: ReviewCardRef[] = [], alreadyApproved: ReviewCardRef[] = [], skipped: ReviewCardRef[] = [];
        for (const ref of refs) {
          const live = byBoard[ref.board].get(ref.id);
          if (!permittedCard(state,ref,live) || !live) skipped.push(ref);
          else if (isApproved(live)) alreadyApproved.push(ref);
          else approved.push(ref);
        }
        if (!approved.length) return { revision:state.info.revision, approved, alreadyApproved, skipped };
        const at = now();
        const [saved] = await run(saveLink,bound([JSON.stringify(approved),state.info.workspaceId,state.info.revision,hash,at]));
        if (saved) return { revision:readRevision(saved.revision), approved, alreadyApproved, skipped };
      }
      // Prefer the missing-link response if revocation/expiry won the race.
      await stateFor(readKey,workspaceId);
      throw stale();
    },
    async revoke(revokeKey: string, workspaceId?: string) {
      if (!validID(revokeKey, REVOKE_KEY)) throw missing();
      const scope = safeScope(workspaceId), at = now();
      const [revoked] = await run(closeLink,bound([at,keyHash(revokeKey),scope,scope,at]));
      if (!revoked) throw missing();
    },
    async resolveMedia(readKey: string, value: ReviewCardRef, workspaceId?: string) {
      const ref = cardRef(value);
      const state = await stateFor(readKey,workspaceId);
      const live = state.snapshot[ref.board].items.find(card => card.id === ref.id);
      if (!state.info.includePrivateMedia || !live || !permittedCard(state,ref,live)) throw missing();
      const mediaKey = mediaKeyOf(live);
      if (!mediaKey) throw missing();
      return { workspaceId:state.info.workspaceId, mediaKey, expiresAt:state.info.expiresAt };
    },
  };
}
