import { randomUUID } from 'node:crypto';

const table = 'sb_hosted_comments_v1';
const problem = (status, code) => Object.assign(new Error(code), {status, code});
const invalid = () => problem(400, 'invalid_comment');
const missing = () => problem(404, 'comments_unavailable');

export function normalizeHostedComment(input) {
  if (typeof input.author !== 'string' || typeof input.text !== 'string'
      || (input.shareExpiresAt !== null && (!Number.isSafeInteger(input.shareExpiresAt) || input.shareExpiresAt <= 0))) throw invalid();
  const author = input.author.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const text = input.text.replace(/\r\n?/gu, '\n').trim();
  if (!author || author.length > 48 || !text || text.length > 2000
      || /[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(author + text)) throw invalid();
  return {author, text, generation:input.shareExpiresAt};
}

function view(row, current) {
  return {id:row.id, board:row.board, author:row.author, text:row.body, role:row.role,
    createdAt:row.created_at, shared:current != null && current === row.generation};
}

// The allowed row (membership, owner deadline or live Review digest) is joined
// in the very same statement that reads or appends. A rotating link must never
// turn a private owner draft into a message to another audience.
export async function hostedComments({db, review, workspaceId, access, input, now}) {
  const guest = 'readKey' in access;
  const scope = review.commentScope(workspaceId, access);
  const query = (sql, params = []) => db.query(
    'WITH allowed AS (' + scope.sql + ') ' + sql, [...scope.params, ...params]);
  if (input === undefined) {
    // LEFT JOIN distinguishes an authorized, empty discussion from no access.
    const rows = await query('SELECT a.generation AS current_generation, c.id, c.generation, c.board, c.author, c.body, c.role, c.created_at ' +
      'FROM allowed a LEFT JOIN ' + table + ' c ON c.workspace_id=a.id ' + (guest ? "AND c.generation=a.generation AND c.board='styleboard' " : '') +
      'ORDER BY c.rowid DESC LIMIT 200');
    if (!rows.length) throw missing();
    const shareExpiresAt = rows[0].current_generation;
    return {shareExpiresAt, comments:rows.filter(row => row.id).reverse().map(row => view(row,row.board==='styleboard'?shareExpiresAt:null))};
  }

  if(input.board!=='styleboard'||Object.keys(input).some(k=>!['board','author','text','shareExpiresAt'].includes(k)))throw invalid();
  const board=input.board, {author,text,generation}=normalizeHostedComment(input);
  const role = guest ? 'guest' : 'owner';
  // A display name is not an identity. Rate-limit the role, not the name,
  // and do not let guests exhaust the owner's allowance.
  const [created] = await query(
    'INSERT INTO ' + table + ' (id,workspace_id,generation,board,role,author,body,created_at) ' +
    'SELECT ?,a.id,a.generation,?,?,?,?,? FROM allowed a WHERE a.generation IS ? ' +
    'AND (SELECT COUNT(*) FROM ' + table + ' WHERE workspace_id=a.id AND role=? AND created_at>?) < 20 ' +
    'AND (SELECT COUNT(*) FROM ' + table + ' WHERE workspace_id=a.id AND role=? AND created_at>?) < 500 ' +
    'RETURNING id,generation,board,author,body,role,created_at',
    [randomUUID(),board,role,author,text,now,generation,role,now-60_000,role,now-86_400_000]);
  if (!created) {
    const [live] = await query('SELECT generation FROM allowed');
    if (!live) throw missing();
    if (live.generation !== generation) throw problem(409,'comment_audience_changed');
    throw problem(429,'comment_rate');
  }
  return {comment:view(created,generation)};
}
