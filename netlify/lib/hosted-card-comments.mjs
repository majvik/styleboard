import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { normalizeHostedComment } from './hosted-comments.mjs';

const table='sb_hosted_card_comments_v1';
const removals='sb_hosted_card_comment_removals_v1';
const visible=alias=>'NOT EXISTS (SELECT 1 FROM '+removals+' d WHERE d.id='+alias+'.id)';
const proofPattern=/^cd1_[A-Za-z0-9_-]{43}$/;
const proofFor=(secret,scope)=>'cd1_'+createHmac('sha256',secret)
  .update('styleboard:guest-card-comment-delete:v1\0').update(JSON.stringify(scope)).digest('base64url');
const sameProof=(actual,expected)=>valid(actual,proofPattern)&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
const problem=(status,code)=>Object.assign(Error(code),{status,code});
const invalid=()=>problem(400,'invalid_comment');
const missing=()=>problem(404,'comments_unavailable');
const changed=()=>problem(409,'comment_card_changed');
const idPattern=/^[A-Za-z0-9_-]{1,96}$/;
const versionPattern=/^[A-Za-z0-9_-]{16,96}$/;
const threadPattern=/^[a-f0-9-]{36}$/;
const valid=(value,pattern)=>typeof value==='string'&&pattern.test(value);
const point=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1;

function validate({guest,input,target}){
  const payload=input??target, {board,cardId,cardVersion,threadId}=payload;
  if(board!=='moodboard'||(cardId!==undefined&&!valid(cardId,idPattern))||
    (cardVersion!==undefined&&(!cardId||!valid(cardVersion,versionPattern)))||
    (threadId!==undefined&&(!cardId||!valid(threadId,threadPattern)))||
    (cardId&&guest&&!cardVersion))throw invalid();
  if(input===undefined)return {cardId,cardVersion,threadId};
  if(Object.hasOwn(input,'deleteId')){
    const {deleteId,deleteKey}=input;
    if(!cardId||!threadId||!valid(deleteId,threadPattern)||
      Object.keys(input).some(k=>!['board','cardId','cardVersion','threadId','deleteId','deleteKey'].includes(k))||
      (!guest&&deleteKey!==undefined))throw invalid();
    return {cardId,cardVersion,threadId,deleteId,deleteKey};
  }
  if(!cardId||Object.keys(input).some(k=>!['board','cardId','cardVersion','threadId','x','y','author','text','shareExpiresAt'].includes(k)))
    throw invalid();
  const {author,text,generation}=normalizeHostedComment(input);
  const {x,y}=input;
  if((!threadId||x!==undefined||y!==undefined)&&(!point(x)||!point(y)))throw invalid();
  return {cardId,cardVersion,threadId,author,text,generation,x,y};
}

function pin(row){
  return {threadId:row.thread_id,cardId:row.card_id,cardVersion:row.card_version,x:row.x,y:row.y};
}
function comment(row,current){
  return {...pin(row),id:row.id,board:'moodboard',author:row.author,text:row.body,role:row.role,
    createdAt:row.created_at,shared:current!=null&&row.generation===current};
}

export async function anchoredHostedComments({db,review,workspaceId,access,input,target,now,secret}){
  const guest='readKey' in access, d=validate({guest,input,target});
  // Use exactly the live published-card projection (id, version, original-source
  // digest, membership and expiry). Require that same workspace revision at
  // the actual read/write; no stale projection can survive a concurrent Save.
  const projected=guest?await review.read(access.readKey,workspaceId):null;
  if(d.deleteId&&guest&&!sameProof(d.deleteKey,proofFor(secret,[workspaceId,d.cardId,d.cardVersion,
    d.threadId,d.deleteId,Date.parse(projected.expiresAt)])))throw problem(403,'comment_delete_denied');
  const scope=review.commentScope(workspaceId,access);
  const within=d.cardId?' AND id=? AND (? IS NULL OR version=?)':'';
  const binding=d.cardId?[d.cardId,d.cardVersion??null,d.cardVersion??null]:[];
  const eligible=guest
    ? 'SELECT json_extract(value,\'$.id\') AS id,json_extract(value,\'$.version\') AS version FROM allowed,json_each(?) WHERE allowed.revision=?'
    : "SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.version') AS version FROM allowed,json_each(allowed.snapshot,'$.moodboard.items')";
  const eligibleArgs=guest?[JSON.stringify(projected.snapshot.moodboard.items.map(({id,version})=>({id,version}))),projected.revision]:[];
  const whereGuest=guest?' AND root.generation=a.generation':'';
  const audience='CASE WHEN root.generation=a.generation THEN a.generation ELSE NULL END';
  const withRoot=d.threadId
    ? ', selected AS (SELECT * FROM pins WHERE thread_id=?)'
    : '';
  const cte='WITH allowed AS ('+scope.sql+'), candidates AS ('+eligible+'), cards AS (SELECT * FROM candidates WHERE 1=1'+within
    +'), pins AS (SELECT root.*, '+audience+' AS audience FROM allowed a JOIN '+table
    +' root ON root.workspace_id=a.id JOIN cards c ON c.id=root.card_id AND c.version=root.card_version WHERE root.id=root.thread_id'
    +whereGuest+')'+withRoot;
  const query=(sql,params=[])=>db.query(cte+' '+sql,[...scope.params,...eligibleArgs,...binding,...(d.threadId?[d.threadId]:[]),...params]);
  const defaultFailure=async()=>{
    const [available]=await query('SELECT revision,generation FROM allowed');
    if(!available)throw missing();
    throw changed();
  };

  if(d.deleteId){
    const others='EXISTS (SELECT 1 FROM '+table+' m WHERE m.thread_id=s.thread_id AND m.id<>c.id AND '+visible('m')+')';
    const [removed]=await query('INSERT INTO '+removals+' (id,workspace_id,thread_id,hold_pin,thread_removed,role,created_at) '
      +'SELECT c.id,c.workspace_id,c.thread_id,c.id=c.thread_id AND '+others+',NOT '+others+',c.role,c.created_at '
      +'FROM selected s JOIN '+table+' c ON c.thread_id=s.thread_id AND c.workspace_id=s.workspace_id '
      +'AND c.card_id=s.card_id AND c.card_version=s.card_version AND c.generation IS s.generation '
      +'WHERE c.id=? AND '+visible('c')+(guest?" AND c.role='guest'":"")
      +' RETURNING id,thread_id,thread_removed',[d.deleteId]);
    if(!removed)return defaultFailure();
    return {deletedId:removed.id,threadId:removed.thread_id,threadRemoved:removed.thread_removed===1};
  }

  if(input===undefined){
    if(!d.cardId){
      // A single SQL snapshot gives the bounded activity markers and only the
      // name suggestions a user can actually read on currently visible cards.
      const authors="(SELECT json_group_array(author) FROM (SELECT x.author FROM pins p JOIN "+table+" x ON x.thread_id=p.thread_id WHERE "+visible('x')+" GROUP BY x.author ORDER BY MAX(x.rowid) DESC LIMIT 50))";
      const all="(SELECT json_group_array(json_object('thread_id',thread_id,'card_id',card_id,'card_version',card_version,'x',x,'y',y)) FROM (SELECT * FROM pins ORDER BY created_at DESC,id DESC LIMIT 500))";
      const [row]=await query('SELECT revision,generation,'+all+' AS markers,'+authors+' AS authors FROM allowed');
      if(!row)throw missing();
      if(guest&&row.revision!==projected.revision)throw changed();
      return {pins:JSON.parse(row.markers).map(pin),authors:JSON.parse(row.authors),shareExpiresAt:row.generation};
    }
    if(!d.threadId){
      const [row]=await query('SELECT a.generation FROM allowed a CROSS JOIN cards');
      if(!row)return defaultFailure();
      return {comments:[],shareExpiresAt:row.generation};
    }
    const rows=await query('SELECT c.*,s.audience FROM selected s JOIN '+table+' c ON c.thread_id=s.thread_id AND c.workspace_id=s.workspace_id WHERE '+visible('c')+' ORDER BY c.rowid DESC LIMIT 200');
    if(!rows.length)return defaultFailure();
    const shareExpiresAt=rows[0].audience;
    return {comments:rows.reverse().map(row=>comment(row,shareExpiresAt)),shareExpiresAt};
  }

  const role=guest?'guest':'owner', id=randomUUID();
  const subject=d.threadId
    ? 'SELECT s.workspace_id AS workspace_id,s.card_id,s.card_version,s.thread_id,s.generation,s.x,s.y,s.audience FROM selected s'
    : 'SELECT a.id AS workspace_id,c.id AS card_id,c.version AS card_version,? AS thread_id,a.generation,? AS x,? AS y,a.generation AS audience FROM allowed a CROSS JOIN cards c';
  const subjectArgs=d.threadId?[]:[id,d.x,d.y];
  const coordinates=d.threadId&&d.x!==undefined?' AND s.x=? AND s.y=?':'';
  const coordsArgs=coordinates?[d.x,d.y]:[];
  // A deleted post still counts for its original rate window. Root
  // sentinels keep their original row, so count those only in the live table.
  const postedWithin='((SELECT COUNT(*) FROM '+table+' WHERE workspace_id=s.workspace_id AND role=? AND created_at>?)'
    +' + (SELECT COUNT(*) FROM '+removals+' WHERE workspace_id=s.workspace_id AND hold_pin=0 AND role=? AND created_at>?))';
  const [created]=await query('INSERT INTO '+table+' (id,thread_id,workspace_id,card_id,card_version,generation,x,y,role,author,body,created_at) '
    +'SELECT ?,s.thread_id,s.workspace_id,s.card_id,s.card_version,s.generation,s.x,s.y,?,?,?,? FROM ('+subject+') s WHERE s.audience IS ?'
    +coordinates+' AND '+postedWithin+'<20 AND '+postedWithin+'<500'
    +' RETURNING id,thread_id,card_id,card_version,generation,x,y,role,author,body,created_at',
    [id,role,d.author,d.text,now,...subjectArgs,d.generation,...coordsArgs,role,now-60000,role,now-60000,role,now-86400000,role,now-86400000]);
  if(!created){
    const [row]=await query('SELECT audience,x,y FROM ('+subject+')',subjectArgs);
    if(!row)return defaultFailure();
    if(row.audience!==d.generation)throw problem(409,'comment_audience_changed');
    if(coordinates&&(d.x!==row.x||d.y!==row.y))throw invalid();
    throw problem(429,'comment_rate');
  }
  const receipt={comment:comment(created,d.generation)};
  if(guest)receipt.deleteKey=proofFor(secret,[workspaceId,created.card_id,created.card_version,created.thread_id,created.id,created.generation]);
  return receipt;
}
