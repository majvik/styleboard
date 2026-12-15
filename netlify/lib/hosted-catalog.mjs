import { randomBytes } from 'node:crypto';

const members = 'sb_hosted_members_v1';
const folders = 'sb_hosted_folders_v1';
const hosted = 'sb_hosted_workspaces_v1';
const links = 'sb_hosted_review_links_v1';
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/.test(value);
const randomId = prefix => prefix + randomBytes(12).toString('hex');
const problem = (status,code) => Object.assign(new Error(code),{status,code});
const invalid = () => problem(400,'invalid_action');
const stale = () => problem(409,'catalog_changed');
const notFound = () => problem(404,'workspace_unavailable');
const time = value => Number.isSafeInteger(value) && value>0 && value<=8_640_000_000_000_000
  ? (value<1_000_000_000_000 ? value*1000 : value) : null;
const nameOf = value => {
  if(typeof value !== 'string') throw invalid();
  const name = value.trim().replace(/\s+/gu,' ');
  if(!name || name.length>80 || /[\u0000-\u001f\u007f]/u.test(name)) throw invalid();
  return name;
};
const folderGuard = '(? IS NULL OR EXISTS (SELECT 1 FROM '+folders+' WHERE anchor_id=? AND id=?))';
const anchorGuard = 'EXISTS (SELECT 1 FROM '+members+' a JOIN '+hosted+' w ON a.workspace_id=w.id WHERE a.anchor_id=? AND a.anchor_id=a.workspace_id)';
const projectFields = {
  'new-project':['name'], 'new-workspace':['projectId','name'],
  'rename-project':['id','name'], 'pin-project':['id'], 'remove-project':['id'],
  'archive-project-workspaces':['id'], 'rename-workspace':['id','name'],
  'move-workspace':['id','projectId'], 'pin-workspace':['id'],
  'archive-workspace':['id'], 'restore-workspace':['id'], 'delete-workspace':['id','name','revision'],
};

// A client target is only an identifier, never evidence of authority. Reuse this
// same predicate at commit as an archive or deletion may race media verification.
export const memberGuard = 'EXISTS (SELECT 1 FROM '+members+' AS m WHERE m.anchor_id=? AND m.workspace_id='+hosted+'.id AND m.archived=0)';
export function createHostedCatalog({db, anchor, now}) {
  const valid = async id => {
    if(!validId(id)) throw notFound();
    const [row] = await db.query('SELECT id FROM '+hosted+' WHERE id=? AND '+memberGuard+' AND '+anchorGuard,[id,anchor,anchor]);
    if(!row) throw id===anchor ? problem(503,'unavailable') : notFound();
    return id;
  };
  const read = async preferred => {
    // One SQLite statement returns both lists from the same snapshot. No
    // review capability hashes, board payloads or private filenames are read.
    const all=await db.query(`
      SELECT 0 AS kind,p.id,p.name,p.pinned,NULL AS folder_id,NULL AS archived,
             NULL AS updated_at,NULL AS revision,NULL AS expires,p.rowid AS position
        FROM ${folders} p WHERE p.anchor_id=?
      UNION ALL
      SELECT 1,m.workspace_id,m.name,m.pinned,m.folder_id,m.archived,w.updated_at,w.revision,
          (SELECT MAX(l.expires_at) FROM ${links} l WHERE l.workspace_id=m.workspace_id
             AND l.revoked_at IS NULL AND l.read_hash IS NOT NULL AND l.expires_at>?), m.rowid
        FROM ${members} m JOIN ${hosted} w ON w.id=m.workspace_id
        WHERE m.anchor_id=?
      ORDER BY kind,position`,[anchor,now()*1000,anchor]);
    const projects=[],workspaces=[];
    for(const row of all) {
      const item={id:row.id,name:row.name,pinned:row.pinned===1};
      if(row.kind===0) projects.push(item);
      else {
        const expires=row.archived ? null : row.expires;
        workspaces.push({...item,projectId:row.folder_id,archived:row.archived===1,
          revision:row.revision,editedAt:time(row.updated_at),
          shareActive:expires!==null,shareExpiresAt:expires});
      }
    }
    if(!workspaces.some(w=>w.id===anchor&&!w.archived))throw problem(503,'unavailable');
    const active=workspaces.some(w=>w.id===preferred&&!w.archived)?preferred:anchor;
    return {anchorId:anchor,catalog:{version:2,active,projects,workspaces}};
  };
  const action = async input => {
    const {kind,id}=input;
    if(typeof kind!=='string' || !Object.hasOwn(projectFields,kind))throw invalid();
    const fields=projectFields[kind];
    if(Object.keys(input).some(k=>k!=='kind'&&!fields.includes(k)))throw invalid();
    if(fields.includes('id')&&!validId(id))throw invalid();
    const folder=input.projectId??null;
    if(fields.includes('projectId')&&folder!==null&&!validId(folder))throw invalid();
    const name=fields.includes('name')?nameOf(input.name):undefined;
    const project=` WHERE anchor_id=? AND id=? AND ${anchorGuard} RETURNING id`;
    const member=` WHERE anchor_id=? AND workspace_id=? AND ${anchorGuard}`;
    const target=[anchor,id,anchor];
    let sql,args,workspaceId;
    switch(kind) {
      case 'new-project':
        sql=`INSERT INTO ${folders}(anchor_id,id,name) SELECT ?,?,? WHERE ${anchorGuard} RETURNING id`;
        args=[anchor,randomId('f-'),name,anchor];
        break;
      case 'new-workspace':
        workspaceId=randomId('p-');
        sql=`INSERT INTO ${members}(anchor_id,workspace_id,folder_id,name)
             SELECT ?,?,?,? WHERE ${anchorGuard} AND ${folderGuard} RETURNING workspace_id`;
        args=[anchor,workspaceId,folder,name,anchor,folder,anchor,folder];
        break;
      case 'rename-project':
        sql=`UPDATE ${folders} SET name=?`+project;
        args=[name,...target];break;
      case 'pin-project':
        sql=`UPDATE ${folders} SET pinned=1-pinned`+project;
        args=target;break;
      case 'remove-project':
        sql=`DELETE FROM ${folders}`+project;
        args=target;break;
      case 'archive-project-workspaces':
        sql=`UPDATE ${members} SET archived=1 WHERE anchor_id=? AND folder_id=?
          AND workspace_id<>anchor_id AND archived=0 AND ${anchorGuard} RETURNING workspace_id`;
        args=target;break;
      case 'rename-workspace':
        sql=`UPDATE ${members} SET name=?`+member+' RETURNING workspace_id';
        args=[name,...target];break;
      case 'move-workspace':
        if(input.projectId===undefined)throw invalid();
        sql=`UPDATE ${members} SET folder_id=?`+member+' AND '+folderGuard+' RETURNING workspace_id';
        args=[folder,...target,folder,anchor,folder];break;
      case 'pin-workspace':
        sql=`UPDATE ${members} SET pinned=1-pinned`+member+' AND archived=0 RETURNING workspace_id';
        args=target;break;
      case 'archive-workspace':
      case 'restore-workspace':
        if(id===anchor)throw problem(409,'protected_workspace');
        sql=`UPDATE ${members} SET archived=?`+member+' AND archived<>? RETURNING workspace_id';
        const value=kind==='archive-workspace'?1:0;
        args=[value,...target,value];break;
      case 'delete-workspace':
        if(id===anchor)throw problem(409,'protected_workspace');
        if(!Number.isSafeInteger(input.revision)||input.revision<0)throw invalid();
        // Match the name the editor confirmed and the board revision in
        // the same statement; a rename or any save defeats a stale dialog.
        sql=`DELETE FROM ${members}`+member+` AND name=? AND EXISTS
          (SELECT 1 FROM ${hosted} w WHERE w.id=${members}.workspace_id AND w.revision=?)
          RETURNING workspace_id`;
        args=[...target,name,input.revision];break;
    }
    const rows=await db.query(sql,args);
    if(!rows.length)throw stale();
    return {...await read(workspaceId),...(workspaceId?{workspaceId}:{})};
  };
  const revoke = async (id,payload) => {
    if(Object.keys(payload).some(k=>k!=='shareExpiresAt')||
      (payload.shareExpiresAt!==undefined&&!Number.isSafeInteger(payload.shareExpiresAt)))throw invalid();
    const expected=payload.shareExpiresAt??null;
    const rows=await db.query(`UPDATE ${links} SET read_hash=NULL,revoke_hash=NULL,scope='[]',revoked_at=?
      WHERE workspace_id=? AND revoked_at IS NULL AND (? IS NULL OR expires_at=?)
        AND EXISTS(SELECT 1 FROM ${members} WHERE anchor_id=? AND workspace_id=?)
      RETURNING id`,[now()*1000,id,expected,expected,anchor,id]);
    if(!rows.length&&expected!==null)throw stale();
  };
  return {valid,read,action,revoke};
}
