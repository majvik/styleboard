import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ExternalLink, Film, Image, Link, Lock, Play } from 'lucide-react';
import { Button, Glass, SegmentedControl, Select } from 'glisse';
import { loadProjectShare, type ProjectShareSnapshot, type SharedBoardName } from './project-share';
import './project-share-viewer.css';

type LoadState = { key: string; snapshot?: ProjectShareSnapshot; failed?: boolean };
type Board = ProjectShareSnapshot['workspaces'][number]['boards'][SharedBoardName];
const IMAGE_CAP = 32;

function mediaUrl(value: string | null) {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    // Request only absolute public HTTPS URLs. Never resolve a reference relative to the share link.
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !host.includes('.')
      || /^(?:\d+\.){3}\d+$/.test(host) || host === 'localhost'
      || /\.(?:localhost|local|internal|test|invalid)$/.test(host)) return null;
    return url.href;
  } catch { return null; }
}

function sameIds(previous: ReadonlySet<number>, next: ReadonlySet<number>) {
  return previous.size === next.size && [...next].every(id => previous.has(id));
}

function ShareCanvas({ board, allowExternal }: { board: Board; allowExternal: boolean }) {
  const artboard = useRef<HTMLDivElement>(null);
  const [images, setImages] = useState<ReadonlySet<number>>(() => new Set());
  const [manualImage, setManualImage] = useState<number | null>(null);
  const [playingVideo, setPlayingVideo] = useState<number | null>(null);
  const [failed, setFailed] = useState<ReadonlySet<number>>(() => new Set());

  useEffect(() => {
    const root = artboard.current;
    if (!allowExternal || !root || typeof IntersectionObserver === 'undefined') return;
    let active = true;
    const visible = new Set<number>();
    const watcher = new IntersectionObserver(entries => {
      if (!active) return;
      for (const entry of entries) {
        const card = Number((entry.target as HTMLElement).dataset.projectShareImage);
        if (!Number.isSafeInteger(card)) continue;
        if (entry.isIntersecting) visible.add(card); else visible.delete(card);
      }
      const next = new Set([...visible].sort((a, b) => a - b).slice(0, IMAGE_CAP));
      setImages(previous => sameIds(previous, next) ? previous : next);
    }, { rootMargin: '112px', threshold: .01 });
    root.querySelectorAll('[data-project-share-image]').forEach(node => watcher.observe(node));
    return () => { active = false; watcher.disconnect(); };
  }, [allowExternal, board]);

  const recordFailure = (index: number) => setFailed(previous => new Set([...previous, index]));
  return <div className="sb-share-artboard" ref={artboard} aria-label="Shared artboard"
    style={{ aspectRatio: board.width + ' / ' + board.height }}>
    {board.items.map((item, index) => {
      const url = allowExternal ? mediaUrl(item.url) : null;
      const isImage = item.kind === 'image';
      const isVideo = item.kind === 'video';
      const unavailable = failed.has(index);
      const style: CSSProperties = {
        left: (item.x / board.width * 100) + '%', top: (item.y / board.height * 100) + '%',
        width: (item.w / board.width * 100) + '%', height: (item.h / board.height * 100) + '%',
      };
      return <div key={index} className="sb-share-card" style={style} data-approved={item.approved || undefined}
        data-project-share-image={isImage && url ? index : undefined}>
        {isImage && url && !unavailable && (images.has(index) || manualImage === index)
          ? <img src={url} alt={item.approved ? 'Approved image reference' : 'Image reference'}
            loading="lazy" decoding="async" fetchPriority="low" referrerPolicy="no-referrer" onError={() => recordFailure(index)} />
          : isVideo && url && !unavailable && playingVideo === index
            ? <video src={url} controls playsInline preload="none" aria-label="Video reference" onError={() => recordFailure(index)} />
            : <div className="sb-share-placeholder">
              {!unavailable && url ? (isImage
                ? <button type="button" onClick={() => setManualImage(index)}><Image size={15} aria-hidden="true" /> Load image</button>
                : isVideo ? <button type="button" onClick={() => setPlayingVideo(index)}><Play size={15} aria-hidden="true" /> Open video</button>
                  : <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
                    <ExternalLink size={15} aria-hidden="true" /> Open site <span className="sb-share-sr"> in a new tab</span></a>)
                : <span>{isImage ? <Image size={15} aria-hidden="true" /> : isVideo ? <Film size={15} aria-hidden="true" /> : <Link size={15} aria-hidden="true" />}
                  {unavailable || (allowExternal && !url) ? 'Media unavailable' : isImage ? 'Image' : isVideo ? 'Video' : 'Site'}</span>}
            </div>}
      </div>;
    })}
  </div>;
}

function SharePreview({ snapshot }: { snapshot: ProjectShareSnapshot }) {
  const [workspaceIndex, setWorkspaceIndex] = useState(0);
  const [board, setBoard] = useState<SharedBoardName>('moodboard');
  const [allowExternal, setAllowExternal] = useState(false);
  const workspace = snapshot.workspaces[workspaceIndex];
  return <main className="sb-share-viewer" data-theme="dark">
    <meta name="referrer" content="no-referrer" />
    <div className="sb-share-header">
      <div className="sb-share-name"><p>Read-only project</p><h1>{snapshot.name}</h1></div>
      {workspace && <div className="sb-share-workspaces">
        <label htmlFor="sb-share-workspace">Workspace</label>
        <Select id="sb-share-workspace" size="md" value={String(workspaceIndex)}
          items={snapshot.workspaces.map((item, index) => ({ value: String(index), label: item.name }))}
          onValueChange={value => {
            const index = Number(value);
            if (snapshot.workspaces[index]) setWorkspaceIndex(index);
          }} />
      </div>}
    </div>
    {workspace ? <>
      <div className="sb-share-bar">
        <SegmentedControl className="sb-share-tabs" aria-label="Boards"
          items={[{ value:'moodboard', label:'Moodboard' }, { value:'styleboard', label:'Styleboard' }]}
          value={board} onValueChange={value => { if(value==='moodboard'||value==='styleboard')setBoard(value); }} />
        <div className="sb-share-external">
          <Button size="sm" type="button" aria-pressed={allowExternal} aria-describedby="sb-share-external-note"
            onClick={() => setAllowExternal(value => !value)}>
            {allowExternal ? 'Hide external media' : 'Load external media'}
          </Button>
          <p id="sb-share-external-note">External hosts may receive your IP address. Videos and sites only open when you choose.</p>
        </div>
      </div>
      <ShareCanvas key={workspaceIndex + ':' + board + ':' + allowExternal} board={workspace.boards[board]} allowExternal={allowExternal} />
      {workspace.boards[board].items.length === 0 && <p className="sb-share-empty">No references on this board.</p>}
    </> : <p className="sb-share-empty">No workspaces were shared.</p>}
  </main>;
}

export function ProjectShareViewer({ readKey }: { readKey: string | null }) {
  const [result, setResult] = useState<LoadState>();
  useEffect(() => {
    if (!readKey) return;
    const request = new AbortController();
    void loadProjectShare(readKey, request.signal).then(result => {
      if (!request.signal.aborted) setResult({ key: readKey, snapshot: result.snapshot });
    }, () => {
      if (!request.signal.aborted) setResult({ key: readKey, failed: true });
    });
    return () => request.abort();
  }, [readKey]);
  const current = result?.key === readKey ? result : undefined;
  if (current?.snapshot) return <SharePreview snapshot={current.snapshot} />;
  return <main className="sb-share-viewer sb-share-viewer-status" data-theme="dark">
    <Glass variant="regular" className="sb-share-status-card" data-glisse-refraction="off" aria-labelledby="sb-share-status-title">
      <Lock size={19} aria-hidden="true" />
      {readKey && !current?.failed
        ? <><h1 id="sb-share-status-title">Opening shared project</h1><p role="status">Loading preview…</p></>
        : <><h1 id="sb-share-status-title">Share link unavailable</h1><p>This link may be incorrect, expired, or revoked.</p></>}
    </Glass>
  </main>;
}
