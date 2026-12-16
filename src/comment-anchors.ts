import { projectStorageKey, saveProjectValue, withProjectCatalogLock, WORKSPACE_COMMENTS_KEY } from './projects.ts';
import { readCommentPage, type CommentDraft, type CommentPage, type CommentMode } from './workspace-comments.ts';

export type Point = { x:number; y:number };
export type Scope = { board:'moodboard'; cardId?:string; cardVersion?:string; threadId?:string };
export type Anchor = Point & { cardId:string; cardVersion:string|null; threadId:string };
export type AnchorDraft = CommentDraft & Point & { cardId:string; cardVersion?:string; threadId?:string };
export type AnchorPost = CommentPage['comments'][number] & Anchor;
export type DeleteDraft = { board:'moodboard';cardId:string;cardVersion?:string;threadId:string;deleteId:string;deleteKey?:string };
export type DeleteReceipt = { deletedId:string;threadId:string;threadRemoved:boolean };
export type CommentsRequest = (scope?:Scope, draft?:AnchorDraft|DeleteDraft)=>Promise<unknown>;

const capability = /^cd1_[A-Za-z0-9_-]{43}$/;
const safeIdentity = /^[A-Za-z0-9_-]{1,160}$/;
export function commentDeleteKey(value:unknown):string|undefined {
  const key=(value as {deleteKey?:unknown}|null)?.deleteKey;
  return typeof key==='string' && capability.test(key) ? key : undefined;
}

export function readDeletion(value:unknown, expected:DeleteDraft):DeleteReceipt {
  const result=value as DeleteReceipt|null;
  if (!result || result.deletedId!==expected.deleteId || result.threadId!==expected.threadId
    || typeof result.threadRemoved!=='boolean') throw Error('Invalid comment deletion receipt');
  return result;
}

// Scoped to this browser and workspace, not to an editable display name.
// A storage failure cannot retract a published comment or log out Review.
export function makeCommentDeleteKeys(workspaceId:string|undefined, storage?:Pick<Storage,'getItem'|'setItem'|'removeItem'>) {
  type Record = { secret:string;expiresAt:number };
  const path=workspaceId && safeIdentity.test(workspaceId) ? 'sb:comment-delete-keys:v1:'+workspaceId : '';
  const session=new Map<string,Record>();
  let cache:Map<string,Record>|undefined;
  const current=(row?:Record)=>!!row && capability.test(row.secret) && Number.isSafeInteger(row.expiresAt) && row.expiresAt>Date.now();
  function stored() {
    try {
      const pairs=path && storage ? JSON.parse(storage.getItem(path)||'[]') : [];
      if (Array.isArray(pairs)) return new Map<string,Record>(pairs.filter(pair=>Array.isArray(pair)
        && safeIdentity.test(pair[0]) && current(pair[1])).slice(-500));
    } catch { /* Do not block comment interaction on unavailable storage. */ }
    return new Map<string,Record>();
  }
  function save(values:Map<string,Record>) {
    if(!path || !storage)return;
    try {
      if(values.size) storage.setItem(path,JSON.stringify(Array.from(values).slice(-500)));
      else storage.removeItem(path);
    } catch { /* Keep the proof in this tab while storage is unavailable. */ }
  }
  return {
    reload() { cache=stored(); },
    get(id:string) {
      if(!safeIdentity.test(id))return undefined;
      const row=session.get(id)??(cache??=stored()).get(id);
      return current(row)?row?.secret:undefined;
    },
    keep(id:string,secret:string,expiresAt:number) {
      const row={secret,expiresAt};
      if(!safeIdentity.test(id)||!current(row))return;
      session.set(id,row);
      cache=stored();cache.set(id,row);save(cache);
    },
    forget(id:string) {
      session.delete(id);
      cache=stored();cache.delete(id);save(cache);
    },
  };
}

const hasText = (value:unknown):value is string => typeof value === 'string' && value.length > 0 && value.length <= 160;
const coordinate = (n:unknown):n is number => typeof n === 'number' && n >= 0 && n <= 1;
export const clamp = (n:number) => Math.round(Math.max(0, Math.min(1, n)) * 10000) / 10000;
export function relativePoint(clientX:number, clientY:number, rect:Pick<DOMRect,'left'|'top'|'width'|'height'>):Point {
  return {x:rect.width > 0 ? clamp((clientX-rect.left)/rect.width) : .5,
    y:rect.height > 0 ? clamp((clientY-rect.top)/rect.height) : .5};
}
function anchor(value:unknown):value is Anchor {
  const row = value as Anchor|null;
  return !!row && hasText(row.cardId) && hasText(row.threadId) && (row.cardVersion===null||hasText(row.cardVersion))
    && coordinate(row.x) && coordinate(row.y);
}
export function readPins(value:unknown) {
  const page = value as { pins?:unknown; authors?:unknown } | null;
  if (!Array.isArray(page?.pins) || page.pins.length > 1000 || !page.pins.every(anchor)) throw Error('Invalid pins');
  return { pins:page.pins as Anchor[], authors:Array.isArray(page.authors)
    ? page.authors.filter((name):name is string=>typeof name === 'string' && !!name.trim() && name.length<=48).slice(0,50) : [] };
}
export function readThread(value:unknown, mode:CommentMode, scope?:Scope):CommentPage {
  const page=readCommentPage(value,mode);
  if (scope?.cardId && page.comments.some(row=>!anchor(row)||row.board!==scope.board
    || row.cardId!==scope.cardId || (scope.cardVersion && row.cardVersion!==scope.cardVersion)
    || row.threadId!==scope.threadId)) throw Error('Invalid thread');
  return page;
}
export function postedAnchor(value:unknown, mode:CommentMode, draft:AnchorDraft): AnchorPost {
  const row = (value as {comment?:unknown}|null)?.comment;
  if (!anchor(row)) throw Error('Invalid pin receipt');
  const {comments:[entry]} = readCommentPage({ comments:[row],shareExpiresAt:draft.shareExpiresAt },mode);
  if (entry.role!==mode || entry.board!==draft.board || entry.author!==draft.author || entry.text!==draft.text ||
    entry.shared!==(draft.shareExpiresAt!==null) || row.cardId!==draft.cardId ||
    (draft.cardVersion && row.cardVersion!==draft.cardVersion) ||
    (draft.threadId && row.threadId!==draft.threadId) ||
    Math.abs(row.x-draft.x)>1e-6 || Math.abs(row.y-draft.y)>1e-6) throw Error('Invalid comment receipt');
  return {...entry,...row};
}

export function localCardComments(storage:Pick<Storage,'getItem'|'setItem'|'removeItem'>, workspaceId:string,
  scope?:Scope, draft?:AnchorDraft|DeleteDraft, locks?:LockManager) {
  return withProjectCatalogLock('local',()=>{
    const key=projectStorageKey(workspaceId,WORKSPACE_COMMENTS_KEY);
    const raw=storage.getItem(key);
    const page=readCommentPage({comments:raw===null?[]:JSON.parse(raw),shareExpiresAt:null},'local');
    const cardNotes=page.comments.filter((row):row is AnchorPost=>anchor(row));
    if (!scope) return {...page, comments:page.comments.filter(row=>row.board==='moodboard'&&!anchor(row))};
    if (!scope.cardId) {
      const byThread=new Map(cardNotes.filter(row=>row.board===scope.board).map(row=>[row.threadId,row]));
      return {pins:Array.from(byThread.values(),({threadId,cardId,cardVersion,x,y})=>({threadId,cardId,cardVersion,x,y})),
        authors:Array.from(new Set(cardNotes.map(row=>row.author))).reverse().slice(0,50)};
    }
    const notes=scope.threadId ? cardNotes.filter(row=>row.board===scope.board && row.cardId===scope.cardId
      && row.threadId===scope.threadId) : [];
    if (!draft) return {...page,comments:notes};
    if ('deleteId' in draft) {
      if(draft.board!==scope.board || draft.cardId!==scope.cardId || draft.cardVersion!==
        scope.cardVersion || draft.threadId!==scope.threadId || draft.deleteKey ||
        !notes.some(row=>row.id===draft.deleteId)) throw Object.assign(Error('Missing local comment'),{status:409});
      const value=JSON.stringify(page.comments.filter(row=>row.id!==draft.deleteId));
      if(storage.getItem(key)!==raw || !saveProjectValue(storage,workspaceId,WORKSPACE_COMMENTS_KEY,value)
        || storage.getItem(key)!==value) throw Error('Comment deletion failed');
      return {deletedId:draft.deleteId,threadId:draft.threadId,threadRemoved:notes.length===1};
    }
    if (draft.board!==scope.board || draft.cardId!==scope.cardId || draft.threadId!==scope.threadId ||
      (scope.threadId && (!notes.length || notes[0].x!==draft.x || notes[0].y!==draft.y))) throw Error('Invalid local thread');
    if (page.comments.length>=200) throw Object.assign(Error('Comment limit reached'),{status:429});
    const id=crypto.randomUUID();
    const comment=postedAnchor({comment:{id,cardId:draft.cardId,cardVersion:null,threadId:draft.threadId??id,x:draft.x,y:draft.y,
      board:draft.board,author:draft.author,text:draft.text,createdAt:Date.now(),role:'local',shared:false}},'local',draft);
    const value=JSON.stringify([...page.comments,comment]);
    if (storage.getItem(key)!==raw || !saveProjectValue(storage,workspaceId,WORKSPACE_COMMENTS_KEY,value) ||
      storage.getItem(key)!==value) throw Error('Comment save failed');
    return {comment};
  },locks);
}
