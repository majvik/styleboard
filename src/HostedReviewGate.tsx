import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent } from 'react';
import { Button, Glass, Input, Modal, SegmentedControl } from 'glisse';
import { Check, ExternalLink, Image, LockKeyhole, RotateCcw, Undo2 } from 'lucide-react';
import { useMoodboardComments } from './MoodboardComments';
import type { Scope as CommentScope } from './comment-anchors';
import { WorkspaceComments } from './WorkspaceComments';
import { EditorTooltips } from './EditorTooltips';
import { compactEditorMatches, subscribeCompactEditor, subscribeTabletEditor, tabletEditorMatches } from './compact-editor';
import { CompactBoardControls, CompactButton } from './CompactBoardControls';
import { HostedReviewHandoffError, navigateReviewToEditor, type ReviewBoard as Board, type ReviewCardRef } from './hosted-review-handoff';
import { publicShareMediaUrl } from './project-share';
import {hostedBrowserLocked,setHostedBrowserLocked} from './hosted-owner-lock';
import './hosted-review.css';

export type { ReviewCardRef } from './hosted-review-handoff';
type Card = Omit<ReviewCardRef, 'board'> & {
  kind: 'image' | 'video' | 'site'; approved?: boolean; url?: string | null; privateMedia?: boolean;
  gx: number; gy: number; gw: number; gh: number;
  mediaView?: { x: number; y: number; zoom: number };
};
type Sheet = { width: number; height: number; items: Card[] };
type Review = {
  workspaceId: string; revision: number; snapshot: Record<Board, Sheet>;
  expiresAt?: string; includePrivateMedia?: boolean;
};
type SaveResult = { revision: number; approved: ReviewCardRef[]; alreadyApproved: ReviewCardRef[]; skipped: ReviewCardRef[] };
type Editor = { scope: 'editor'; workspaceId: string };
type Props = {
  readKey: string | null;
  request: (action: 'review-status' | 'review-read' | 'review-save' | 'review-unlock' | 'review-comments', payload?: unknown, readKey?: string, workspaceId?: string, scope?:CommentScope) => Promise<unknown>;
};

const boards = ['moodboard', 'styleboard'] as const;
const matchKey = /^r2_[a-zA-Z0-9_-]{43}$/;
const ref = (board: Board, card: Card): ReviewCardRef => ({ board, id: card.id, version: card.version });
const signature = (card: ReviewCardRef) => JSON.stringify([card.board, card.id, card.version]);
const same = (a: ReviewCardRef, b: ReviewCardRef) => signature(a) === signature(b);

function validReview(value: Review) {
  return value && typeof value.workspaceId === 'string' && value.workspaceId.length > 0
    && Number.isSafeInteger(value.revision) && value.revision >= 0
    && boards.every(board => {
      const sheet = value.snapshot?.[board];
      if (!sheet || !Array.isArray(sheet.items) || ![sheet.width, sheet.height].every(n => Number.isSafeInteger(n) && n > 0 && n <= 65536)) return false;
      const ids = new Set<string>();
      return sheet.items.every(card => {
        if (!card || !['image', 'site', 'video'].includes(card.kind)
          || typeof card.id !== 'string' || !card.id || ids.has(card.id)
          || typeof card.version !== 'string' || !card.version
          || ![card.gx, card.gy, card.gw, card.gh].every(Number.isSafeInteger) || card.gw < 1 || card.gh < 1) return false;
        ids.add(card.id);
        return true;
      });
    });
}

// A response must account for every pending card once. A reply for another
// revision of the same ID must never paint that new card as approved.
function applySave(review: Review, pending: ReviewCardRef[], result: SaveResult): Review {
  if (![result?.approved, result?.alreadyApproved, result?.skipped].every(Array.isArray)
    || !Number.isSafeInteger(result.revision) || result.revision < review.revision) throw new Error('invalid');
  const expected = new Set(pending.map(signature));
  for (const entry of [...result.approved, ...result.alreadyApproved, ...result.skipped]) {
    if (!expected.delete(signature(entry))) throw new Error('invalid');
  }
  if (expected.size) throw new Error('invalid');
  const approved = new Set([...result.approved, ...result.alreadyApproved].map(signature));
  const removed = new Set(result.skipped.map(signature));
  const boardResult = (board: Board) => {
    const sheet = review.snapshot[board];
    return { ...sheet, items: sheet.items.filter(card => !removed.has(signature(ref(board, card))))
      .map(card => approved.has(signature(ref(board, card))) ? { ...card, approved: true } : card) };
  };
  return { ...review, revision: result.revision, snapshot: {
    moodboard: boardResult('moodboard'), styleboard: boardResult('styleboard'),
  } };
}

function sourceFor(card: Card, includePrivateMedia: boolean) {
  if (!card.privateMedia) return publicShareMediaUrl(card.url);
  if (!includePrivateMedia || !card.url || card.kind === 'site') return null;
  try {
    const url = new URL(card.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port
      || !/^[0-9a-f]{32}(?:\.[a-z]{2})?\.r2\.cloudflarestorage\.com$/i.test(url.hostname)
      || !url.searchParams.has('X-Amz-Signature')) return null;
    return url.href;
  } catch { return null; }
}

function ReviewMedia({ card, allowPrivate, onRefresh }: { card: Card; allowPrivate: boolean; onRefresh: () => void }) {
  const url = sourceFor(card, allowPrivate);
  const [opened, setOpened] = useState(false);
  const [failed, setFailed] = useState(false);
  const view = card.mediaView;
  const transform = view ? 'translate(' + view.x + '%, ' + view.y + '%) scale(' + view.zoom / 100 + ')' : undefined;
  if (failed && card.privateMedia && allowPrivate) return <button type="button" className="sb-review-link" onClick={onRefresh}>Reload media</button>;
  if (!url || failed) return <span className="sb-review-placeholder">{failed ? 'Media unavailable' : 'Media not shared'}</span>;
  if (card.kind === 'site') return <a className="sb-review-link" target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" href={url}>
    <ExternalLink size={16} aria-hidden="true"/> Open site
  </a>;
  if (!opened && (card.kind === 'video' || !card.privateMedia)) return <button type="button" className="sb-review-link"
    onClick={() => setOpened(true)}><Image size={16} aria-hidden="true"/>{card.kind === 'image' ? 'Load image' : 'Open video'}</button>;
  return card.kind === 'image'
    ? <img src={url} style={{ transform }} alt="Shared reference" referrerPolicy="no-referrer" decoding="async"
        loading="lazy" onError={() => setFailed(true)} />
    : <video src={url} controls playsInline preload="none" onError={() => setFailed(true)} aria-label="Shared reference video"/>;
}

function expired(error: unknown, unlocking: boolean) {
  const e = error as { status?: number; code?: string } | null;
  return e?.status === 404 || e?.status === 410 || ['invalid_link','expired','revoked','missing','link_closed'].includes(e?.code ?? '')
    || (!unlocking && (e?.status === 401 || e?.status === 403));
}

// Separate identity boundary for every capability, even on a fragment-only change.
export function HostedReviewGate(props: Props) {
  return <ScopedReview key={props.readKey ?? 'invalid'} {...props}/>;
}

function ScopedReview({ readKey, request }: Props) {
  const compact = useSyncExternalStore(subscribeCompactEditor,compactEditorMatches,()=>false);
  const tablet = useSyncExternalStore(subscribeTabletEditor,tabletEditorMatches,()=>false);
  const [gate, setGate] = useState<'checking' | 'ready' | 'retry' | 'closed' | 'redirecting'>('checking');
  const [review, setReview] = useState<Review>();
  const [readEpoch, setReadEpoch] = useState(0);
  const [board, setBoard] = useState<Board>('moodboard');
  const [pending, setPending] = useState<ReviewCardRef[]>([]);
  const [prompt, setPrompt] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const session = useRef(0);
  const expiry = useRef<number>();
  const [attempt, setAttempt] = useState(0);
  const check = useRef(request);
  check.current = request;
  const close = useCallback(() => {
    session.current++;
    setGate('closed'); setReview(undefined); setPending([]); setPassword(''); setPrompt(false); setError('');
  }, []);
  const moodComments=useMoodboardComments({
    enabled:gate==='ready'&&!!review&&!!readKey&&board==='moodboard',mode:'guest',onRevoked:close,guestProofScope:review?.workspaceId,
    request:(scope,draft)=>request('review-comments',draft,readKey??undefined,review?.workspaceId,draft?undefined:scope),
  });
  useEffect(() => {
    if (!readKey || !matchKey.test(readKey)) { close(); return; }
    const id = ++session.current;
    const verify = async (initial: boolean) => {
      if (id !== session.current) return;
      try {
        const status = await check.current('review-status', undefined, readKey) as { valid: boolean; editor?: boolean; expiresAt?: string };
        if (id !== session.current) return;
        if (!status?.valid) { close(); return; }
        if (status.expiresAt) {
          const deadline = Date.parse(status.expiresAt);
          if (!Number.isFinite(deadline) || deadline <= Date.now()) { close(); return; }
          expiry.current = deadline;
        }
        if (initial && status.editor === true && !hostedBrowserLocked()) {
          // A valid link and an existing instance editor session can open
          // the normal editor without asking for the password again.
          try {
            const editor = await check.current('review-unlock', { password:'' }, readKey) as Editor;
            if (id !== session.current) return;
            if (editor?.scope !== 'editor') throw Error('unavailable');
            navigateReviewToEditor(editor.workspaceId, 'moodboard', []);
            setGate('redirecting');
            return;
          } catch (reason) {
            if (id !== session.current) return;
            if ((reason as {status?:number})?.status !== 401) throw reason;
            // Session expired between status and resume. Show the password form.
          }
        }
        if (initial) setGate('ready');
      } catch (reason) {
        if (id !== session.current) return;
        if (expired(reason, false)) close();
        else if (initial) setGate('retry');
      }
    };
    void verify(true);
    const recheck = () => {
      if (id !== session.current) return;
      if (expiry.current && expiry.current <= Date.now()) close();
      else if (!document.hidden && !running.current) void verify(false);
    };
    const timer = window.setInterval(recheck, 60_000);
    document.addEventListener('visibilitychange', recheck);
    return () => { session.current++; window.clearInterval(timer); document.removeEventListener('visibilitychange', recheck); };
  }, [readKey, attempt, close]);

  async function perform(action: 'review-unlock' | 'review-read' | 'review-save') {
    if (!readKey || gate !== 'ready' || running.current) return;
    const unlocking = action === 'review-unlock';
    if ((unlocking && !password) || (action === 'review-save' && (!review || !pending.length))) return;
    if (expiry.current && expiry.current <= Date.now()) { close(); return; }
    const id = session.current;
    running.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const payload = unlocking ? { password } : action === 'review-save' ? { approvals: pending } : undefined;
      if (unlocking) setPassword('');
      const reply = await request(action, payload, readKey);
      if (id !== session.current) return;
      if (unlocking) {
        const editor = reply as Editor;
        if (editor?.scope !== 'editor' || (review && review.workspaceId !== editor.workspaceId)) throw Error('unavailable');
        navigateReviewToEditor(editor.workspaceId, board, pending);
        setHostedBrowserLocked(false);
        setGate('redirecting');
      } else if (action === 'review-read') {
        const wire = reply as Review & { boards?: Review['snapshot'] };
        const current = { ...wire, snapshot:wire?.boards ?? wire?.snapshot };
        if (!validReview(current) || (review && (review.workspaceId !== current.workspaceId || review.revision > current.revision))) throw Error('unavailable');
        if (current.expiresAt) {
          const deadline = Date.parse(current.expiresAt);
          if (!Number.isFinite(deadline) || deadline <= Date.now()) { close(); return; }
          expiry.current = deadline;
        }
        // A renewed short-lived media URL cannot retarget pending IDs to replacements.
        if (review && pending.length) {
          const next = pending.filter(entry => current.snapshot[entry.board].items.some(card =>
            same(entry, ref(entry.board, card)) && !card.approved));
          if (next.length !== pending.length) setNotice('Some cards changed or were already approved. Review your remaining approvals.');
          setPending(next);
        }
        setPassword(''); setReadEpoch(previous => previous + 1); setReview(current);
      } else if (review) {
        const result = reply as SaveResult;
        const next = applySave(review, pending, result);
        setReview(next); setPending([]);
        const saved = result.approved.length + result.alreadyApproved.length;
        const skipped = result.skipped.length;
        setNotice((saved ? saved + (saved === 1 ? ' approval saved.' : ' approvals saved.') : '')
          + (skipped ? ' ' + skipped + ' skipped: removed or replaced.' : ''));
      }
    } catch (reason) {
      if (id !== session.current) return;
      if (expired(reason, unlocking)) close();
      else {
        const status = (reason as { status?: number } | null)?.status;
        setError(reason instanceof HostedReviewHandoffError ? 'Could not carry over your pending approvals. Save them in Review first, then open the editor.'
          : unlocking && (status === 401 || status === 403) ? 'Incorrect password. Try again or continue in Review.'
          : status === 429 ? 'Too many requests. Try again later.'
            : action === 'review-save' ? 'Save was not confirmed. Your approvals are still pending. Try again.'
              : 'Could not open this workspace. Please try again.');
      }
    } finally {
      running.current = false;
      if (id === session.current) setBusy(false);
    }
  }

  const requestEditor = () => {
    if (running.current || !review) return;
    setPassword(''); setError(''); setPrompt(true);
  };
  const toggle = (card: Card) => {
    if (running.current || prompt || !review) return;
    if (card.approved) { requestEditor(); return; }
    const key = ref(board, card);
    setPending(values => values.some(item => same(item, key)) ? values.filter(item => !same(item, key)) : [...values, key]);
    setNotice(''); setError('');
  };
  useEffect(() => {
    if (!review || prompt) return;
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || (e.target as HTMLElement | null)?.closest?.(
        '.sb-card-comments,input,textarea,select,dialog,[contenteditable]:not([contenteditable="false"])')) return;
      const command = e.metaKey || e.ctrlKey;
      const letter = e.key.toLowerCase();
      if (command && letter === 's') { e.preventDefault(); if (!e.repeat) void perform('review-save'); return; }
      if (command && letter === 'z' && !e.shiftKey && pending.length) {
        e.preventDefault(); if (!e.repeat && !running.current) { setPending(values => values.slice(0, -1)); setError(''); } return;
      }
      if (!command && !e.altKey && letter === 'a') {
        const card = review.snapshot[board].items.find(item => item.id === active);
        if (card) { e.preventDefault(); if (!e.repeat) toggle(card); }
        return;
      }
      if (['delete','backspace'].includes(letter) || (command && ['0','+','=','-','y','z','v','x'].includes(letter))) {
        e.preventDefault(); if (!e.repeat) requestEditor();
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  const dismiss = () => { if (!running.current) { setPrompt(false); setPassword(''); setError(''); } };
  const submit = (e: FormEvent) => { e.preventDefault(); void perform('review-unlock'); };
  const form = <form className="sb-dialog-form sb-review-form" onSubmit={submit}>
    <label>Editor password
      <Input type="password" autoComplete="off" aria-label="Editor password" maxLength={1024} autoFocus={prompt}
        value={password} onValueChange={setPassword} disabled={busy} />
    </label>
    {error && <p className="sb-review-error" role="alert">{error}</p>}
    <div className="sb-review-actions">
      <Button type="submit" variant="filled" disabled={busy || !password}>Open project</Button>
      <Button type="button" disabled={busy} onClick={review ? dismiss : () => void perform('review-read')}>
        {review ? 'Back to Review' : 'Review'}
      </Button>
    </div>
  </form>;

  if (gate !== 'ready' || !review) {
    return <main className="sb-access-page sb-review-gate" data-theme="dark">
      <div className="sb-access-stage">
        <div className="sb-access-backdrop" data-glisse-backdrop="" aria-hidden="true"><div className="sb-access-dots" /></div>
        <Glass role="region" aria-labelledby="hosted-review-title" variant="regular" className="sb-access-surface sb-review-box">
          <LockKeyhole size={21} strokeWidth={1.6} aria-hidden="true"/>
          <h1 id="hosted-review-title">{gate === 'closed' ? 'Review link unavailable' : 'Shared workspace'}</h1>
          {gate === 'redirecting' ? <p className="sb-access-detail" role="status">Opening editor…</p>
            : gate === 'checking' ? <p className="sb-access-detail" role="status">Checking link…</p>
            : gate === 'closed' ? <p className="sb-access-detail">This link is invalid, expired or revoked.</p>
            : gate === 'retry' ? <><p className="sb-access-error" role="alert">Could not verify this link.</p><Button variant="filled" onClick={() => {
              setGate('checking'); setAttempt(previous => previous + 1);
            }}>Try again</Button></>
            : <><p className="sb-access-detail">Use the site’s password to open the editor, or choose Review to comment and approve references in this shared workspace.</p>{form}</>}
        </Glass>
      </div>
    </main>;
  }

  const sheet = review.snapshot[board];
  const saveApprovals = () => void perform('review-save');
  const canSaveApprovals = !busy && pending.length > 0;
  const selectBoard = (value: Board) => { setBoard(value); setActive(null); };
  const external = sheet.items.some(card => !card.privateMedia && !!publicShareMediaUrl(card.url));
  return <main className="sb-review-page" data-theme="dark" data-sb-tablet={tablet || undefined}>
    <EditorTooltips/>
    <div className="sb-review-top">
      {compact ? <div className="sb-review-compact-top" role="toolbar" aria-label="Review controls">
        <CompactBoardControls value={board} onValueChange={selectBoard}
          resetIcon={<RotateCcw size={16} strokeWidth={1.5} aria-hidden="true"/>} resetLabel="Reset"
          resetTooltip="Reset requires editor access" onReset={requestEditor} />
      </div> : <Glass variant="clear" className="sb-toolbar-material sb-review-chrome" data-glisse-refraction="off">
        <div className="sb-review-toolbar" role="group" aria-label="Review controls">
          <SegmentedControl className="sb-review-board-tabs" aria-label="Boards"
            items={boards.map(value=>({value,label:value==='moodboard'?'Moodboard':'Styleboard'}))}
            value={board} onValueChange={value=>{if(value==='moodboard'||value==='styleboard')selectBoard(value);}} />
          <Button type="button" data-tooltip="Reset requires editor access" aria-label="Reset"
            icon={<RotateCcw size={16} strokeWidth={1.5} aria-hidden="true"/>} onClick={requestEditor} />
          <Button type="button" className="sb-review-save" disabled={!canSaveApprovals}
            tint="var(--lg-on)" onClick={saveApprovals}>Save</Button>
        </div>
      </Glass>}
    </div>
    <div className="sb-review-summary">
      <p role="status">{notice || (pending.length ? pending.length + ' pending · Save to share your approvals.' : 'Review · Select a checkmark to approve.')}</p>
      {error && !prompt && <p className="sb-review-error" role="alert">{error}</p>}
      {external && <p>Opening external media may reveal your IP to its host.</p>}
      {moodComments.launcher}
      {moodComments.notice}
      {moodComments.dialog}
      {board==='styleboard' && readKey && <WorkspaceComments key={board} board={board} mode="guest" onRevoked={close}
        request={draft => request('review-comments', draft, readKey, review.workspaceId)} />}
    </div>
    <section className={'sb-review-cards sb-review-' + board} aria-label={board === 'moodboard' ? 'Moodboard' : 'Styleboard'}>
      {!sheet.items.length && <p className="sb-review-empty">No references on this board.</p>}
      {sheet.items.map((card, index) => {
        const draft = pending.some(item => same(item, ref(board, card)));
        const label = card.approved ? 'Approved. Editor access required to change' : draft ? 'Undo approval' : 'Approve';
        const approve = {className:'sb-review-approve', 'aria-label':label + ' · ' + card.kind + ' ' + (index + 1),
          'aria-pressed':!!card.approved || draft, 'data-tooltip':label, disabled:busy, onClick:() => toggle(card)};
        const icon = draft ? <Undo2 size={17} aria-hidden="true"/> : <Check size={18} aria-hidden="true"/>;
        return <article key={signature(ref(board, card))} className="sb-review-tile" data-approved={!!card.approved || draft}
          data-pending={draft || undefined} style={{ '--sb-card-aspect': card.gw / card.gh } as CSSProperties}
          onFocus={() => setActive(card.id)} onPointerDown={() => setActive(card.id)}>
          <ReviewMedia key={readEpoch} card={card}
            allowPrivate={review.includePrivateMedia === true} onRefresh={() => void perform('review-read')} />
          {compact ? <CompactButton {...approve} icon={icon} tint={approve['aria-pressed'] ? 'var(--lg-on)' : undefined}/>
            : <Button {...approve} icon={icon} tint={approve['aria-pressed'] ? 'var(--lg-on)' : undefined}/>}
          {moodComments.cardLayer(card)}
        </article>;
      })}
    </section>
    {compact && <div className="sb-review-mobile-save" role="group" aria-label="Save review">
      <CompactButton className="sb-review-mobile-save-button" aria-label="Save review approvals"
        disabled={!canSaveApprovals} onClick={saveApprovals} tint="var(--lg-on)">Save</CompactButton>
    </div>}
    {/* Mount this form only when open. No idle rehearse pass, and no marked
        backdrop in the active review canvas for the modal to filter. */}
    {prompt && <Modal open onOpenChange={open => { if (!open) dismiss(); }}
      dismissible={!busy} size="md" className="sb-review-dialog">
      <Modal.Header>
        <Modal.Title>Editor access required</Modal.Title>
        <Modal.Close data-side="far" data-tooltip="Close" disabled={busy} />
      </Modal.Header>
      <p className="sb-dialog-detail">This tool is for editors. Your unsaved approvals will be kept.</p>
      {form}
    </Modal>}
  </main>;
}
