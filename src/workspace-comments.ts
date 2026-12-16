import { WORKSPACE_COMMENTS_KEY, projectStorageKey, saveProjectValue, withProjectCatalogLock } from './projects.ts';

type Board = 'moodboard' | 'styleboard';
export type CommentMode = 'guest' | 'owner' | 'local';
export type CommentDraft = { board: Board; author: string; text: string; shareExpiresAt: number | null };
type Entry = Omit<CommentDraft, 'shareExpiresAt'> & {
  id: string; createdAt: number; role: CommentMode; shared: boolean;
};
export type CommentPage = { comments: Entry[]; shareExpiresAt: number | null };

const validTime = (time: unknown): time is number =>
  typeof time === 'number' && Number.isSafeInteger(time) && time > 0 && time <= 8640000000000000;
const bounded = (value: unknown, limit: number) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= limit;

function validEntry(value: unknown, mode: CommentMode): value is Entry {
  const row = value as Entry | null;
  return !!row && bounded(row.id, 128) && bounded(row.author, 48) && bounded(row.text, 2000)
    && (row.board === 'moodboard' || row.board === 'styleboard') && validTime(row.createdAt)
    && typeof row.shared === 'boolean' && (mode === 'local' ? row.role === 'local' && !row.shared
      : (row.role === 'owner' || row.role === 'guest') && (mode !== 'guest' || row.shared));
}

export function readCommentPage(value: unknown, mode: CommentMode): CommentPage {
  const page = value as CommentPage | null;
  if (!page || !Array.isArray(page.comments) || page.comments.length > 200
    || !page.comments.every(row => validEntry(row, mode))
    || (page.shareExpiresAt === null ? mode === 'guest' || page.comments.some(row => row.shared)
      : mode === 'local' || !validTime(page.shareExpiresAt))) throw Error('Invalid comments');
  return page;
}

export function postedComment(value: unknown, mode: CommentMode, draft: CommentDraft) {
  const row = (value as { comment?: unknown } | null)?.comment;
  if (!validEntry(row, mode) || row.role !== mode || row.board !== draft.board ||
    row.author !== draft.author || row.text !== draft.text ||
    row.shared !== (draft.shareExpiresAt !== null)) throw Error('Invalid comment receipt');
  return row;
}

// Only the standalone author enters this path. Never fall back to it after a hosted failure.
export function localWorkspaceComments(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  workspaceId: string, draft?: CommentDraft, locks?: LockManager) {
  return withProjectCatalogLock('local', () => {
    const key = projectStorageKey(workspaceId, WORKSPACE_COMMENTS_KEY);
    const raw = storage.getItem(key);
    const page = readCommentPage({ comments: raw === null ? [] : JSON.parse(raw), shareExpiresAt: null }, 'local');
    if (!draft) return page;
    if (page.comments.length >= 200) throw Object.assign(Error('Comment limit reached'), { code: 'local_limit' });
    const comment = postedComment({ comment: {
      id: crypto.randomUUID(), board: draft.board, author: draft.author, text: draft.text,
      role: 'local', shared: false, createdAt: Date.now(),
    } }, 'local', draft);
    const value = JSON.stringify([...page.comments, comment]);
    if (storage.getItem(key) !== raw || !saveProjectValue(storage, workspaceId, WORKSPACE_COMMENTS_KEY, value)
      || storage.getItem(key) !== value) throw Error('Comment save failed');
    return { comment };
  }, locks);
}
