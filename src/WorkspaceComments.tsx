import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Combobox, Glass, Modal } from 'glisse';
import { MessageCircle, RefreshCw } from 'lucide-react';
import { postedComment, readCommentPage, type CommentDraft, type CommentMode, type CommentPage } from './workspace-comments';
import { postedAnchor, readThread, type Anchor, type AnchorDraft, type AnchorPost, type Scope } from './comment-anchors';
import './workspace-comments.css';

type Props = {
  board: CommentDraft['board'];
  mode: CommentMode;
  request: (draft?: CommentDraft) => Promise<unknown>;
  onRevoked?: () => void;
};

export function WorkspaceComments(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <Button className="sb-comments-launch sb-compact-glisse" aria-haspopup="dialog" type="button"
      aria-label="Comments" data-tooltip="Comments" aria-expanded={open} onClick={() => setOpen(true)}
      icon={<MessageCircle size={17} strokeWidth={1.6} aria-hidden="true" />}>
      {props.mode === 'guest' ? 'Comments' : undefined}
    </Button>
    {open && createPortal(<Discussion {...props} onClose={() => setOpen(false)} />, document.body)}
  </>;
}

export function Discussion({ mode, board, request, onRevoked, onClose, scope, placement, title='Comments', readOnly,
  initialAuthor='', knownNames=[], onPosted }: Omit<Props,'request'> & {request:(draft?:AnchorDraft|CommentDraft)=>Promise<unknown>;
    onClose:()=>void; scope?:Scope; placement?:Anchor; title?:string; readOnly?:boolean; initialAuthor?:string;
    knownNames?:string[]; onPosted?:(value:AnchorPost)=>void }) {
  const [page, setPage] = useState<CommentPage>();
  const [author, setAuthor] = useState(initialAuthor);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'loading' | 'posting' | null>('loading');
  const list = useRef<HTMLOListElement>(null);
  const epoch = useRef(0);
  const running = useRef(false);

  async function run(draft?: CommentDraft|AnchorDraft) {
    if (running.current) return;
    running.current = true;
    const id = ++epoch.current;
    setBusy(draft ? 'posting' : 'loading');
    setError('');
    try {
      const result = await request(draft);
      if (epoch.current !== id) return;
      if (draft && page) {
        const pin = 'cardId' in draft ? postedAnchor(result,mode,draft) : undefined;
        const row = pin ?? postedComment(result, mode, draft);
        if(pin)onPosted?.(pin);
        setPage({ ...page, comments: [...page.comments, row].slice(-200) });
        setText('');
        setAuthor(row.author);
      } else {
        const loaded=scope ? readThread(result,mode,scope) : readCommentPage(result,mode);
        setPage(readOnly ? {...loaded,comments:loaded.comments.filter(row=>row.board===board)} : loaded);
      }
      if (list.current) list.current.scrollTop = 0;
    } catch (reason) {
      if (epoch.current !== id) return;
      const { status } = (reason ?? {}) as { status?: number };
      if (mode === 'guest' && [401,403,404,410].includes(status ?? 0)) { onRevoked?.(); return; }
      // Never replay a private draft automatically after the audience changes.
      if (!draft || [401,403,404,409,410].includes(status ?? 0)) setPage(undefined);
      setError(status === 409 ? 'Sharing changed. Refresh and check who can see your comment before posting.'
        : status === 429 ? 'Too many comments. Please try again later.'
        : status === 400 ? 'Check your name and comment for unsupported characters.'
        : draft ? 'Post not confirmed. Refresh to check before trying again.'
        : 'Comments unavailable. Try refreshing.');
    } finally {
      if (epoch.current === id) { running.current = false; setBusy(null); }
    }
  }

  // The parent keys this boundary to the active board, workspace and access scope.
  useEffect(() => {
    void run();
    return () => { epoch.current++; running.current = false; };
  }, []);

  const canPost = !!page && !busy && !!author.trim() && !!text.trim()
    && !(mode === 'local' && page.comments.length >= 200);
  function post(event: FormEvent) {
    event.preventDefault();
    if (!readOnly && canPost && page) void run({
      board, author: author.normalize('NFC').trim().replace(/\s+/gu, ' '),
      text: text.replace(/\r\n?/gu,'\n').trim(), shareExpiresAt: page.shareExpiresAt,
      ...(placement?{ cardId:placement.cardId,cardVersion:placement.cardVersion??undefined,
        threadId:placement.threadId||undefined,x:placement.x,y:placement.y }:{}),
    });
  }
  const recent = page?.comments.slice().reverse() ?? [];
  const visible = recent.filter(row => row.board === board);
  // A controlled value keeps a new, free-form name on blur in Glisse.
  const names = new Set([...knownNames,...recent.map(row => row.author)]);
  if (author) names.add(author);
  const local = mode === 'local';
  const audience = local ? 'Local · Only in this browser.'
    : page?.shareExpiresAt ? 'Visible to everyone with the current Review link.' : 'Only you can see new comments.';
  return <Modal open className="sb-site-dialog sb-comments" data-glisse-refraction="off" size="lg"
    onOpenChange={next => { if (!next) onClose(); }}>
    <Modal.Header>
      <Button className="sb-modal-refresh" type="button" aria-label="Refresh comments" data-tooltip="Refresh comments"
        icon={<RefreshCw size={15} aria-hidden="true" />} disabled={!!busy} onClick={() => void run()} />
      <Modal.Title tabIndex={-1} ref={title => title?.setAttribute('autofocus', '')}>{title}</Modal.Title>
      <Modal.Close data-side="far" data-tooltip="Close" />
    </Modal.Header>
    <div className="sb-comments-content" aria-busy={!!busy}>
      <p className="sb-comments-context"><strong>{board === 'moodboard' ? 'Moodboard' : 'Styleboard'}</strong>
        {readOnly ? <span>Older notes without an assigned card.</span>
          : page && <span>{audience}</span>}</p>
      {busy === 'loading' && <p role="status">Loading comments…</p>}
      {error && <p role="alert" className="sb-project-share-error">{error}</p>}
      {page && <>
        {recent.length === 200 && <p role="status">{local
          ? 'Local limit reached: 200 comments per workspace.'
          : scope ? 'Showing the latest 200 replies.' : 'Showing the latest 200 comments across both boards.'}</p>}
        {visible.length === 0 ? <p className="sb-comments-empty">{scope?'No comments at this point yet.':'No comments on this board yet.'}</p>
          : <ol className="sb-comments-list" ref={list} aria-label="Comments on this board" aria-live="polite">
            {visible.map(row => <li key={row.id}>
              <div><strong><bdi>{row.author}</bdi></strong>
                {!local && <span>{row.role === 'owner' ? 'Owner' : 'Guest'}{!row.shared && ' · Private'}</span>}
                <time dateTime={new Date(row.createdAt).toISOString()}>{new Date(row.createdAt).toLocaleString(undefined,
                  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time></div>
              <p dir="auto">{row.text}</p>
            </li>)}
          </ol>}
        {!readOnly && <form className="sb-dialog-form sb-comments-form" onSubmit={post}>
          <Combobox aria-label="Display name" placeholder="Type or choose a name"
            items={Array.from(names, value => ({ value }))} value={author || null} inputValue={author}
            onInputValueChange={setAuthor} onValueChange={next => setAuthor(next ?? '')}
            maxLength={48} disabled={!!busy} empty="Type a new name" />
          <Glass data-sb-field="" data-glisse-refraction="off" className="sb-comments-message">
            <textarea aria-label="Comment" rows={3} placeholder="Add a comment…" maxLength={2000}
              value={text} onChange={event => setText(event.currentTarget.value)} disabled={!!busy} />
          </Glass>
          <div className="sb-comments-actions"><small>{text.length} / 2000</small>
            <Button type="submit" variant="filled" disabled={!canPost}>
              {busy === 'posting' ? 'Posting…' : 'Post comment'}
            </Button>
          </div>
        </form>}
      </>}
    </div>
  </Modal>;
}
