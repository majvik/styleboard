import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button, Combobox, Glass, Modal } from 'glisse';
import { MessageCircle, RefreshCw, Trash2 } from 'lucide-react';
import { postedComment, readCommentPage, type CommentDraft, type CommentMode, type CommentPage } from './workspace-comments';
import { commentDeleteKey, postedAnchor, readThread, type Anchor, type AnchorDraft, type AnchorPost, type DeleteReceipt, type Scope } from './comment-anchors';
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
  initialAuthor='', knownNames=[], onPosted, deletion }: Omit<Props,'request'> & {request:(draft?:AnchorDraft|CommentDraft)=>Promise<unknown>;
    onClose:()=>void; scope?:Scope; placement?:Anchor; title?:string; readOnly?:boolean; initialAuthor?:string;
    knownNames?:string[]; onPosted?:(value:AnchorPost,deleteKey:string|undefined,expiresAt:number|null)=>void;
    deletion?:{canDelete:(id:string)=>boolean;execute:(id:string)=>Promise<DeleteReceipt>} }) {
  const [page, setPage] = useState<CommentPage>();
  const [author, setAuthor] = useState(initialAuthor);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<'loading' | 'posting' | 'deleting' | null>('loading');
  const [confirm, setConfirm] = useState<string>();
  const [notice,setNotice] = useState('');
  const titleRef = useRef<HTMLHeadingElement|null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const epoch = useRef(0);
  const running = useRef(false);

  async function run(draft?: CommentDraft|AnchorDraft) {
    if (running.current) return;
    running.current = true;
    const id = ++epoch.current;
    setBusy(draft ? 'posting' : 'loading');
    setError('');setNotice('');
    try {
      const result = await request(draft);
      if (epoch.current !== id) return;
      if (draft && page) {
        const pin = 'cardId' in draft ? postedAnchor(result,mode,draft) : undefined;
        const row = pin ?? postedComment(result, mode, draft);
        if(pin)onPosted?.(pin,commentDeleteKey(result),draft.shareExpiresAt);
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

  function askDelete(id:string, from:HTMLButtonElement) {
    restoreFocus.current=from;
    setConfirm(id);setError('');setNotice('');
    requestAnimationFrame(()=>cancelRef.current?.focus({preventScroll:true}));
  }
  function stopDelete() {
    const target=restoreFocus.current;
    setConfirm(undefined);
    requestAnimationFrame(()=>(target?.isConnected?target:titleRef.current)?.focus({preventScroll:true}));
  }
  async function confirmDelete(id:string) {
    if(running.current || !deletion?.canDelete(id) || confirm!==id) return;
    running.current=true;
    const token=++epoch.current;
    setBusy('deleting');setError('');
    try {
      const result=await deletion.execute(id);
      if(epoch.current!==token)return;
      if(result.threadRemoved){onClose();return;}
      setPage(old=>old&&({...old,comments:old.comments.filter(item=>item.id!==id)}));
      setConfirm(undefined);setNotice('Comment deleted.');
      requestAnimationFrame(()=>titleRef.current?.focus({preventScroll:true}));
    }catch(error){
      if(epoch.current!==token)return;
      const {status, code}=(error??{}) as {status?:number;code?:string};
      if(mode==='guest' && code!=='comment_delete_denied' && [401,403,404,410].includes(status??0)) { onRevoked?.();return; }
      stopDelete();
      setError(code==='comment_delete_denied'?'You can only delete your own comments on this device.'
        :status===409?'This comment changed. Refresh the thread before trying again.'
          :'Deletion not confirmed. Refresh the thread to check.');
    }finally{
      if(epoch.current===token){running.current=false;setBusy(null);}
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
  const anchoredMoodboard = scope?.board === 'moodboard';
  const audience = local ? 'Local · Only in this browser.'
    : page?.shareExpiresAt ? 'Visible to everyone with the current Review link.' : 'Only you can see new comments.';
  return <Modal open className="sb-site-dialog sb-comments" data-glisse-refraction="off" size="lg"
    onOpenChange={next => { if (!next) onClose(); }}>
    <Modal.Header>
      <Button className="sb-modal-refresh" type="button" aria-label="Refresh comments" data-tooltip="Refresh comments"
        icon={<RefreshCw size={15} aria-hidden="true" />} disabled={!!busy} onClick={() => void run()} />
      <Modal.Title tabIndex={-1} ref={node => { titleRef.current=node;node?.setAttribute('autofocus',''); }}>{title}</Modal.Title>
      <Modal.Close data-side="far" data-tooltip="Close" />
    </Modal.Header>
    <div className="sb-comments-content" aria-busy={!!busy}>
      <p className="sb-comments-context"><strong>{board === 'moodboard' ? 'Moodboard' : 'Styleboard'}</strong>
        {readOnly ? <span>Older notes without an assigned card.</span>
          : page && <span>{audience}</span>}</p>
      {busy === 'loading' && <p role="status">Loading comments…</p>}
      {error && <p role="alert" className="sb-project-share-error">{error}</p>}
      {busy==='deleting' && <p role="status">Deleting…</p>}
      {notice && <p role="status">{notice}</p>}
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
                  { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>
                {deletion?.canDelete(row.id) && <button type="button" className="sb-comment-delete"
                  aria-label="Delete comment" disabled={!!busy || confirm===row.id}
                  onClick={event=>askDelete(row.id,event.currentTarget)}>
                  <Trash2 size={14} aria-hidden="true" focusable="false"/>
                </button>}
              </div>
              <p dir="auto">{row.text}</p>
              {confirm===row.id && <div role="group" aria-label="Confirm comment deletion" className="sb-comment-delete-check">
                <span>Delete this comment?</span>
                <Button ref={cancelRef} type="button" size="sm" disabled={!!busy} onClick={stopDelete}>Cancel</Button>
                <Button type="button" size="sm" tint="#ff716c" disabled={!!busy} onClick={()=>void confirmDelete(row.id)}>Delete</Button>
              </div>}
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
            <Button type="submit" variant={anchoredMoodboard ? 'glass' : 'filled'}
              className={anchoredMoodboard ? 'sb-moodboard-comment-submit' : undefined}
              tint={anchoredMoodboard ? '#85c5ff' : undefined} disabled={!canPost}>
              {busy === 'posting' ? 'Posting…' : 'Post comment'}
            </Button>
          </div>
        </form>}
      </>}
    </div>
  </Modal>;
}
