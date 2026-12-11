import type { ProjectCatalog,Workspace } from './projects';
export type HostedBoardKey = 'moodboard' | 'styleboard';
export type HostedCard = { id:string; kind:'image'|'video'|'site'; url:string; gx:number; gy:number; gw:number; gh:number;
  version?:string; mediaKey?:string; approved?:boolean; natW?:number; natH?:number; natR?:number;
  mediaView?:{zoom:number;x:number;y:number} };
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
export async function hostedRequest<T=unknown>(action:string,payload?:unknown,readKey?:string,workspaceId?:string):Promise<T> {
  const scoped=workspaceId!==undefined?encodeURIComponent(workspaceId):'';
  if(workspaceId!==undefined&&!ownerID.test(workspaceId))throw new HostedRequestError('invalid_scope',400);
  const response=await fetch(API+'?op='+encodeURIComponent(action)+(scoped?'&workspace='+scoped:''),{
    method:payload===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    ...(payload===undefined?{}:{body:JSON.stringify(payload)}),
    headers:{...(payload===undefined?{}:{'Content-Type':'application/json'}),...(readKey?{Authorization:'Bearer '+readKey}:{})},
  });
  if(response.status===204)return undefined as T;
  const type=response.headers.get('content-type')||'';
  const result=type.includes('application/json')?await response.json():null;
  if(!response.ok||!result || typeof result!=='object')throw new HostedRequestError(result?.code||'unavailable',response.status);
  return result as T;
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
export function hostedBackupReferences<T extends HostedCard>(items:T[],origin:string,workspaceId:string):T[] {
  if(!ownerID.test(workspaceId))return items;
  return items.map(item=>{
    // An owner-only preview can be a portable reference, but never embed
    // a presigned capability or fetch an asset while preparing the manifest.
    if(!item.mediaKey||!item.url.startsWith(API+'?'))return item;
    const parsed=new URL(item.url,origin);
    if(parsed.origin!==origin||parsed.pathname!==API||parsed.searchParams.get('op')!=='media'||
       parsed.searchParams.get('workspace')!==workspaceId||parsed.searchParams.get('id')!==item.id)return item;
    return {...item,url:parsed.href};
  });
}
export function checkHostedWorkspace(value:unknown):value is HostedWorkspace {
  const x=value as HostedWorkspace;
  return !!(x&&ownerID.test(x.workspaceId||'')&&Number.isSafeInteger(x.revision)&&x.revision>=0&&HOSTED_BOARDS.every(key=>{
    const board=x.boards?.[key];
    return board&&Number.isSafeInteger(board.width)&&Number.isSafeInteger(board.height)&&Array.isArray(board.items);
  }));
}
function safeRead(storage:WorkspaceStorage,key:string){try{return storage.getItem(key);}catch{return null;}}
function safeWrite(storage:WorkspaceStorage,key:string,value:string){try{storage.setItem(key,value);return true;}catch{return false;}}
export function makeHostedDraft(raw:WorkspaceStorage,state:HostedEditorState) {
  const {workspace,pending=[]}=state;
  if(!checkHostedWorkspace(workspace))throw new HostedRequestError('unavailable',503);
  const scope=(state.readKey?'review-editor:':'editor:')+workspace.workspaceId;
  const data=scopedStorage(raw,scope);
  const saved=safeRead(data,'baseRevision'), hasDraft=safeRead(data,'draftDirty')==='1';
  const hasPending=pending.length>0;
  const baseline=hasDraft&&saved!==null&&/^\d+$/.test(saved)&&Number.isSafeInteger(Number(saved))?Number(saved):workspace.revision;
  let revision=baseline;
  const initial=new Map<string,string>();
  for(const key of HOSTED_BOARDS) {
    const board=workspace.boards[key], cardKey='styleboard:'+key;
    let items=board.items;
    const stored=hasDraft?safeRead(data,cardKey):null;
    if(stored!==null) {
      try {
        const parsed=JSON.parse(stored);
        const currentByMedia=new Map(items.filter(x=>x.mediaKey).map(x=>[x.mediaKey,x.url]));
        if(Array.isArray(parsed))items=parsed.map(item=>currentByMedia.has(item.mediaKey)?{...item,url:currentByMedia.get(item.mediaKey)}:item);
      }catch { /* the stale value is exposed to the existing disk guard below */ }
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
    const rawStored=stored===null?null:(()=>{try{return Array.isArray(JSON.parse(stored))?null:stored;}catch{return stored;}})();
    initial.set(cardKey,rawStored??JSON.stringify(items));
    initial.set('sb:canvas:'+key,(hasDraft?safeRead(data,'sb:canvas:'+key):null)||JSON.stringify({version:2,w:board.width,h:board.height}));
  }
  if(state.board){
    let view;try{view=JSON.parse(safeRead(data,'sb:workspace-view')||'null');}catch{}
    initial.set('sb:workspace-view',JSON.stringify({...(view||{}),board:state.board}));
  }
  const primed=new Set<string>();
  const storage:WorkspaceStorage={
    getItem:key=>!primed.has(key)&&initial.has(key)?initial.get(key)!:data.getItem(key),
    setItem:(key,value)=>{
      if(/^styleboard:(?:moodboard|styleboard)$/.test(key)){
        const typed=JSON.parse(value) as HostedCard[];
        // Never keep a signed R2 capability in persistent draft storage.
        data.setItem(key,JSON.stringify(typed.map(item=>item.mediaKey&&!item.url.startsWith('idb://')?{...item,url:''}:item)));
        // Retain current live previews in memory; a fresh authenticated load renews them.
        initial.set(key,value);
      }else{
        data.setItem(key,value);primed.add(key);
      }
      if(key.startsWith('styleboard:')||key.startsWith('sb:canvas:'))data.setItem('draftDirty','1');
    },
    removeItem:key=>{data.removeItem(key);primed.add(key);},
  };
  // If revision cannot be persisted, in-tab saves still use the correct CAS.
  safeWrite(data,'baseRevision',String(revision));
  if(hasPending){
    try{for(const board of HOSTED_BOARDS)storage.setItem('styleboard:'+board,initial.get('styleboard:'+board)!);}catch{ /* remains in memory */ }
  }
  return {storage,scope,revision:()=>revision,setRevision(next:number,clean:boolean){
    revision=next;
    return safeWrite(data,'baseRevision',String(next))&&(!clean||safeWrite(data,'draftDirty','0'));
  }};
}
export async function buildHostedSave(boards:Record<HostedBoardKey,HostedBoard>, readLocalMedia:(id:string)=>Promise<Blob|null>, upload:(blob:Blob)=>Promise<string>) {
  const cache=new Map<string,string>();
  const output={} as HostedWorkspace['boards'];
  for(const key of HOSTED_BOARDS){
    const items:HostedCard[]=[];
    for(const card of boards[key].items){
      if(!card.url.startsWith('idb://')||card.mediaKey){items.push(card);continue;}
      const id=card.url.slice(6);
      let target=cache.get(id);
      if(!target){
        const blob=await readLocalMedia(id);if(!blob)throw new HostedRequestError('missing_media',400);
        target=await upload(blob);cache.set(id,target);
      }
      items.push({...card,url:'',mediaKey:target});
    }
    output[key]={...boards[key],items};
  }
  return output;
}
export async function hostedUpload(workspace:HostedEditorState,blob:Blob) {
  const {mediaKey,uploadUrl}=await hostedRequest<{mediaKey:string;uploadUrl:string}>('upload',
    {type:blob.type,bytes:blob.size},undefined,workspace.workspace.workspaceId);
  const url=new URL(uploadUrl);
  if(url.protocol!=='https:'||!/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(url.hostname)||url.username||url.password||
    !mediaKey?.startsWith('hosted/'+workspace.workspace.workspaceId+'/'))throw new HostedRequestError('unavailable',503);
  const response=await fetch(url,{method:'PUT',body:blob,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':blob.type}});
  if(!response.ok)throw new HostedRequestError('upload_failed',response.status);
  return mediaKey;
}
