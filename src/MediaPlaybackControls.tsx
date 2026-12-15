import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from 'glisse';
import { wantsAutoplay } from './tile-media';
import { CompactButton } from './CompactBoardControls';
import { Camera, CircleStop, Image, Pause, Play, ToggleLeft, ToggleRight } from 'lucide-react';
import type { LocalMediaPreviewPool } from './local-media-preview';
import { attachVideoResume, type VideoResumeController } from './video-resume';
import { canCaptureSite, startSiteCapture, type SiteCaptureStop } from './site-resume';
import { MAX_FRAME_BYTES, isLocalFrame, isPlaybackDigest, type PlaybackFrame } from './media-playback';
import type { PlaybackCard, PlaybackSession } from './playback-session';

type Notify = (text:string, kind:'ok'|'err') => void;
type Props = {
  session:PlaybackSession;
  card:PlaybackCard;
  kind:'video'|'site'|'image';
  pool:LocalMediaPreviewPool;
  root:RefObject<HTMLDivElement>;
  siteFrame:RefObject<HTMLIFrameElement>;
  siteLoaded:boolean;
  compact:boolean;
  allowed:boolean;
  autoplayAllowed:boolean;
  active:boolean;
  source:string | null;
  failed:boolean;
  markFailed:(v:boolean) => void;
  setActive:(id:string, value:boolean) => void;
  notify:Notify;
};

function usePoster(frame:PlaybackFrame | undefined, pool:LocalMediaPreviewPool) {
  const [local, setLocal] = useState<{id:string; pool:LocalMediaPreviewPool; src:string}>();
  const url = frame?.url;
  const id = frame && isLocalFrame(frame)
    ? frame.url.slice('idb://'.length) : undefined;
  useEffect(() => {
    if (!id) return;
    let live = true;
    const lease = pool.retain(id);
    void lease.source.then(src => {
      if (live && src) setLocal({id,pool,src});
    });
    return () => { live = false; lease.release(); };
  },[pool,id,frame?.digest]);
  if (id) return local?.id === id && local.pool === pool ? local.src : undefined;
  // Never load arbitrary preview URLs from imported or stale board snapshots.
  if (frame?.mediaKey && isPlaybackDigest(frame.digest) && typeof url === 'string' && url.startsWith('/.netlify/functions/hosted-workspace?op=media&board=') && url.endsWith('&frame=' + frame.digest)) return url;
}

/** Do not keep sandboxed sites running in hidden tabs or off-screen selections. */
function useSiteVisible(root:Props['root'], enabled:boolean) {
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    const tile = root.current;
    if (!enabled || !tile) { setVisible(false); return; }
    const doc = tile.ownerDocument;
    let intersects = typeof IntersectionObserver === 'undefined';
    const refresh = () => setVisible(intersects && !doc.hidden);
    const observer = !intersects ? new IntersectionObserver(entries => {
      intersects = !!entries[entries.length-1]?.isIntersecting;
      refresh();
    }) : undefined;
    observer?.observe(tile);
    doc.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      observer?.disconnect();
      doc.removeEventListener('visibilitychange', refresh);
    };
  }, [enabled,root]);
  return enabled && visible;
}

export function useTilePlayback({session,card,kind,pool,root,siteFrame,siteLoaded,compact,allowed,autoplayAllowed,active,source,failed,markFailed,setActive,notify}:Props) {
  const [capture, setCapture] = useState<'idle'|'pending'|'active'>('idle');
  const stopRef = useRef<() => void>();
  const flushCapture = useRef<() => Promise<void>>();
  const video = useRef<HTMLVideoElement>(null);
  const stillInput = useRef<HTMLInputElement>(null);
  const [previewVersion, setPreviewVersion] = useState(0);
  const previewRequest = useRef(0);
  const controller = useRef<VideoResumeController>();
  const poster = usePoster(kind === 'image' ? undefined : card.playback?.frame, pool);
  const autoplay = wantsAutoplay(card);
  const autoRunning = autoplay && autoplayAllowed;
  const siteCapture = kind === 'site' && canCaptureSite();
  const siteLive = useSiteVisible(root, kind === 'site' && allowed && (active || autoRunning));
  const liveVideo = kind === 'video' && allowed && !failed && !!source;
  const origin = JSON.stringify([session.scope,card.id,card.mediaKey || card.url,card.version]);
  useLayoutEffect(() => () => { previewRequest.current++; }, [origin,source,session]);
  function showStill(sequence:number) {
    if (sequence === previewRequest.current && video.current?.paused !== false) {
      setActive(card.id,false);
      setPreviewVersion(value => value + 1);
    }
  }
  function previewVideo() {
    const sequence = ++previewRequest.current;
    const pending = controller.current?.capturePreview();
    if (!pending) {
      // No await here: Chromium/Safari require the initiating user gesture.
      stillInput.current?.click();
      return;
    }
    setActive(card.id,false);
    void pending.then(() => showStill(sequence)).catch(() => notify('Could not capture this video. The previous preview is kept.', 'err'));
  }
  function importStill(file:File) {
    const sequence = ++previewRequest.current;
    const pending = (async () => {
      try {
        const frame = await prepareStill(file);
        if (sequence !== previewRequest.current) return;
        if (kind === 'site') {
          if (stopRef.current) await stop();
          if (sequence !== previewRequest.current) return;
          await session.update(card,{frame,autoplay:false});
          if (sequence === previewRequest.current) setActive(card.id,false);
          return;
        }
        const player = controller.current;
        player?.setAutoplay(false);
        video.current?.pause();
        setActive(card.id,false);
        // Let the pause sample settle before replacing it with the chosen image.
        await player?.flush().catch(() => {});
        if (sequence !== previewRequest.current) return;
        await session.update(card,{frame,autoplay:false});
        showStill(sequence);
      } catch {
        if (sequence === previewRequest.current) notify('Choose a JPG, PNG or WebP under 12 MB.', 'err');
      }
    })();
    // Saving immediately after the picker closes must wait for this selected file.
    // The chooser itself is never registered and cannot block Save.
    const release = session.register(() => pending);
    void pending.finally(release);
  }
  function previewSite() {
    if (stopRef.current) { void stop(); return; }
    if (!siteCapture) { stillInput.current?.click(); return; }
    if (!siteLive) {
      setActive(card.id,true);
      notify('Opening the site. To save its visible content, choose Capture this site and share this tab only.', 'ok');
      return;
    }
    const iframe = siteFrame.current;
    if (!siteLoaded || !iframe) { notify('Wait for the site to load, or choose a preview image.', 'ok'); return; }
    record(iframe);
  }
  const preview = kind === 'video' ? previewVideo : previewSite;
  const previewGesture = useRef(preview);
  useLayoutEffect(() => { previewGesture.current = preview; });
  // Chromium consumes video double-taps before generating a dblclick. Only
  // consume the second tap, never a drag, pinch, native bar or Approve target.
  useEffect(() => {
    const node = root.current;
    if (!node || !compact || kind === 'image') return;
    let first: {x:number;y:number;at:number} | undefined;
    let start: {x:number;y:number;at:number;second:boolean} | undefined;
    const reset = () => { first = undefined; start = undefined; };
    function down(event:TouchEvent) {
      const touch = event.touches[0];
      if (!touch || event.touches.length !== 1 || (event.target as Element).closest('button,a,input')) return reset();
      const bounds = video.current?.getBoundingClientRect();
      if (bounds && touch.clientY >= bounds.bottom - Math.min(42,bounds.height/4)) return reset();
      const x = touch.clientX, y = touch.clientY, at = performance.now();
      const second = !!first && at-first.at < 360 && Math.hypot(x-first.x,y-first.y) < 28;
      if (second && event.cancelable) event.preventDefault();
      start = {x,y,at,second};
    }
    function up(event:TouchEvent) {
      const point = event.changedTouches[0];
      if (!point || event.touches.length || !start || performance.now()-start.at > 330 ||
        Math.hypot(start.x-point.clientX,start.y-point.clientY)>8) return reset();
      if (start.second) {
        if (event.cancelable) event.preventDefault();
        previewGesture.current();
        reset();
      } else {
        first = start;
        start = undefined;
      }
    }
    node.addEventListener('touchstart',down,{capture:true,passive:false});
    node.addEventListener('touchend',up,{capture:true,passive:false});
    node.addEventListener('touchcancel',reset,true);
    return () => {
      node.removeEventListener('touchstart',down,true);
      node.removeEventListener('touchend',up,true);
      node.removeEventListener('touchcancel',reset,true);
    };
  // Only identity changes should discard the first tap of a gesture.
  },[root,kind,compact,origin,source,session]);
  // Timeline and poster changes must not remount a player or seek it back.
  useLayoutEffect(() => {
    if (!liveVideo || !video.current) return;
    const player = attachVideoResume(video.current, {
      sourceKey:origin, position:card.playback?.position, autoplay, permitted:autoplayAllowed,
      onCapture: sample => session.update(card,sample),
      onAutoplayBlocked:() => notify('Autoplay was blocked. Press Play to start the video.', 'err'),
      onManualPause:() => { void session.update(card,{autoplay:false}); },
      onCaptureError:() => notify('Could not capture this video. The previous preview is kept.', 'err'),
      onError:() => { markFailed(true); setActive(card.id,false); },
    });
    controller.current = player;
    const release = session.register(player.flush);
    return () => {
      controller.current = undefined;
      player.dispose();
      release();
    };
  }, [liveVideo,origin,source,session,previewVersion]);
  useLayoutEffect(() => { controller.current?.setAutoplay(autoplay,autoplayAllowed); }, [autoplay,autoplayAllowed]);
  useLayoutEffect(() => {
    setCapture('idle');
    return () => { stopRef.current?.(); stopRef.current = undefined; flushCapture.current = undefined; };
  }, [siteLive,origin,session]);
  function toggle() {
    if (kind === 'video' || autoplay) setActive(card.id,false);
    void session.update(card,{autoplay:!autoplay});
  }
  function stopped() {
    stopRef.current?.();
    stopRef.current = undefined;
    flushCapture.current = undefined;
    setCapture('idle');
  }
  async function stop() {
    const current = stopRef.current;
    try { await flushCapture.current?.(); }
    finally { if (current === stopRef.current) stopped(); }
  }
  function record(iframe:HTMLIFrameElement) {
    if (!siteLive || stopRef.current) return;
    setCapture('pending');
    setActive(card.id,true); // Reserve the interactive slot during camera consent and capture.
    const onStop = (reason:SiteCaptureStop) => {
      stopped();
      if (reason !== 'stopped') notify(reason === 'wrong-tab'
        ? 'Select this Styleboard tab, not another tab, window or screen.'
        : reason === 'not-in-view' ? 'Zoom out to show the full site card before capturing.'
        : 'No preview captured. Use an image instead.', 'err');
    };
    let received = false;
    const stream = startSiteCapture(iframe, frame => {
      received = true;
      void session.update(card,{frame});
    }, onStop, () => setCapture('active'));
    flushCapture.current = async () => {
      await stream.flush();
      // Only a deliberate stop after a successful frame selects a still.
      // Save, failed consent and a pressure/visibility change are not that gesture.
      if (received && stopRef.current && card.playback?.autoplay === undefined) {
        await session.update(card,{autoplay:false});
        setActive(card.id,false);
      }
    };
    const release = session.register(stream.flush);
    stopRef.current = () => {
      stream();
      release();
      if (!active) setActive(card.id,false);
    };
  }
  function playManual() {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => notify('Could not start this video.', 'err'));
    else v.pause();
  }
  return { video, playManual, poster, flushCapture, autoplay, autoRunning, siteLive, siteCapture, toggle, capture,
    stillInput, previewVersion, preview, importStill, chooseImage:() => stillInput.current?.click() };
}

type Playback = ReturnType<typeof useTilePlayback>;

/** Direct media actions. Browser capture consent and the native image picker remain explicit. */
export function PlaybackButtons({playback:p,detachedVideo,videoPlaying,isVideo,compact}:{
  playback:Playback; detachedVideo?:boolean; videoPlaying?:boolean; isVideo:boolean; compact?:boolean;
}) {
  const PlayerIcon = videoPlaying ? Pause : Play;
  const action = videoPlaying ? 'Pause video' : 'Play video';
  const recording = p.capture !== 'idle';
  const Toggle = p.autoplay ? ToggleRight : ToggleLeft;
  const Action = recording ? CircleStop : Camera;
  const label = isVideo ? 'Preview frame' : recording ? 'Stop preview capture' : !p.siteCapture
    ? 'Choose preview image' : p.siteLive ? 'Capture this site' : 'Activate site preview';
  const captureHelp = !isVideo && p.siteCapture && p.siteLive && !recording
    ? 'Share this tab only. Visible site content, including private content, may be saved.'
    : label;
  const PreviewIcon = !isVideo && !p.siteCapture ? Image : Action;
  // A pointer click must not make the next Space repeat Play/Pause or Autoplay.
  // Keyboard activation (detail 0) keeps focus on its button.
  const playbackAction = (action: () => void) => (event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail > 0) p.video.current?.focus({ preventScroll: true });
    action();
  };
  const Control = compact ? CompactButton : Button;
  return <>
    {detachedVideo && <Button className="sb-tile-hud-button" size="md" aria-label={action}
      data-tooltip={action} icon={<PlayerIcon className="sb-control-icon" size={16} strokeWidth={1.5} aria-hidden="true" />}
      onClick={playbackAction(p.playManual)} />}
    <Control className="sb-tile-hud-button sb-playback-switch" size="md" role="switch" aria-label="Autoplay"
      aria-checked={p.autoplay} disabled={recording}
      data-tooltip={!p.autoplay ? 'Autoplay while visible' : p.autoRunning ? 'Turn off autoplay' : 'Autoplay on · temporarily paused'}
      icon={<Toggle className="sb-control-icon" size={18} strokeWidth={1.5} aria-hidden="true" />}
      onClick={playbackAction(p.toggle)} />
    <Control className="sb-tile-hud-button sb-playback-frame" size="md" aria-label={label}
      aria-pressed={isVideo || !p.siteCapture ? undefined : recording} data-tooltip={captureHelp}
      aria-description={captureHelp === label ? undefined : captureHelp}
      icon={<PreviewIcon className="sb-control-icon" size={16} strokeWidth={1.5} aria-hidden="true" />}
      onClick={p.preview} />
    {!isVideo && p.siteCapture && <Control className="sb-tile-hud-button sb-playback-image" size="md"
      aria-label="Choose preview image" data-tooltip="Choose preview image" disabled={recording}
      icon={<Image className="sb-control-icon" size={16} strokeWidth={1.5} aria-hidden="true" />}
      onClick={p.chooseImage} />}
  </>;
}

/** User-supplied still only: drop metadata and enforce the same image cap as live captures. */
async function prepareStill(file:File) {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size > 12*1024*1024) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1,1280/bitmap.width,960/bitmap.height);
    canvas.width = Math.max(1,Math.round(bitmap.width*scale));
    canvas.height = Math.max(1,Math.round(bitmap.height*scale));
    const ctx = canvas.getContext('2d',{alpha:false});
    if (!ctx) throw Error();
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
    for (const q of [.84,.58]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve,'image/jpeg',q));
      if (blob?.size && blob.type === 'image/jpeg' && blob.size <= MAX_FRAME_BYTES) return blob;
    }
    throw Error();
  } finally { bitmap.close(); }
}
