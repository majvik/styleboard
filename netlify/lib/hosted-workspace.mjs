import { createHash,createHmac,randomUUID,timingSafeEqual } from 'node:crypto';
import { createHostedReview } from './hosted-review.ts';

export const HOSTED_BOARD_NAMES=['moodboard','styleboard'];
const idle=1800, maxBody=900_000, maxFile=96*1024*1024;
const ownerCookie='__Host-sb-hosted-editor', reviewCookie='__Host-sb-hosted-review';
const supportedMime=/^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|heic|heif)|video\/(?:mp4|webm|ogg|quicktime))$/;
const dbIDPattern=/^[a-zA-Z0-9_-]{1,96}$/;
const versionPattern=/^[a-zA-Z0-9_-]{16,96}$/;
const shareKeyPattern=/^r2_[a-zA-Z0-9_-]{43}$/;
const revokerPattern=/^a2_[a-zA-Z0-9_-]{43}$/;
const snapshotSQL='SELECT revision,snapshot FROM sb_hosted_workspaces_v1 WHERE id=?';
const hash=x=>createHash('sha256').update(x).digest();
const secureEq=(a,b)=>typeof a==='string'&&typeof b==='string'&&timingSafeEqual(hash(a),hash(b));
const hmac=(secret,val)=>createHmac('sha256',secret).update(val).digest('base64url');
const nowSec=()=>Math.floor(Date.now()/1000);
const boardKey=key=>HOSTED_BOARD_NAMES.includes(key);
const isObj=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
function problem(status,code,error){return Object.assign(Error(error),{status,code});}
const unavailable=()=>problem(503,'unavailable','Cloud project is unavailable. Your draft was not changed.');
const denied=()=>problem(401,'unauthorized','Enter the project password to continue.');
const invalid=()=>problem(400,'invalid','This request contains invalid values.');
const gone=()=>problem(404,'link_closed','This review link is unavailable.');
function safeResponse(body,status=200,extra={}){
  return new Response(body===null?null:JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'private, no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff',...extra}});
}
function responseError(e){
  const known={400:'This request contains invalid values.',401:'Enter the project password to continue.',403:'This request is not allowed.',404:'This review link is unavailable.',405:'This request method is not allowed.',422:'This review request is invalid.',409:'Cloud changed. Your draft remains on this device.',413:'This board or attachment exceeds the permitted size.',429:'Too many attempts. Wait and try again.',503:'Cloud is unavailable. Your draft remains on this device.'};
  const status=known[e?.status]?e.status:503;
  const code=typeof e?.code==='string'&&/^[a-z_]{1,48}$/.test(e.code)?e.code:(status===503?'unavailable':'request_rejected');
  return safeResponse({code,error:known[status]},status);
}
export function hostedConfiguration(env){
  const {STYLEBOARD_HOSTED_ORIGIN:origin,STYLEBOARD_HOSTED_WORKSPACE_ID:workspaceId,STYLEBOARD_HOSTED_SESSION_SECRET:secret,WRITE_PASSWORD:password}=env;
  let url;try{url=new URL(origin);}catch{return null;}
  if(url.protocol!=='https:'||url.origin!==origin||!dbIDPattern.test(workspaceId||'')||typeof secret!=='string'||secret.length<32||!password)return null;
  return {origin,workspaceId,secret,password};
}
async function body(request){
  if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw invalid();
  if(Number(request.headers.get('content-length'))>maxBody)throw problem(413,'too_large');
  if(!request.body)throw invalid();
  const reader=request.body.getReader();let size=0;const chunks=[];
  try{
    while(true){const read=await reader.read();if(read.done)break;size+=read.value.byteLength;if(size>maxBody){await reader.cancel();throw problem(413,'too_large');}chunks.push(read.value);}
    const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!isObj(parsed))throw invalid();
    return parsed;
  }catch(e){if(e?.status)throw e;throw invalid();}
}
const exact=(o,keys)=>isObj(o)&&Object.keys(o).every(key=>keys.includes(key));
function issueCookie(config,type,now,token=''){
  const payload=Buffer.from(JSON.stringify({w:config.workspaceId,e:now+idle,t:type,k:token?hash(token).toString('base64url'):''})).toString('base64url');
  const key=type==='review-editor'?reviewCookie:ownerCookie;
  return key+'='+payload+'.'+hmac(config.secret,payload)+'; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age='+idle;
}
function hasSession(config,request,type,now,token=''){
  const key=type==='review-editor'?reviewCookie:ownerCookie;
  const string=request.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(key+'='))?.slice(key.length+1);
  if(!string||string.length>600)return false;
  try{
    const [payload,sig,junk]=string.split('.');
    if(junk!==undefined||!secureEq(sig,hmac(config.secret,payload)))return false;
    const parsed=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    return parsed.w===config.workspaceId&&parsed.t===type&&Number.isSafeInteger(parsed.e)&&parsed.e>now&&parsed.e<=now+idle
      &&parsed.k===(token?hash(token).toString('base64url'):'');
  }catch{return false;}
}
function bearer(request,regexp){
  const token=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]+)$/)?.[1]||'';
  return regexp.test(token)?token:'';
}
function publicReference(value){
  if(typeof value!=='string'||value.length>3072)return null;
  try{
    const u=new URL(value), h=u.hostname.toLowerCase();
    return u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&!u.search&&h.includes('.')&&!/^[0-9.[\]:]+$/.test(h)&&
      !/\.(?:local|lan|internal|localhost|test|invalid|onion|arpa|home)$/.test(h)?u.href:null;
  }catch{return null;}
}
function editorReference(value){
  if(typeof value!=='string'||value.length>3072)return null;
  try{const u=new URL(value);return /^https?:$/.test(u.protocol)&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
function mediaKey(value,workspace){
  return typeof value==='string'&&value.startsWith('hosted/'+workspace+'/')&&/^[a-f0-9-]{36}$/.test(value.slice(('hosted/'+workspace+'/').length))?value:null;
}
function canvas(board,entry){
  if(!isObj(entry)||!Number.isSafeInteger(entry.width)||!Number.isSafeInteger(entry.height)||entry.width<1000||entry.height<1000||entry.width>65536||entry.height>65536)throw invalid();
  if(board==='moodboard'?entry.width*9!==entry.height*16:entry.width!==entry.height||entry.width<1920)throw invalid();
  return {width:entry.width,height:entry.height};
}
function optionalNumber(item,key,min,max){
  if(item[key]===undefined||item[key]===null)return undefined;
  const v=item[key];if(!Number.isFinite(v)||v<min||v>max)throw invalid();return v;
}
export function sanitizeHostedSnapshot(snapshot,workspaceId,previous){
  if(!exact(snapshot,HOSTED_BOARD_NAMES))throw invalid();
  const freshMedia=new Set(), result={};
  for(const board of HOSTED_BOARD_NAMES){
    const entry=snapshot[board],dimensions=canvas(board,entry);
    if(!Array.isArray(entry.items))throw invalid();
    const old=new Map((previous?.[board]?.items||[]).map(x=>[x.id,x]));
    const ids=new Set(), seenOldMedia=new Set([...old.values()].map(x=>x.mediaKey).filter(Boolean));
    if(entry.items.length>100&&(old.size<=100||entry.items.some(x=>!old.has(x?.id))))throw problem(413,'board_card_limit');
    const items=entry.items.map(item=>{
      if(!isObj(item)||!dbIDPattern.test(item.id||'')||ids.has(item.id)||!['image','video','site'].includes(item.kind))throw invalid();
      ids.add(item.id);
      const {id,kind,gx,gy,gw,gh}=item;
      if(![gx,gy,gw,gh].every(Number.isSafeInteger)||gx<0||gy<0||gw<1||gh<1||gx+gw>Math.floor(dimensions.width/16)||gy+gh>Math.floor(dimensions.height/16))throw invalid();
      const scoped=mediaKey(item.mediaKey,workspaceId);
      if(item.mediaKey!==undefined&&!scoped||scoped&&kind==='site')throw invalid();
      const url=scoped?'':editorReference(item.url);if(url===null)throw invalid();
      if(scoped&&!seenOldMedia.has(scoped))freshMedia.add(scoped);
      const prior=old.get(id), same=prior?.kind===kind&&prior.url===url&&prior.mediaKey=== (scoped||undefined);
      const version=same&&versionPattern.test(prior.version||'')?prior.version:randomUUID();
      const output={id,kind,url,gx,gy,gw,gh,version,approved:item.approved===true};
      if(scoped)output.mediaKey=scoped;
      for(const key of ['natW','natH','natR']){
        const val=optionalNumber(item,key,1e-8,1000000);if(val!==undefined)output[key]=val;
      }
      if(item.mediaView!==undefined){
        const v=item.mediaView;
        if(!isObj(v)||!Number.isInteger(v.zoom)||v.zoom<50||v.zoom>300||![v.x,v.y].every(x=>Number.isFinite(x)&&Math.abs(x)<=100))throw invalid();
        output.mediaView={zoom:v.zoom,x:v.x,y:v.y};
      }
      return output;
    });
    result[board]={...dimensions,items};
  }
  return {snapshot:result,freshMedia:[...freshMedia]};
}
async function loadWorkspace(db,config){
  const [row]=await db.query(snapshotSQL,[config.workspaceId]);
  if(!row||!Number.isSafeInteger(row.revision)||row.revision<0)throw unavailable();
  let snapshot;try{snapshot=JSON.parse(row.snapshot);}catch{throw unavailable();}
  for(const board of HOSTED_BOARD_NAMES){
    const entry=snapshot?.[board];
    if(!entry||!Array.isArray(entry.items)||!entry.items.every(x=>dbIDPattern.test(x?.id||'')&&versionPattern.test(x?.version||'')&&(x?.mediaKey===undefined||mediaKey(x.mediaKey,config.workspaceId))))throw unavailable();
    try{canvas(board,entry);}catch{throw unavailable();}
  }
  return {workspaceId:config.workspaceId,revision:row.revision,boards:snapshot};
}
async function ownerView(state,mode,r2,remaining=120){
  const boards={};
  for(const board of HOSTED_BOARD_NAMES){
    const items=await Promise.all(state.boards[board].items.map(async item=>{
      if(!item.mediaKey)return {...item};
      if(mode==='review-editor'){
        if(!r2)return {...item,url:''};
        return {...item,url:await r2.read(item.mediaKey,remaining)};
      }
      return {...item,url:'/.netlify/functions/hosted-workspace?op=media&board='+board+'&id='+encodeURIComponent(item.id)};
    }));
    boards[board]={...state.boards[board],items};
  }
  return {...state,boards};
}
async function limitLogin(config,db,ip,now){
  if(typeof ip!=='string'||!ip||ip.length>100)throw unavailable();
  const bucket=Math.floor(now/600);
  const who=hmac(config.secret,'login:'+ip+':'+bucket);
  const rows=await db.query(
    'INSERT INTO sb_hosted_login_rate_v1 (key,bucket,attempts) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 WHERE attempts<8 RETURNING attempts',[who,bucket]);
  if(!rows.length)throw problem(429,'rate_limited');
  if(rows[0].attempts===1)await db.query('DELETE FROM sb_hosted_login_rate_v1 WHERE bucket<?',[bucket-3]);
}
export function createHostedWorkspace({env,db,r2,now=nowSec}){
  const config=hostedConfiguration(env);
  const review=config&&db?createHostedReview({query:db.query,now:()=>now()*1000}):null;
  return async function handle(request,context={}){
    try{
      if(!config||!db)throw unavailable();
      const url=new URL(request.url), op=url.searchParams.get('op')||'session';
      if(url.origin!==config.origin)throw problem(403,'origin');
      const auth=bearer(request,shareKeyPattern), time=now();
      const linked=op.startsWith('review-')||url.searchParams.get('link')==='1';
      const scope=linked?'review-editor':'owner';
      const haveSession=hasSession(config,request,scope,time,linked?auth:'');
      const requireOwner=async()=>{
        if(linked&&(!auth||!review))throw gone();
        if(linked)await review.resolve(auth,config.workspaceId);
        if(!haveSession)throw denied();
      };
      const isGet=request.method==='GET';
      if(!isGet&&request.method!=='POST')throw problem(405,'method');
      if(!isGet&&request.headers.get('origin')!==config.origin)throw problem(403,'origin');
      if(op==='session'&&isGet)return safeResponse({status:haveSession?'editor':'gate'});
      if((op==='unlock'||op==='review-unlock')&&!isGet){
        const parsed=await body(request);if(!exact(parsed,['password'])||typeof parsed.password!=='string'||parsed.password.length>1024)throw invalid();
        let expiresAt;
        if(op==='review-unlock'){if(!auth||!review)throw gone();expiresAt=(await review.resolve(auth,config.workspaceId)).expiresAt;}
        if(!haveSession){
          await limitLogin(config,db,context.ip,time);
          if(!secureEq(parsed.password,config.password))throw problem(401,'bad_password');
        }
        const workspace=await ownerView(await loadWorkspace(db,config),scope,r2,expiresAt?Math.min(120,Math.floor(Date.parse(expiresAt)/1000)-time):120);
        return safeResponse({scope:'editor',workspace},200,{'set-cookie':issueCookie(config,scope,time,linked?auth:'')});
      }
      if(op==='review-status'&&isGet){
        if(!auth||!review)throw gone();
        const live=await review.resolve(auth,config.workspaceId);return safeResponse({valid:true,editor:haveSession,expiresAt:live.expiresAt});
      }
      if(op==='review-read'&&isGet){
        if(!auth||!review)throw gone();
        const view=await review.readForSigning(auth,config.workspaceId),boards=view.snapshot;
        const remaining=Math.floor(Date.parse(view.expiresAt)/1000)-now();
        if(remaining<=0)throw gone();
        for(const board of HOSTED_BOARD_NAMES)await Promise.all(boards[board].items.map(async item=>{
          item.url=publicReference(item.url)||'';
          const scopedKey=view.privateKeys.get(board+':'+item.id);
          if(r2&&item.privateMedia===true&&scopedKey)item.url=await r2.read(scopedKey,Math.min(120,remaining));
        }));
        const {revision,workspaceId,expiresAt}=view;
        return safeResponse({workspaceId,revision,expiresAt,boards,includePrivateMedia:view.includePrivateMedia===true});
      }
      if(op==='review-save'&&!isGet){
        if(!auth||!review)throw gone();
        const payload=await body(request);
        const result=await review.save(auth,payload,config.workspaceId);
        return safeResponse({...result,applied:result.approved.length});
      }
      if(op==='revoke-review'&&!isGet){
        const token=bearer(request,revokerPattern);
        if(!token||!review)throw gone();
        await review.revoke(token,config.workspaceId);return safeResponse(null,204);
      }
      await requireOwner();
      if((op==='workspace'||op==='review-workspace')&&isGet){
        const limit=linked?Math.ceil(Date.parse((await review.resolve(auth,config.workspaceId)).expiresAt)/1000)-now():120;
        return safeResponse({workspace:await ownerView(await loadWorkspace(db,config),scope,r2,Math.min(120,limit))});
      }
      if(op==='media'&&isGet){
        const board=url.searchParams.get('board'),id=url.searchParams.get('id');
        if(!boardKey(board)||!dbIDPattern.test(id||''))throw invalid();
        const current=await loadWorkspace(db,config);
        const selected=current.boards[board].items.find(x=>x.id===id);
        if(!selected?.mediaKey||!r2)throw unavailable();
        return new Response(null,{status:302,headers:{location:await r2.read(selected.mediaKey),'cache-control':'private, no-store','referrer-policy':'no-referrer'}});
      }
      if((op==='upload' || op==='review-upload')&&!isGet){
        const input=await body(request);
        if(!r2||!exact(input,['type','bytes'])||!supportedMime.test(input.type||'')||!Number.isSafeInteger(input.bytes)||input.bytes<1||input.bytes>maxFile)throw invalid();
        const key='hosted/'+config.workspaceId+'/'+randomUUID();
        return safeResponse({mediaKey:key,uploadUrl:await r2.write(key,input.type,input.bytes)});
      }
      if((op==='save' || op==='review-edit-save')&&!isGet){
        const input=await body(request);
        if(!exact(input,['baseRevision','boards'])||!Number.isSafeInteger(input.baseRevision)||input.baseRevision<0)throw invalid();
        const previous=await loadWorkspace(db,config);
        if(previous.revision!==input.baseRevision)throw problem(409,'stale_revision');
        const updated=sanitizeHostedSnapshot(input.boards,config.workspaceId,previous.boards);
        for(const key of updated.freshMedia){
          if(!r2)throw unavailable();
          const metadata=await r2.head(key);
          if(!metadata||!supportedMime.test(metadata.type||'')||!Number.isSafeInteger(metadata.bytes)||metadata.bytes<1||metadata.bytes>maxFile)throw invalid();
        }
        const serialized=JSON.stringify(updated.snapshot);
        if(Buffer.byteLength(serialized)>maxBody)throw problem(413,'too_large');
        let guard='', guardParams=[];
        if(linked){
          // Review credentials are revalidated at the same write statement, not
          // only at cookie issuance or the earlier read before R2 checks.
          const g=review.editorGuard(auth,config.workspaceId,now()*1000);
          guard=' AND '+g.sql;guardParams=g.params;
        }
        const rows=await db.query('UPDATE sb_hosted_workspaces_v1 SET snapshot=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?'+guard+' RETURNING revision',
          [serialized,time,config.workspaceId,previous.revision,...guardParams]);
        if(!rows.length){if(linked)await review.resolve(auth,config.workspaceId);throw problem(409,'stale_revision');}
        // The acknowledged D1 save is authoritative. A signing outage after commit
        // must not masquerade as a failed save.
        return safeResponse({workspace:{workspaceId:config.workspaceId,revision:rows[0].revision,boards:updated.snapshot}});
      }
      if(op==='publish-review'&&!isGet){
        if(linked||!review)throw problem(403,'forbidden');
        const payload=await body(request);
        if(!exact(payload,['includePrivateMedia','revision'])||typeof payload.includePrivateMedia!=='boolean'||!Number.isSafeInteger(payload.revision)||payload.revision<0)throw invalid();
        return safeResponse(await review.publish(config.workspaceId,payload),201);
      }
      throw problem(404,'not_found');
    }catch(error){return responseError(error);}
  };
}
