import { useRef, useState } from 'react';
import { Button, Input, Modal } from 'glisse';
import { ProjectShareError, SHARE_DAYS, SHARE_BOARDS, projectShareUrl, type ProjectShareRecord, type ProjectShareSnapshot } from './project-share';

export type ProjectShareSummary = { snapshot: ProjectShareSnapshot; workspaces: number; total: number; unavailable: number; includesShared: boolean };
const humanError = (error: unknown) => {
  if (error instanceof ProjectShareError) {
    if (error.code === 'rate') return 'The site’s sharing limit has been reached. Try later.';
    if (error.code === 'limit') return 'This snapshot is too large to share.';
    if (error.code === 'invalid') return 'The project changed or its board data cannot be shared.';
  }
  return 'The sharing service is unavailable. Check the site’s sharing setup and try again.';
};

export function ProjectShareDialog({ projectName, draft, current, onPublish, onRevoke, onClose }: {
  projectName: string;
  draft: ProjectShareSummary | null;
  current: ProjectShareRecord | null;
  onPublish: () => Promise<{ record: ProjectShareRecord; remembered: boolean }>;
  onRevoke: (record: ProjectShareRecord) => Promise<void>;
  onClose: () => void;
}) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [remembered, setRemembered] = useState(true);
  const [revoked, setRevoked] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const externalLinks = reviewOpen && draft ? [...new Set(draft.snapshot.workspaces.flatMap(workspace =>
    SHARE_BOARDS.flatMap(board => workspace.boards[board].items.flatMap(tile => tile.url ? [tile.url] : []))))] : [];

  async function copy(record: ProjectShareRecord) {
    const url = projectShareUrl(location.href, record.readKey);
    try {
      await navigator.clipboard.writeText(url);
      setStatus('Link copied.');
    } catch {
      setShowUrl(true);
      setStatus('Clipboard access is unavailable. Select and copy the link below.');
    }
  }

  async function publish() {
    if (pending.current || !draft || current) return;
    pending.current = true;
    setBusy(true); setError(''); setStatus('');
    try {
      const result = await onPublish();
      setRemembered(result.remembered);
      await copy(result.record);
    } catch (reason) { setError(humanError(reason)); }
    finally { pending.current = false; setBusy(false); }
  }
  async function revoke() {
    if (pending.current || !current) return;
    pending.current = true;
    setBusy(true); setError(''); setStatus('');
    try {
      await onRevoke(current);
      setRevoked(true); setConfirmRevoke(false); setShowUrl(false);
      setStatus('Link revoked. Open sharing again to create a new snapshot.');
    } catch (reason) { setError(humanError(reason)); }
    finally { pending.current = false; setBusy(false); }
  }
  return <Modal open onOpenChange={visible => { if (!visible && !pending.current) onClose(); }}
    className="sb-site-dialog sb-project-share-dialog" data-glisse-refraction="off" dismissible={!busy} size="md"
    footer={<>
      <Button disabled={busy} onClick={onClose}>Close</Button>
      {!!draft && !current && !revoked && <Button variant="filled" disabled={busy} loading={busy} onClick={() => void publish()}>
        Create and copy link
      </Button>}
      {current && (confirmRevoke
        ? <Button destructive disabled={busy} loading={busy} onClick={() => void revoke()}>Revoke link</Button>
        : <Button disabled={busy} onClick={() => void copy(current)}>Copy link</Button>)}
    </>}>
    <Modal.Header>
      <Modal.Title>Project link</Modal.Title>
      <Modal.Close data-side="far" data-tooltip="Close" disabled={busy} />
    </Modal.Header>
    <strong>{projectName}</strong>
    {!current && draft && !revoked && <>
      <p className="sb-dialog-detail">Anyone with the link can see a read-only snapshot of {draft.workspaces}
        {' '}{draft.workspaces === 1 ? 'workspace' : 'workspaces'} for {SHARE_DAYS} days. Later edits won’t update it.</p>
      <p className="sb-dialog-detail">Archived workspaces are excluded.
        {draft.unavailable ? ' ' + draft.unavailable + ' of ' + draft.total + ' tiles will show placeholders for local or restricted media.' : ''}
        {draft.includesShared ? ' Shared uses this browser’s cached copy.' : ''}</p>
      <Button size="sm" disabled={busy} aria-expanded={reviewOpen} onClick={() => setReviewOpen(open => !open)}>Review what’s included</Button>
      {reviewOpen && <div className="sb-share-review">
        <p>Workspaces</p>
        <ul>{draft.snapshot.workspaces.map((workspace, index) => <li key={index}>{workspace.name}</li>)}</ul>
        <p>External links</p>
        {externalLinks.length ? <ul>{externalLinks.map(url => <li key={url}>{url}</li>)}</ul>
          : <p>No external media links will be sent.</p>}
      </div>}
    </>}
    {current && <>
      <p className="sb-dialog-detail">Read-only snapshot. Expires <time dateTime={current.expiresAt}>{new Date(current.expiresAt).toLocaleString()}</time>.</p>
      {!remembered && <p className="sb-dialog-detail">This browser couldn’t remember the link. You can revoke it before closing this window.</p>}
      {confirmRevoke ? <p className="sb-dialog-detail">Anyone with this link will lose access.</p>
        : <Button size="sm" disabled={busy} onClick={() => setConfirmRevoke(true)}>Revoke link…</Button>}
      {showUrl && <div className="sb-dialog-form sb-share-copy-field"><label>Project link
        <Input aria-label="Project link" value={projectShareUrl(location.href, current.readKey)} readOnly onFocus={event => event.currentTarget.select()} />
      </label></div>}
    </>}
    {status && <p className="sb-project-share-feedback" role="status">{status}</p>}
    {error && <p className="sb-project-share-error" role="alert">{error}</p>}
  </Modal>;
}
