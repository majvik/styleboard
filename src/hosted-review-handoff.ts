export type ReviewBoard = 'moodboard' | 'styleboard';
export type ReviewCardRef = { board: ReviewBoard; id: string; version: string };

type Storage = Pick<Window['sessionStorage'], 'getItem' | 'setItem' | 'removeItem'>;
type Browser = { readonly sessionStorage: Storage; readonly location: Pick<Location, 'replace'> };
type Handoff = { board: ReviewBoard; pending: ReviewCardRef[] };

const key = 'sb:hosted-v1:review-editor-handoff';
const lifetime = 5 * 60_000;
const maxSize = 320_000;
const maxCards = 1200; // Same bound as a published Review snapshot, including legacy boards.
const idPattern = /^[A-Za-z0-9_-]{1,96}$/;
const versionPattern = /^[A-Za-z0-9_-]{16,96}$/;

const validID = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value);
const validBoard = (value: unknown): value is ReviewBoard => value === 'moodboard' || value === 'styleboard';

function cleanDrafts(value: unknown): ReviewCardRef[] | null {
  if (!Array.isArray(value) || value.length > maxCards) return null;
  const seen = new Set<string>();
  const pending: ReviewCardRef[] = [];
  for (const item of value) {
    if (!validBoard(item?.board) || !validID(item.id) || typeof item.version !== 'string' || !versionPattern.test(item.version)) return null;
    const slot = item.board + ':' + item.id;
    if (seen.has(slot)) return null;
    seen.add(slot);
    pending.push({board:item.board,id:item.id,version:item.version});
  }
  return pending;
}

export class HostedReviewHandoffError extends Error {}

/** Called only after the Review endpoint confirms it issued/reused an ordinary
 * editor session. This stores a draft hint, not an authentication credential. */
export function navigateReviewToEditor(workspaceId: unknown, board: ReviewBoard, pending: readonly ReviewCardRef[],
  browser: Browser = window, now = Date.now()) {
  if (!validID(workspaceId) || !validBoard(board)) throw Error('invalid editor workspace');
  const drafts = cleanDrafts(pending);
  if (!drafts) throw new HostedReviewHandoffError('invalid review draft');

  const record = JSON.stringify({v:1,workspaceId,board,pending:drafts,expiresAt:now+lifetime});
  let writtenTo: Storage | undefined;
  try {
    const storage = browser.sessionStorage;
    // Never let an earlier attempt supply approvals to this transition.
    storage.removeItem(key);
    storage.setItem(key, record);
    writtenTo = storage;
  } catch {
    if (drafts.length) throw new HostedReviewHandoffError('storage unavailable');
  }
  try {
    // A hard same-origin top-level navigation. Neither the previous path,
    // query nor capability fragment enters the new editor URL.
    browser.location.replace('/?workspace=' + encodeURIComponent(workspaceId));
  } catch (error) {
    try { if (writtenTo?.getItem(key) === record) writtenTo.removeItem(key); } catch { /* bounded by expiry */ }
    throw error;
  }
}

/** Read after the ordinary editor has authenticated and resolved this selected
 * workspace explicitly (the URL hint is not authorization). Consumes once. */
export function consumeHostedReviewHandoff(workspaceId: string, now = Date.now(),
  browser: Pick<Browser, 'sessionStorage'> = window): Handoff | null {
  try {
    const storage = browser.sessionStorage;
    const raw = storage.getItem(key);
    if (raw === null) return null;
    storage.removeItem(key);
    if (raw.length > maxSize || !validID(workspaceId)) return null;
    const entry = JSON.parse(raw);
    if (entry?.v !== 1 || entry.workspaceId !== workspaceId || !validBoard(entry.board) ||
      !Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= now || entry.expiresAt > now + lifetime) return null;
    const pending = cleanDrafts(entry.pending);
    return pending ? {board:entry.board,pending} : null;
  } catch { return null; }
}
