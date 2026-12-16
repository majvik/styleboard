import type { Scope as CommentScope } from './comment-anchors';
import type { ProjectCatalog,Workspace } from './projects';
import { isLocalFrame,isPlaybackBlob,isPlaybackDigest,playbackDigest,playbackFields,type PlaybackState } from './media-playback.ts';
export { playbackFields } from './media-playback.ts';
export type HostedBoardKey = 'moodboard' | 'styleboard';
export type HostedCard = { id:string; kind:'image'|'video'|'site'; url:string; gx:number; gy:number; gw:number; gh:number;
  version?:string; mediaKey?:string; approved?:boolean; natW?:number; natH?:number; natR?:number;
  mediaView?:{zoom:number;x:number;y:number}; playback?:PlaybackState };
export type HostedBoard = {width:number;height:number;items:HostedCard[]};
export type HostedWorkspace = {workspaceId:string;revision:number;boards:Record<HostedBoardKey,HostedBoard>};
export type HostedApproval = {board:HostedBoardKey;id:string;version:string};
export type HostedEditorState = {workspace:HostedWorkspace; readKey?:string; pending?:HostedApproval[]; board?:HostedBoardKey;};
export type HostedCatalogWorkspace = Workspace & {revision:number; shareActive?:boolean;shareExpiresAt?:number|null};
export type HostedCatalog = Omit<ProjectCatalog,'workspaces'> & {workspaces:HostedCatalogWorkspace[]};
export type HostedCatalogReply = {catalog:HostedCatalog;anchorId:string;workspaceId?:string;};
export type HostedOwnerState = HostedCatalogReply & {initial:HostedEditorState};
export type HostedCatalogAction =
  | {kind:'new-project';name:string}
  | {kind:'new-workspace';name:string;projectId:string|null}
  | {kind:'rename-project'|'rename-workspace'|'delete-workspace';id:string;name:string;revision?:number}
  | {kind:'move-workspace';id:string;projectId:string|null}
  | {kind:'pin-project'|'pin-workspace'|'remove-project'|'archive-project-workspaces'|'archive-workspace'|'restore-workspace';id:string};

export type WorkspaceStorage = Pick<Storage,'getItem'|'setItem'|'removeItem'>;
export const HOSTED_BOARDS:HostedBoardKey[]=['moodboard','styleboard'];
const API='/.netlify/functions/hosted-workspace';
const ownerID=/^[A-Za-z0-9_-]{1,96}$/;
const reviewKeyPattern=/^r2_[A-Za-z0-9_-]{43}$/;
const revokerPattern=/^a2_[A-Za-z0-9_-]{43}$/;
export class HostedRequestError extends Error {
  readonly code:string; readonly status:number;
  constructor(code:string,status:number) { super(code); this.code=code;this.status=status; }
}
/** Stop an unresponsive request and body read without reporting an unknown mutation as success. */
export async function withHostedDeadline<T>(run:(signal:AbortSignal)=>Promise<T>,ms:number):Promise<T> {
  const controller=new AbortController();
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([run(controller.signal),new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{reject(new HostedRequestError('timeout',408));controller.abort();},ms);
    })]);
  }finally{clearTimeout(timer);}
}
export async function hostedRequest<T=unknown>(action:string,payload?:unknown,readKey?:string,workspaceId?:string,commentScope?:CommentScope):Promise<T> {
  const scoped=workspaceId!==undefined?encodeURIComponent(workspaceId):'';
  if(workspaceId!==undefined&&!ownerID.test(workspaceId))throw new HostedRequestError('invalid_scope',400);
  const commentParams=commentScope
    ? '&'+new URLSearchParams(Object.entries(commentScope).filter((entry):entry is [string,string]=>typeof entry[1]==='string')).toString() : '';
  return withHostedDeadline(async signal=>{
    const response=await fetch(API+'?op='+encodeURIComponent(action)+(scoped?'&workspace='+scoped:'')+commentParams,{
      method:payload===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal,
      ...(payload===undefined?{}:{body:JSON.stringify(payload)}),
      headers:{...(payload===undefined?{}:{'Content-Type':'application/json'}),...(readKey?{Authorization:'Bearer '+readKey}:{})},
    });
    if(response.status===204)return undefined as T;
    const type=response.headers.get('content-type')||'';
    const result=type.includes('application/json')?await response.json():null;
    if(!response.ok||!result || typeof result!=='object')throw new HostedRequestError(result?.code||'unavailable',response.status);
    return result as T;
  },payload===undefined?15_000:30_000);
}
export function authorizedHostedSelection(state:HostedCatalogReply,requested?:string|null) {
  if(!state?.catalog||!Array.isArray(state.catalog.workspaces)||!Array.isArray(state.catalog.projects)||!ownerID.test(state.anchorId||''))
    return null;
  const usable=state.catalog.workspaces.filter(item=>item&&!item.archived&&ownerID.test(item.id||''));
  return usable.find(item=>item.id===requested)?.id ?? usable.find(item=>item.id===state.anchorId)?.id ?? usable[0]?.id ?? null;
}
export function hostedWorkspaceFor(state:HostedCatalogReply,id:string) {
  return state.catalog.workspaces.find(w=>w.id===id)??null;
}
export async function loadHostedOwnerEntry(requested?:string|null,alreadyOpened?:HostedWorkspace):Promise<HostedOwnerState>{
  const reply=await hostedRequest<HostedCatalogReply>('owner-catalog');
  const target=authorizedHostedSelection(reply,requested);
  if(!target)throw new HostedRequestError('workspace_unavailable',503);
  const workspace=alreadyOpened?.workspaceId===target?alreadyOpened:
    (await hostedRequest<{workspace:HostedWorkspace}>('workspace',undefined,undefined,target)).workspace;
  if(!checkHostedWorkspace(workspace)||workspace.workspaceId!==target)throw new HostedRequestError('workspace_unavailable',503);
  return {...reply,catalog:{...reply.catalog,active:workspace.workspaceId},initial:{workspace}};
}
export function localAuthoringHost(hostname:string) {
  return ['localhost','127.0.0.1','[::1]'].includes(hostname);
}
export function readHostedReviewRoute(hash:string) {
  if(!hash.startsWith('#review='))return undefined;
  const token=hash.slice(8);
  return reviewKeyPattern.test(token)?token:null;
}
export function makeHostedReviewUrl(href:string,readKey:string) {
  if(!reviewKeyPattern.test(readKey))throw new HostedRequestError('invalid',400);
  const url=new URL(href);if(url.protocol!=='https:')throw new HostedRequestError('invalid',400);
  url.username='';url.password='';url.search='';url.hash='review='+readKey;
  return url.href;
}
export type HostedReviewRecord={readKey:string;revokeKey:string;expiresAt:string};
export function loadHostedReviewRecord(storage:WorkspaceStorage):HostedReviewRecord|null{
  try {
    const record=JSON.parse(storage.getItem('hosted-review-record')||'null');
    if(reviewKeyPattern.test(record?.readKey||'')&&revokerPattern.test(record?.revokeKey||'')&&Date.parse(record.expiresAt)>Date.now())return record;
    return null;
  }catch{return null;}
}
export function scopedStorage(raw:WorkspaceStorage,scope:string):WorkspaceStorage {
  if(!/^(?:demo|editor:[a-zA-Z0-9_-]{1,96}|review-editor:[a-zA-Z0-9_-]{1,96})$/.test(scope))throw new HostedRequestError('invalid_scope',400);
  const prefix='sb:hosted-v1:'+scope+':';
  return {getItem:key=>raw.getItem(prefix+key),setItem:(key,val)=>raw.setItem(prefix+key,val),removeItem:key=>raw.removeItem(prefix+key)};
}
// Detached archives must not depend on an owner session or rebind a stable ID
// to whatever private bytes it happens to reference in a future revision.
export const UNAVAILABLE_PROJECT_MEDIA = 'styleboard-unavailable-media:';
export function hostedBackupReferences<T extends HostedCard>(items:T[]):T[] {
  return items.map(item=>{
    const detached=item.playback?{...item,playback:playbackFields(item.playback)}:item;
    return item.mediaKey?{...detached,url:UNAVAILABLE_PROJECT_MEDIA,mediaKey:undefined,version:undefined}:detached;
  });
}
export function checkHostedWorkspace(value:unknown):value is HostedWorkspace {
  const x=value as HostedWorkspace;
  return !!(x&&ownerID.test(x.workspaceId||'')&&Number.isSafeInteger(x.revision)&&x.revision>=0&&HOSTED_BOARDS.every(key=>{
    const board=x.boards?.[key];
    return board&&Number.isSafeInteger(board.width)&&Number.isSafeInteger(board.height)&&Array.isArray(board.items);
  }));
}
/** Verify the complete canonical pair before consuming the only dirty recovery copy. */
export function hostedSaveAcknowledged(result:unknown, workspaceId:string, baseRevision:number,
  sent:HostedWorkspace['boards']):result is HostedWorkspace {
  if(!checkHostedWorkspace(result)||result.workspaceId!==workspaceId||result.revision!==baseRevision+1)return false;
  const version=/^[a-zA-Z0-9_-]{16,96}$/;
  const geometry=['gx','gy','gw','gh'] as const;
  const mediaNumbers=['natW','natH','natR'] as const;
  return HOSTED_BOARDS.every(key=>{
    const expected=sent[key],actual=result.boards[key];
    if(actual.width!==expected.width||actual.height!==expected.height||actual.items.length!==expected.items.length)return false;
    return expected.items.every((item,index)=>{
      const saved=actual.items[index];
      if(!saved||saved.id!==item.id||saved.kind!==item.kind||!version.test(saved.version??'')
        ||saved.approved!==(item.approved===true)||saved.mediaKey!==item.mediaKey
        ||geometry.some(field=>saved[field]!==item[field]||!Number.isSafeInteger(saved[field]))
        ||mediaNumbers.some(field=>saved[field]!== (item[field]??undefined)))return false;
      let canonical='';
      if(!item.mediaKey){
        try{
          const url=new URL(item.url);
          if(!/^https?:$/.test(url.protocol)||url.username||url.password)return false;
          canonical=url.href;
        }catch{return false;}
      }
      if(saved.url!==canonical)return false;
      const a=saved.playback,b=item.playback;
      if(a?.autoplay!==b?.autoplay||a?.position!==b?.position||a?.x!==b?.x||a?.y!==b?.y||
        a?.frame?.digest!==b?.frame?.digest||a?.frame?.mediaKey!==b?.frame?.mediaKey||a?.frame?.url)return false;
      if(!item.mediaView)return saved.mediaView===undefined;
      const view=saved.mediaView;
      return !!view&&view.zoom===item.mediaView.zoom&&view.x===item.mediaView.x&&view.y===item.mediaView.y;
    });
  });
}

type DraftField = `styleboard:${HostedBoardKey}` | `sb:canvas:${HostedBoardKey}`;
const DRAFT_FIELDS: DraftField[] = HOSTED_BOARDS.flatMap<DraftField>(key => [`styleboard:${key}`,`sb:canvas:${key}`]);
const DRAFT_SNAPSHOT_KEY = 'draft-snapshot-v2';
const isDraftField = (key:string):key is DraftField => DRAFT_FIELDS.includes(key as DraftField);
type DraftSnapshot = {revision:number;dirty:boolean;legacyStamp:string;values:Partial<Record<DraftField,string>>};
function legacyStamp(fields:Map<string,string|null>) {
  // This fingerprint detects older open app builds updating their old keys.
  // It is not an authentication value.
  const serialized=JSON.stringify([...fields]);
  let a=0x811c9dc5,b=0x170cb11b;
  for(let i=0;i<serialized.length;i++){
    const c=serialized.charCodeAt(i);
    a=Math.imul(a^c,0x1000193);b=Math.imul(b^c,0x27d4eb2d);
  }
  return `${serialized.length}:${a>>>0}:${b>>>0}`;
}
function validDraftRevision(value:unknown):value is number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
}
function parseDraftSnapshot(raw:string):DraftSnapshot {
  const snapshot=JSON.parse(raw) as DraftSnapshot;
  if(!snapshot||!validDraftRevision(snapshot.revision)||typeof snapshot.dirty!=='boolean'||typeof snapshot.legacyStamp!=='string'
    ||!snapshot.values||typeof snapshot.values!=='object'||Array.isArray(snapshot.values)
    ||Object.entries(snapshot.values).some(([key,val])=>!isDraftField(key)||typeof val!=='string'))
    throw new Error('Unreadable hosted draft');
  return snapshot;
}

export type VolatileHostedRecovery = Map<string,string>;
export function makeHostedDraft(raw:WorkspaceStorage,state:HostedEditorState,tabStorage?:WorkspaceStorage|null,volatile?:VolatileHostedRecovery) {
  const {workspace,pending=[]}=state;
  let latest=workspace;
  if(!checkHostedWorkspace(workspace))throw new HostedRequestError('unavailable',503);
  const scope=(state.readKey?'review-editor:':'editor:')+workspace.workspaceId;
  const data=scopedStorage(raw,scope);
  const namespace='sb:hosted-v1:'+scope+':';
  const storageEventKey=namespace+DRAFT_SNAPSHOT_KEY;
  const tab=tabStorage?scopedStorage(tabStorage,scope):null;
  let savedRaw:string|null=null, blocked=tabStorage===null, diverged=false;
  let snapshot:DraftSnapshot={revision:workspace.revision,dirty:false,legacyStamp:'',values:{}};
  const legacyKeys=['baseRevision','draftDirty',...DRAFT_FIELDS];
  const legacy=new Map<string,string|null>();
  try {
    for(const key of legacyKeys)legacy.set(key,data.getItem(key));
    const fingerprint=legacyStamp(legacy);
    snapshot.legacyStamp=fingerprint;
    savedRaw=data.getItem(DRAFT_SNAPSHOT_KEY);
    if(savedRaw!==null) {
      snapshot=parseDraftSnapshot(savedRaw);
      if(snapshot.legacyStamp!==fingerprint)blocked=true;
    } else if(legacy.get('draftDirty')==='1') {
      const old=legacy.get('baseRevision')??'';
      if(!/^\d+$/.test(old)||!validDraftRevision(Number(old)))throw new Error('Draft has no safe base revision');
      snapshot={revision:Number(old),dirty:true,legacyStamp:fingerprint,values:{}};
      for(const key of DRAFT_FIELDS) {
        const value=legacy.get(key);
        if(value!==null&&value!==undefined)snapshot.values[key]=value;
      }
    }
  } catch { blocked=true; }
  if(tab){
    try {
      const tabRaw=tab.getItem(DRAFT_SNAPSHOT_KEY);
      if(tabRaw!==null&&tabRaw!==savedRaw){
        const recovery=parseDraftSnapshot(tabRaw);
        // Keep the exact open tab's dirty copy after reload. Do not move it
        // onto a newer base revision or silently merge another tab's edits.
        if(recovery.dirty){snapshot=recovery;diverged=true;}
      }
    }catch{blocked=true;}
  }
  const stillInThisTab=volatile?.get(scope);
  if(stillInThisTab) {
    try {
      const recovered=parseDraftSnapshot(stillInThisTab);
      if(recovered.dirty){snapshot=recovered;diverged=true;}
    } catch { blocked=true; }
  }
  if(!snapshot.dirty)snapshot={revision:workspace.revision,dirty:false,legacyStamp:snapshot.legacyStamp,values:{}};
  // Older clients wrote only the edited keys. Once the server has advanced,
  // absent old parts are unknown; never fill them using another revision.
  const unknown=new Set<DraftField>(snapshot.dirty&&snapshot.revision!==workspace.revision
    ?DRAFT_FIELDS.filter(field=>snapshot.values[field]===undefined):[]);
  let editVersion=0;
  const isCurrent=()=>{
    if(blocked||diverged||unknown.size)return false;
    try{
      return data.getItem(DRAFT_SNAPSHOT_KEY)===savedRaw
        &&Array.from(legacy).every(([key,value])=>data.getItem(key)===value);
    }catch{return false;}
  };
  const publish=(next:DraftSnapshot)=>{
    if(!isCurrent())throw new HostedRequestError('local_draft_conflict',409);
    const encoded=JSON.stringify(next);
    // Each browsing context owns its own session journal (including a cloned
    // tab after creation). Journal first so a simultaneous shared-write race
    // cannot destroy either tab's draft, even if both writers read back success.
    if(tab&&next.dirty){tab.setItem(DRAFT_SNAPSHOT_KEY,encoded);
      if(tab.getItem(DRAFT_SNAPSHOT_KEY)!==encoded)throw new HostedRequestError('local_draft_unsaved',409);}
    try {
      data.setItem(DRAFT_SNAPSHOT_KEY,encoded);
      if(data.getItem(DRAFT_SNAPSHOT_KEY)!==encoded)throw new HostedRequestError('local_draft_conflict',409);
    } catch(error) {
      // A private journal may be newer than this tab's shared snapshot.
      // Do not let a smaller later write reset it to the previous snapshot.
      if(tab)diverged=true;
      throw error;
    }
    savedRaw=encoded;snapshot=next;
    if(tab&&!next.dirty) {
      try { tab.removeItem(DRAFT_SNAPSHOT_KEY); }
      catch(error) {blocked=true;throw error;}
    }
  };
  const initial=new Map<string,string|null>();
  for(const key of HOSTED_BOARDS) {
    const board=workspace.boards[key], cardKey=`styleboard:${key}` as const;
    let items=board.items, damaged:string|null=null;
    const stored=snapshot.values[cardKey];
    if(stored!==undefined) {
      try {
        const parsed=JSON.parse(stored);
        const currentById=new Map(items.map(x=>[x.id,x]));
        if(!Array.isArray(parsed))damaged=stored;
        else items=parsed.map(item=>{
          if(!item)return item;
          const live=currentById.get(item.id);
          const out=item.mediaKey?{...item,url:live&&live.mediaKey===item.mediaKey&&live.version===item.version?live.url:''}:item;
          const frame=item.playback?.frame,remote=live?.playback?.frame;
          if(frame?.mediaKey)out.playback={...out.playback,frame:{...frame,url:
            live?.version===item.version&&remote?.mediaKey===frame.mediaKey&&remote?.digest===frame.digest?remote?.url??'':''}};
          return out;
        });
      }catch { damaged=stored; }
    }
    if(pending.length){
      const requested=new Set(pending.filter(c=>c.board===key).map(c=>c.id+'\0'+c.version));
      const expected=new Map(board.items.map(item=>[item.id,item]));
      items=items.map(item=>{
        const represented=expected.get(item.id);
        return requested.has(item.id+'\0'+item.version)&&represented?.version===item.version
          && represented?.kind===item.kind&&(represented?.mediaKey?represented.mediaKey===item.mediaKey:represented?.url===item.url)
          ? {...item,approved:true}:item;
      });
    }
    initial.set(cardKey,unknown.has(cardKey)?null:damaged??JSON.stringify(items));
    const canvasKey=`sb:canvas:${key}` as const;
    initial.set(canvasKey,unknown.has(canvasKey)?null:snapshot.values[canvasKey]??JSON.stringify({version:2,w:board.width,h:board.height}));
  }
  if(state.board){
    let view;try{view=JSON.parse(data.getItem('sb:workspace-view')||'null');}catch{}
    initial.set('sb:workspace-view',JSON.stringify({...(view||{}),board:state.board}));
  }
  function encodedField(key:DraftField,value:string):string {
    if(!key.startsWith('styleboard:'))return value;
    const typed=JSON.parse(value) as HostedCard[];
    // Signed R2 capabilities are hydrated only in this tab and never persisted.
    return JSON.stringify(typed.map(item=>{
      const out=item.mediaKey&&!item.url.startsWith('idb://')?{...item,url:''}:item;
      if(!item.playback)return out;
      const playback=playbackFields(item.playback)??{};
      const frame=item.playback.frame;
      if(frame?.mediaKey&&isPlaybackDigest(frame.digest))playback.frame={mediaKey:frame.mediaKey,digest:frame.digest,url:''};
      else if(frame&&isLocalFrame(frame))playback.frame={url:frame.url,digest:frame.digest};
      return {...out,playback};
    }));
  }
  function completeDirty(changes:Partial<Record<DraftField,string>>={}) {
    const values:DraftSnapshot['values']={};
    for(const key of DRAFT_FIELDS){
      const value=changes[key]??snapshot.values[key]??initial.get(key);
      if(value===null||value===undefined)
        throw new HostedRequestError('local_draft_conflict',409);
      values[key]=encodedField(key,value);
    }
    return values;
  }
  // Failed writes may exist only in the current window. Retain that exact pair
  // above the auth gate so expiry doesn't expose it or silently throw it away.
  // This is deliberately neither durable storage nor a cloud conflict merge.
  const rememberVolatileDraft=(key:string,value:string)=>{
    if(!volatile||!isDraftField(key)||unknown.size||(volatile.size>=8&&!volatile.has(scope)))return false;
    try {
      const previousRaw=volatile.get(scope);
      const previous=previousRaw?parseDraftSnapshot(previousRaw):undefined;
      const latest=encodedField(key,value);
      if(!previous&&initial.get(key)!==null&&initial.get(key)!==undefined&&encodedField(key,initial.get(key)!)===latest)
        return true; // Don't invent a volatile edit merely by opening or locking.
      const next={...snapshot,dirty:true,values:completeDirty({...previous?.values,[key]:latest})};
      const serialized=JSON.stringify(next);
      if(serialized.length>4*1024*1024)return false;
      volatile.set(scope,serialized);
      return true;
    }catch{return false;}
  };
  const storage:WorkspaceStorage={
    getItem:key=>initial.has(key)?initial.get(key)!:data.getItem(key),
    setItem:(key,value)=>{
      if(isDraftField(key)){
        publish({...snapshot,dirty:true,values:completeDirty({[key]:value})});
        editVersion++;initial.set(key,value);
      }else{
        data.setItem(key,value);initial.delete(key);
      }
    },
    removeItem:key=>{
      if(isDraftField(key)){
        const values=completeDirty();delete values[key];
        publish({...snapshot,dirty:true,values});editVersion++;initial.set(key,null);
      }else{data.removeItem(key);initial.delete(key);}
    },
  };
  // Hydrating a tab is read-only. Persist a handoff's approvals as one snapshot,
  // retaining any existing unsaved geometry and preserving the old base revision.
  if(pending.length){
    try {
      const values=completeDirty(Object.fromEntries(HOSTED_BOARDS.filter(board=>!unknown.has(`styleboard:${board}`))
        .map(board=>[`styleboard:${board}`,initial.get(`styleboard:${board}`)!])));
      publish({...snapshot,dirty:true,values});editVersion++;
    } catch { /* approvals remain in the in-memory draft */ }
  }
  return {
    storage,scope,storageEventKey,isCurrent,version:()=>editVersion,revision:()=>snapshot.revision,
    rememberVolatileDraft,
    isFieldKnown:(field:DraftField)=>!unknown.has(field),hasIncompleteBase:()=>unknown.size>0,
    isRelatedStorageEvent:(key:string|null)=>key===null||key===storageEventKey||legacyKeys.some(field=>key===namespace+field),
    latest:()=>latest,
    setRevision(next:number,clean:boolean,ack?:HostedWorkspace){
      if(!validDraftRevision(next)||next<snapshot.revision)return false;
      try {
        publish({revision:next,dirty:!clean,legacyStamp:snapshot.legacyStamp,values:clean?{}:completeDirty()});
        if(ack?.workspaceId===workspace.workspaceId&&ack.revision===next)latest=ack;
        if(clean)volatile?.delete(scope);
        return true;
      }
      catch{return false;}
    },
  };
}
export async function buildHostedSave(boards:Record<HostedBoardKey,HostedBoard>, readLocalMedia:(id:string)=>Promise<Blob|null>,
  upload:(blob:Blob,frameDigest?:string)=>Promise<string>, frameCache=new Map<string,string>(),latest?:HostedWorkspace) {
  const cache=new Map<string,string>();
  const kept=new Set<string>();
  const liveFrames=new Set(HOSTED_BOARDS.flatMap(key=>latest?.boards[key].items.map(item=>item.playback?.frame?.mediaKey)??[]));
  const output={} as HostedWorkspace['boards'];
  for(const key of HOSTED_BOARDS){
    const items:HostedCard[]=[];
    const confirmed=new Map(latest?.boards[key].items.map(item=>[item.id,item]));
    for(const original of boards[key].items){
      let card=original;
      if(card.url.startsWith('idb://')&&!card.mediaKey){
        const id=card.url.slice(6);
        let target=cache.get(id);
        if(!target){
          const blob=await readLocalMedia(id);if(!blob)throw new HostedRequestError('missing_media',400);
          target=await upload(blob);cache.set(id,target);
        }
        card={...card,url:'',mediaKey:target};
      }
      if(original.playback){
        const playback=playbackFields(original.playback)??{};
        const frame=original.playback.frame;
        const prior=confirmed.get(card.id);
        const sameSource=prior?.kind===card.kind&&(card.mediaKey?prior.mediaKey===card.mediaKey:!prior.mediaKey&&prior.url===card.url);
        const last=sameSource?prior?.playback?.frame:undefined;
        if(frame?.mediaKey&&isPlaybackDigest(frame.digest)&&(!latest||liveFrames.has(frame.mediaKey)))
          playback.frame={mediaKey:frame.mediaKey,digest:frame.digest,url:''};
        else if(frame&&isLocalFrame(frame)){
          kept.add(frame.url);
          let mediaKey=last?.digest===frame.digest?last.mediaKey:frameCache.get(frame.url);
          if(!mediaKey){
            const blob=await readLocalMedia(frame.url.slice(6));
            if(blob&&isPlaybackBlob(blob)&&await playbackDigest(blob)===frame.digest){
              mediaKey=await upload(blob,frame.digest);
              frameCache.set(frame.url,mediaKey);
            }
          }
          if(mediaKey)playback.frame={mediaKey,digest:frame.digest,url:''};
        }
        // Undo or eviction may outlive local preview bytes. Never erase the
        // acknowledged still for this same source or resurrect a retired key.
        if(!playback.frame&&last?.mediaKey)playback.frame={mediaKey:last.mediaKey,digest:last.digest,url:''};
        card={...card,playback:Object.keys(playback).length?playback:undefined};
      }
      items.push(card);
    }
    output[key]={...boards[key],items};
  }
  // A retired preview key must not be used by a later undo: re-stage its local bytes.
  for(const key of frameCache.keys())if(key.startsWith('idb://frame-')&&!kept.has(key))frameCache.delete(key);
  return output;
}
export async function hostedUpload(workspace:HostedEditorState,blob:Blob,frameDigest?:string) {
  const {mediaKey,uploadUrl}=await hostedRequest<{mediaKey:string;uploadUrl:string}>('upload',
    {type:blob.type,bytes:blob.size,...(frameDigest?{frameDigest}:{})},undefined,workspace.workspace.workspaceId);
  const url=new URL(uploadUrl);
  if(url.protocol!=='https:'||!/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(url.hostname)||url.username||url.password||
    !mediaKey?.startsWith('hosted/'+workspace.workspace.workspaceId+'/'+(frameDigest?'frames/':'')))throw new HostedRequestError('unavailable',503);
  const response=await withHostedDeadline(signal=>fetch(url,{method:'PUT',body:blob,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
    signal,headers:{'Content-Type':blob.type}}),90_000);
  if(!response.ok)throw new HostedRequestError('upload_failed',response.status);
  return mediaKey;
}
