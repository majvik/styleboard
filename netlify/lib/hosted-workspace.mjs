import { exportCardRefs,hostedExportOriginals } from './hosted-export-originals.mjs';
import { createHash,createHmac,randomUUID,timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { createHostedReview } from './hosted-review.ts';
import { anchoredHostedComments } from './hosted-card-comments.mjs';
import { hostedComments } from './hosted-comments.mjs';
import { createHostedCatalog,memberGuard } from './hosted-catalog.mjs';

export const HOSTED_BOARD_NAMES=['moodboard','styleboard'];
const idle=1800, maxBody=900_000, maxFile=96*1024*1024;
const ownerCookie='__Host-sb-hosted-editor';
const ownerCookiePolicy='; Path=/; HttpOnly; Secure; SameSite=Strict';
const lockedCookie=ownerCookie+'='+ownerCookiePolicy+'; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT';
const privateHeaders={'cache-control':'private, no-store, max-age=0','netlify-cdn-cache-control':'no-store',
  'referrer-policy':'no-referrer','x-content-type-options':'nosniff'};
const supportedMime=/^(?:image\/(?:png|jpeg|gif|webp|avif|bmp|heic|heif)|video\/(?:mp4|webm|ogg|quicktime))$/;
const dbIDPattern=/^[a-zA-Z0-9_-]{1,96}$/;
const versionPattern=/^[a-zA-Z0-9_-]{16,96}$/;
const shareKeyPattern=/^r2_[a-zA-Z0-9_-]{43}$/;
const revokerPattern=/^a2_[a-zA-Z0-9_-]{43}$/;
const snapshotSQL='SELECT revision,snapshot FROM sb_hosted_workspaces_v1 WHERE id=? AND '+memberGuard;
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
  return new Response(body===null?null:JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8',...privateHeaders,'cross-origin-resource-policy':'same-origin',...extra}});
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
async function body(request,limit=maxBody){
  if(request.headers.get('content-type')?.split(';',1)[0].trim().toLowerCase()!=='application/json'||
    (request.headers.has('content-encoding')&&request.headers.get('content-encoding')!=='identity'))throw invalid();
  const length=request.headers.get('content-length');
  if(length!==null&&!/^\d+$/.test(length))throw invalid();
  if(length!==null&&Number(length)>limit)throw problem(413,'too_large');
  if(!request.body)throw invalid();
  const reader=request.body.getReader();let size=0;const chunks=[];
  try{
    while(true){const read=await reader.read();if(read.done)break;size+=read.value.byteLength;if(size>limit){await reader.cancel();throw problem(413,'too_large');}chunks.push(read.value);}
    const parsed=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(!isObj(parsed))throw invalid();
    return parsed;
  }catch(e){if(e?.status)throw e;throw invalid();}
  finally{reader.releaseLock();}
}
const exact=(o,keys)=>isObj(o)&&Object.keys(o).every(key=>keys.includes(key));
// A password-authenticated session belongs to this deployment, not a particular
// review key. Old restricted review-editor cookies are deliberately not upgraded.
const cookieSignature=(config,payload)=>hmac(config.secret,JSON.stringify([config.origin,config.workspaceId,config.password,payload]));
function issueCookie(config,now){
  const payload=Buffer.from(JSON.stringify({w:config.workspaceId,e:now+idle,t:'owner'})).toString('base64url');
  return ownerCookie+'='+payload+'.'+cookieSignature(config,payload)+ownerCookiePolicy+'; Max-Age='+idle;
}
function ownerDeadline(config,request,now){
  const string=request.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(ownerCookie+'='))?.slice(ownerCookie.length+1);
  if(!string||string.length>600)return null;
  try{
    const [payload,sig,junk]=string.split('.');
    if(junk!==undefined||!secureEq(sig,cookieSignature(config,payload)))return null;
    const parsed=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
    return parsed.w===config.workspaceId&&parsed.t==='owner'&&Number.isSafeInteger(parsed.e)&&parsed.e>now&&parsed.e<=now+idle
      ? parsed.e : null;
  }catch{return null;}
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
const maxFrame=512*1024;
const frameMime=/^image\/(?:webp|jpeg)$/;
const digestPattern=/^[a-f0-9]{64}$/;
// Preview objects have a disjoint namespace from originals. The issuance revision
// prevents a retired key from becoming reachable after post-CAS cleanup begins.
export function frameKeyInfo(key,workspaceId){
  const prefix='hosted/'+workspaceId+'/frames/';
  if(typeof key!=='string'||!key.startsWith(prefix))return null;
  const parts=/^(0|[1-9][0-9]{0,15})-([a-f0-9]{64})-([a-f0-9-]{36})$/.exec(key.slice(prefix.length));
  return parts&&Number.isSafeInteger(Number(parts[1]))?{revision:Number(parts[1]),digest:parts[2]}:null;
}
function previewKeys(boards,workspaceId){
  const keys=new Set();
  for(const name of HOSTED_BOARD_NAMES)for(const card of boards?.[name]?.items??[]){
    const key=card?.playback?.frame?.mediaKey;
    if(frameKeyInfo(key,workspaceId))keys.add(key);
  }
  return keys;
}
function playbackState(value,workspaceId,previousFrames,freshMedia,baseRevision){
  if(!exact(value,['autoplay','position','x','y','frame']))throw invalid();
  const playback={};
  if(value.autoplay!==undefined){
    if(typeof value.autoplay!=='boolean')throw invalid();
    playback.autoplay=value.autoplay;
  }
  for(const field of ['position','x','y']){
    const n=optionalNumber(value,field,0,100_000_000);
    if(n!==undefined)playback[field]=n;
  }
  if(value.frame!==undefined){
    const frame=value.frame;
    if(!exact(frame,['url','digest','mediaKey'])||frame.url!==''||typeof frame.digest!=='string')throw invalid();
    const info=frameKeyInfo(frame.mediaKey,workspaceId);
    if(!info||info.digest!==frame.digest)throw invalid();
    if(!previousFrames.has(frame.mediaKey)){
      if(info.revision!==baseRevision)throw problem(409,'stale_frame');
      freshMedia.add(frame.mediaKey);
    }
    playback.frame={url:'',mediaKey:frame.mediaKey,digest:frame.digest};
  }
  return playback;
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
export function sanitizeHostedSnapshot(snapshot,workspaceId,previous,baseRevision=0){
  if(!exact(snapshot,HOSTED_BOARD_NAMES))throw invalid();
  const freshMedia=new Set(), result={};
  const previousFrames=previewKeys(previous,workspaceId);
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
      if(item.playback!==undefined&&kind!=='image')
        output.playback=playbackState(item.playback,workspaceId,previousFrames,freshMedia,baseRevision);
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
  const [row]=await db.query(snapshotSQL,[config.workspaceId,config.anchorId]);
  if(!row||!Number.isSafeInteger(row.revision)||row.revision<0)throw unavailable();
  let snapshot;try{snapshot=JSON.parse(row.snapshot);}catch{throw unavailable();}
  for(const board of HOSTED_BOARD_NAMES){
    const entry=snapshot?.[board];
    if(!entry||!Array.isArray(entry.items)||!entry.items.every(x=>dbIDPattern.test(x?.id||'')&&versionPattern.test(x?.version||'')&&(x?.mediaKey===undefined||mediaKey(x.mediaKey,config.workspaceId))))throw unavailable();
    try{canvas(board,entry);}catch{throw unavailable();}
  }
  return {workspaceId:config.workspaceId,revision:row.revision,boards:snapshot};
}
function ownerView(state){
  const boards={};
  for(const board of HOSTED_BOARD_NAMES){
    const items=state.boards[board].items.map(item=>{
      const link='/.netlify/functions/hosted-workspace?op=media&board='+board+'&id='+encodeURIComponent(item.id)
        +'&workspace='+encodeURIComponent(state.workspaceId);
      const copy={...item};
      if(item.mediaKey)copy.url=link;
      const frame=item.playback?.frame;
      if(frame){
        const valid=frameKeyInfo(frame.mediaKey,state.workspaceId);
        copy.playback={...item.playback,frame:valid&&valid.digest===frame.digest
          ?{mediaKey:frame.mediaKey,digest:frame.digest,url:link+'&frame='+valid.digest}:undefined};
      }
      return copy;
    });
    boards[board]={...state.boards[board],items};
  }
  return {...state,boards};
}
async function limitLogin(config,db,ip,now){
  if(typeof ip!=='string'||!isIP(ip))throw unavailable();
  const bucket=Math.floor(now/600);
  const who=hmac(config.secret,JSON.stringify(['login',config.origin,config.workspaceId,ip,bucket]));
  const rows=await db.query(
    'INSERT INTO sb_hosted_login_rate_v1 (key,bucket,attempts) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 WHERE attempts<8 RETURNING attempts',[who,bucket]);
  if(!rows.length)throw problem(429,'rate_limited');
  if(rows[0].attempts===1)await db.query('DELETE FROM sb_hosted_login_rate_v1 WHERE bucket<?',[bucket-3]);
}
export function createHostedWorkspace({env,db,r2,r2ForWorkspace,now=nowSec}){
  const config=hostedConfiguration(env);
  const anchorId=config?.workspaceId;
  const catalog=config&&db?createHostedCatalog({db,anchor:anchorId,now}):null;
  const review=config&&db?createHostedReview({query:db.query,now:()=>now()*1000,anchorId}):null;
  const storage=id=>r2ForWorkspace?r2ForWorkspace(id):r2;
  return async function handle(request,context={}){
    try{
      if(!config||!db||!catalog||!review)throw unavailable();
      const url=new URL(request.url), op=url.searchParams.get('op')||'session';
      if(url.origin!==config.origin)throw problem(403,'origin');
      const auth=bearer(request,shareKeyPattern), time=now();
      const ownerExpiry=ownerDeadline(config,request,time),haveSession=ownerExpiry!==null;
      const isGet=request.method==='GET';
      if(!isGet&&request.method!=='POST')throw problem(405,'method');
      const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
      if((origin!==null&&origin!==config.origin)||(!isGet&&origin!==config.origin)||
        (site!==null&&site!=='same-origin'&&site!=='none'))throw problem(403,'origin');
      if(op==='session'&&isGet)return safeResponse(haveSession
        ? {status:'editor',expiresAt:ownerExpiry*1000,serverTime:time*1000} : {status:'gate'});
      if(op==='lock'&&!isGet){
        if(!exact(await body(request),[]))throw invalid();
        // Same-origin and idempotent, even if the browser cookie already expired.
        // No data deletion or server-side renewal occurs on a browser lock.
        return safeResponse(null,204,{'set-cookie':lockedCookie});
      }
      if((op==='unlock'||op==='review-unlock')&&!isGet){
        const parsed=await body(request);
        if(!exact(parsed,['password'])||typeof parsed.password!=='string'||parsed.password.length>1024)throw invalid();
        if(op==='review-unlock'){
          if(!auth)throw gone();
          // Browser startup can resume an existing owner, but a review
          // capability alone never authenticates or renews an owner cookie.
          if(parsed.password===''){
            if(!haveSession)throw denied();
            const live=await review.resolve(auth);
            return safeResponse({scope:'editor',workspaceId:live.workspaceId});
          }
        }
        await limitLogin(config,db,context.ip,time);
        if(!secureEq(parsed.password,config.password))throw problem(401,'bad_password');
        const headers={'set-cookie':issueCookie(config,time)};
        if(op==='review-unlock'){
          const live=await review.resolve(auth);
          return safeResponse({scope:'editor',workspaceId:live.workspaceId},200,headers);
        }
        const workspace=ownerView(await loadWorkspace(db,{workspaceId:anchorId,anchorId}));
        return safeResponse({scope:'editor',workspace,expiresAt:(time+idle)*1000,serverTime:time*1000},200,headers);
      }
      if(op==='comments'||op==='review-comments'){
        const guest=op==='review-comments';
        if(guest&&!auth)throw gone();
        if(!guest&&!haveSession)throw denied();
        if(!guest&&request.headers.has('authorization'))throw problem(403,'forbidden');
        const workspaceId=url.searchParams.get('workspace');
        const selectors=['board','cardId','cardVersion','threadId'];
        const keys=isGet?['op','workspace',...selectors]:['op','workspace'];
        if(!dbIDPattern.test(workspaceId||'')||[...url.searchParams.keys()].some(k=>!keys.includes(k)||url.searchParams.getAll(k).length!==1))throw invalid();
        const access=guest?{readKey:auth}:{ownerUntil:ownerExpiry*1000};
        const input=isGet?undefined:await body(request,16_384);
        const target=Object.fromEntries(selectors.filter(k=>url.searchParams.has(k)).map(k=>[k,url.searchParams.get(k)]));
        const anchored=Object.keys(target).length>0||input?.board==='moodboard';
        const params={db,review,workspaceId,access,input,target,now:now()*1000,secret:config.secret};
        const service=anchored?anchoredHostedComments:hostedComments;
        return safeResponse(await service(params),isGet?200:201);
      }
      if(op==='review-status'&&isGet){
        if(!auth)throw gone();
        const live=await review.resolve(auth);
        return safeResponse({valid:true,editor:haveSession,expiresAt:live.expiresAt,...(haveSession?{workspaceId:live.workspaceId}:{})});
      }
      if(op==='review-read'&&isGet){
        if(!auth)throw gone();
        const view=await review.readForSigning(auth),boards=view.snapshot;
        const remaining=Math.floor(Date.parse(view.expiresAt)/1000)-now();
        if(remaining<=0)throw gone();
        const media=storage(view.workspaceId);
        let signedPrivate=false;
        for(const board of HOSTED_BOARD_NAMES)await Promise.all(boards[board].items.map(async item=>{
          item.url=publicReference(item.url)||'';
          const scopedKey=view.privateKeys.get(board+':'+item.id);
          if(media&&item.privateMedia===true&&mediaKey(scopedKey,view.workspaceId)){
            signedPrivate=true;
            item.url=await media.read(scopedKey,Math.min(120,remaining));
          }
        }));
        const {revision,workspaceId,expiresAt}=view;
        // Do not release prepared capabilities if the owner closed the link,
        // archived the workspace, or replaced a source while signing.
        if(signedPrivate&&(await review.resolve(auth,workspaceId)).revision!==revision)throw problem(409,'review_changed');
        return safeResponse({workspaceId,revision,expiresAt,boards,includePrivateMedia:view.includePrivateMedia===true});
      }
      if(op==='review-save'&&!isGet){
        if(!auth)throw gone();
        const payload=await body(request);
        const result=await review.save(auth,payload);
        return safeResponse({...result,applied:result.approved.length});
      }
      if(op==='revoke-review'&&!isGet){
        const token=bearer(request,revokerPattern);
        if(!token)throw gone();
        await review.revoke(token);return safeResponse(null,204);
      }
      // A review capability grants only the operations above. Compatibility for
      // older linked-editor routes still requires the new full owner session.
      const linked=op.startsWith('review-')||url.searchParams.get('link')==='1';
      if(linked&&!auth)throw gone();
      if(!haveSession)throw denied();
      const link=linked?await review.resolve(auth):null;
      if(op==='owner-catalog'&&isGet)return safeResponse(await catalog.read());
      if(op==='project-action'&&!isGet)return safeResponse(await catalog.action(await body(request)));
      if(url.searchParams.getAll('workspace').length>1)throw invalid();
      const requested=url.searchParams.get('workspace');
      if(link&&requested!==null&&requested!==link.workspaceId)throw gone();
      const workspaceId=await catalog.valid(link?.workspaceId??requested??anchorId);
      const scoped={workspaceId,anchorId};
      if(op==='owner-revoke-review'&&!isGet){
        if(!requested||linked)throw invalid();
        await catalog.revoke(workspaceId,await body(request));return safeResponse(null,204);
      }
      if((op==='workspace'||op==='review-workspace')&&isGet){
        return safeResponse({workspace:ownerView(await loadWorkspace(db,scoped))});
      }
      if(op==='export-originals'){
        if(isGet)throw problem(405,'method');
        if(linked||request.headers.has('authorization'))throw problem(403,'forbidden');
        if(!requested||url.searchParams.size!==2||url.searchParams.getAll('op').length!==1)throw invalid();
        const refs=exportCardRefs(await body(request));
        if(!refs)throw invalid();
        const originals=await hostedExportOriginals({refs,workspace:workspaceId,media:storage(workspaceId),
          load:()=>loadWorkspace(db,scoped),env});
        return safeResponse({originals});
      }
      if(op==='media'&&isGet){
        const board=url.searchParams.get('board'),id=url.searchParams.get('id');
        if(!boardKey(board)||!dbIDPattern.test(id||''))throw invalid();
        const current=await loadWorkspace(db,scoped);
        const selected=current.boards[board].items.find(x=>x.id===id);
        const media=storage(workspaceId);
        if(url.searchParams.has('frame')){
          const frame=selected?.playback?.frame;
          const info=frameKeyInfo(frame?.mediaKey,workspaceId);
          if(!media||!info||info.digest!==frame.digest||info.digest!==url.searchParams.get('frame'))throw gone();
          return new Response(null,{status:302,headers:{location:await media.read(frame.mediaKey),...privateHeaders}});
        }
        if(!selected?.mediaKey||!media)throw unavailable();
        return new Response(null,{status:302,headers:{location:await media.read(selected.mediaKey),...privateHeaders}});
      }
      if((op==='upload' || op==='review-upload')&&!isGet){
        const input=await body(request), media=storage(workspaceId);
        if(!media||!exact(input,['type','bytes','frameDigest'])||!supportedMime.test(input.type||'')||!Number.isSafeInteger(input.bytes)||input.bytes<1||input.bytes>maxFile)throw invalid();
        let prefix='hosted/'+workspaceId+'/';
        if(input.frameDigest!==undefined){
          if(!frameMime.test(input.type)||input.bytes>maxFrame||typeof input.frameDigest!=='string'||!digestPattern.test(input.frameDigest))throw invalid();
          const current=await loadWorkspace(db,scoped);
          prefix+='frames/'+current.revision+'-'+input.frameDigest+'-';
        }
        const key=prefix+randomUUID();
        return safeResponse({mediaKey:key,uploadUrl:await media.write(key,input.type,input.bytes)});
      }
      if((op==='save' || op==='review-edit-save')&&!isGet){
        const input=await body(request);
        if(!exact(input,['baseRevision','boards'])||!Number.isSafeInteger(input.baseRevision)||input.baseRevision<0)throw invalid();
        const previous=await loadWorkspace(db,scoped);
        if(previous.revision!==input.baseRevision)throw problem(409,'stale_revision');
        const updated=sanitizeHostedSnapshot(input.boards,workspaceId,previous.boards,previous.revision);
        const media=storage(workspaceId);
        if(updated.freshMedia.length&&!media)throw unavailable();
        // Metadata validation is read-only. Bound concurrency to avoid a
        // serial round trip for every card without flooding the bucket.
        for(let offset=0;offset<updated.freshMedia.length;offset+=8){
          await Promise.all(updated.freshMedia.slice(offset,offset+8).map(async key=>{
            const metadata=await media.head(key);
            if(!metadata||!supportedMime.test(metadata.type||'')||!Number.isSafeInteger(metadata.bytes)||metadata.bytes<1||metadata.bytes>maxFile)throw invalid();
            if(frameKeyInfo(key,workspaceId)&&(!frameMime.test(metadata.type)||metadata.bytes>maxFrame))throw invalid();
          }));
        }
        const serialized=JSON.stringify(updated.snapshot);
        if(Buffer.byteLength(serialized)>maxBody)throw problem(413,'too_large');
        const g=linked?review.editorGuard(auth,workspaceId,now()*1000):null;
        const rows=await db.query('UPDATE sb_hosted_workspaces_v1 SET snapshot=?,revision=revision+1,updated_at=? WHERE id=? AND revision=? AND '+memberGuard+(g?' AND '+g.sql:'')+' RETURNING revision',
          [serialized,now()*1000,workspaceId,previous.revision,anchorId,...(g?.params??[])]);
        if(!rows.length){if(linked)await review.resolve(auth,workspaceId);throw problem(409,'stale_revision');}
        // Removal is best effort, after durable CAS only. A never-committed upload
        // is not safe to collect here: another editor may still be staging it.
        if(media?.retireFrames){
          const live=previewKeys(updated.snapshot,workspaceId);
          const retired=[...previewKeys(previous.boards,workspaceId)].filter(key=>!live.has(key));
          if(retired.length){
            try{await media.retireFrames(retired);}catch{/* The board is already saved. */}
          }
        }
        return safeResponse({workspace:{workspaceId,revision:rows[0].revision,boards:updated.snapshot}});
      }
      if(op==='publish-review'&&!isGet){
        if(linked)throw problem(403,'forbidden');
        const payload=await body(request);
        if(!exact(payload,['includePrivateMedia','revision'])||typeof payload.includePrivateMedia!=='boolean'||!Number.isSafeInteger(payload.revision)||payload.revision<0)throw invalid();
        return safeResponse(await review.publish(workspaceId,payload),201);
      }
      throw problem(404,'not_found');
    }catch(error){return responseError(error);}
  };
}
