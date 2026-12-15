/**
 * Site live mode is not permission to record. The editor must explicitly opt in
 * to each capture, even when autoplay was restored from a saved workspace.
 */
export function siteFrameUrl(value: string, autoplay = false): string {
  let url: URL;
  try { url = new URL(value); } catch { return value; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return value;
  const host = url.hostname.replace(/^(www|m)\./, '');
  const id = host === 'youtu.be' ? url.pathname.split('/')[1]
    : host === 'youtube.com' || host === 'youtube-nocookie.com'
      ? url.searchParams.get('v') ?? url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
      : undefined;
  if (id && /^[\w-]{11}$/.test(id)) {
    const params = autoplay
      ? 'autoplay=1&mute=1&playsinline=1&loop=1&playlist=' + id
      : 'autoplay=0';
    return 'https://www.youtube-nocookie.com/embed/' + id + '?' + params + '&controls=0';
  }
  // Do not guess embed URLs for private pages, showcases or signed links.
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const video = url.pathname.match(/^\/(?:video\/)?(\d{1,20})\/?$/)?.[1];
    if (video && (!url.search || host === 'player.vimeo.com')) {
      const embed = new URL('https://player.vimeo.com/video/' + video);
      embed.search = url.search;
      embed.hash = url.hash;
      embed.searchParams.set('autoplay', autoplay ? '1' : '0');
      if (autoplay) {
        embed.searchParams.set('muted', '1');
        embed.searchParams.set('loop', '1');
      }
      return embed.href;
    }
  }
  return value;
}

type Offset = { x: number; y: number };
const coordinate = (n?: number) => Number.isFinite(n) ? Math.min(1e7, Math.max(0, Math.round(n!))) : 0;

/** For readable documents only. The default untrusted sandbox is opaque even on our host. */
export function attachSiteScroll(
  frame: HTMLIFrameElement,
  state: Partial<Offset> | undefined,
  onChange: (offset: Offset) => void,
): () => void {
  const noop = () => {};
  try {
    const child = frame.contentDocument?.defaultView;
    if (!child) return noop;
    const saved = { x: coordinate(state?.x), y: coordinate(state?.y) };
    if (state?.x !== undefined || state?.y !== undefined) {
      child.scrollTo({ left: saved.x, top: saved.y, behavior: 'instant' });
    }
    const read = () => ({ x: coordinate(child.scrollX), y: coordinate(child.scrollY) });
    let last = read();
    let pending = 0;
    const emit = () => {
      pending = 0;
      let next: Offset;
      try { next = read(); } catch { return; } // navigated away
      if (next.x !== last.x || next.y !== last.y) onChange(last = next);
    };
    const scroll = () => { if (!pending) pending = window.requestAnimationFrame(emit); };
    child.addEventListener('scroll', scroll, { passive: true });
    return () => {
      if (pending) window.cancelAnimationFrame(pending);
      try { child.removeEventListener('scroll', scroll); } catch { /* origin changed */ }
    };
  } catch { return noop; }
}

// Narrow types for the Chromium desktop APIs not yet in TypeScript's DOM library.
type CaptureDevices = MediaDevices & {
  setCaptureHandleConfig(config: { handle?: string; permittedOrigins?: string[] }): void;
};
type ElementTrack = MediaStreamTrack & {
  getCaptureHandle(): { handle: string } | null;
  restrictTo(target: object): Promise<void>;
};
type CaptureGlobal = typeof globalThis & {
  RestrictionTarget?: { fromElement(element: Element): Promise<object> };
};
export type SiteCaptureStop = 'stopped' | 'denied' | 'unsupported' | 'wrong-tab' | 'not-in-view' | 'failed';

export function canCaptureSite(): boolean {
  return globalThis.isSecureContext === true && window.top === window &&
    typeof navigator.mediaDevices?.getDisplayMedia === 'function' &&
    typeof (navigator.mediaDevices as CaptureDevices).setCaptureHandleConfig === 'function' &&
    typeof (globalThis as CaptureGlobal).RestrictionTarget?.fromElement === 'function' &&
    typeof HTMLVideoElement.prototype.requestVideoFrameCallback === 'function';
}

export type SiteCaptureSession = (() => void) & { flush: () => Promise<void> };
let stopPrevious: (() => void) | undefined;

/**
 * Call directly from an editor click. Only one recording session at a time.
 * No unscoped stream is attached to a decoder, canvas or network. A tab crop
 * (Region Capture) is NOT equivalent: it could also expose overlapping UI.
 */
export function startSiteCapture(
  frame: HTMLIFrameElement,
  onFrame: (blob: Blob) => void,
  onStop: (reason: SiteCaptureStop) => void,
  onActive?: () => void,
): SiteCaptureSession {
  if (!canCaptureSite() || frame.tagName !== 'IFRAME') {
    let cancelled = false;
    queueMicrotask(() => { if (!cancelled) onStop('unsupported'); });
    return Object.assign(() => { cancelled = true; }, { flush: async () => {} });
  }
  stopPrevious?.();
  const devices = navigator.mediaDevices as CaptureDevices;
  const requestedSrc = frame.src;
  let closed = false;
  let handle = '';
  let stream: MediaStream | undefined;
  let track: ElementTrack | undefined;
  let video: HTMLVideoElement | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let nextFrame = 0;
  let lastDigest = '';
  let lastSent = -Infinity;
  let latest: Blob | undefined;
  let trailing: ReturnType<typeof setTimeout> | undefined;
  const waiting = new Set<() => void>();

  function publish() {
    clearTimeout(trailing);
    const blob = latest;
    latest = undefined;
    if (!blob || !checkSource()) return;
    lastSent = performance.now();
    try { onFrame(blob); } catch { finish('failed'); }
  }

  // Wait at most one sampling interval plus a little encoding time. A static
  // tab may not produce another frame. Never prompt for sharing on Save.
  async function flush() {
    if (!video || !checkSource()) return;
    await new Promise<void>(resolve => {
      const ready = () => { clearTimeout(timer); waiting.delete(ready); resolve(); };
      const timer = setTimeout(ready, 700);
      waiting.add(ready);
    });
    if (!closed) publish();
  }

  function finish(reason?: SiteCaptureStop) {
    if (closed) return;
    closed = true;
    latest = undefined;
    clearTimeout(trailing);
    for (const ready of waiting) ready();
    clearTimeout(timeout);
    document.removeEventListener('visibilitychange', checkVisibility);
    window.removeEventListener('pagehide', stop);
    frame.removeEventListener('load', stop);
    track?.removeEventListener('ended', stop);
    track?.removeEventListener('capturehandlechange', checkSource);
    stream?.getTracks().forEach(t => t.stop());
    if (video) {
      video.cancelVideoFrameCallback(nextFrame);
      video.pause();
      video.srcObject = null;
    }
    if (stopPrevious === stop) {
      stopPrevious = undefined;
      try { devices.setCaptureHandleConfig({}); } catch { /* document closed */ }
    }
    if (reason) onStop(reason);
  }
  function stop() { finish('stopped'); }
  function checkVisibility() { if (document.hidden) stop(); }
  function fullyVisible() {
    // Element Capture clips to the top-level viewport. Do not overwrite
    // a good still with a partial crop when the editor pans or zooms.
    const r = frame.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.left >= -1 && r.top >= -1 &&
      r.right <= window.innerWidth + 1 && r.bottom <= window.innerHeight + 1;
  }
  function checkSource(): boolean {
    if (closed) return false;
    if (document.hidden || !frame.isConnected || frame.src !== requestedSrc || track?.readyState !== 'live') {
      stop();
      return false;
    }
    if (!fullyVisible()) { finish('not-in-view'); return false; }
    try {
      if (track.getSettings().displaySurface === 'browser' && track.getCaptureHandle()?.handle === handle) return true;
    } catch { /* no verified handle */ }
    finish('wrong-tab');
    return false;
  }

  async function begin() {
    if (document.hidden || !frame.isConnected) { queueMicrotask(stop); return; }
    if (!fullyVisible()) { queueMicrotask(() => finish('not-in-view')); return; }
    stopPrevious = stop;
    document.addEventListener('visibilitychange', checkVisibility);
    window.addEventListener('pagehide', stop);
    frame.addEventListener('load', stop);
    handle = crypto.randomUUID();
    devices.setCaptureHandleConfig({ handle, permittedOrigins: [location.origin] });
    const options = {
      audio: false, video: { displaySurface: 'browser', frameRate: { max: 2 }, cursor: 'never' },
      preferCurrentTab: true, selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude',
    };
    stream = await devices.getDisplayMedia(options);
    if (closed) { stream.getTracks().forEach(t => t.stop()); return; }
    const tracks = stream.getTracks();
    track = tracks[0] as ElementTrack | undefined;
    if (tracks.length !== 1 || track?.kind !== 'video' || !checkSource()) {
      finish('wrong-tab');
      return;
    }
    track.addEventListener('ended', stop);
    track.addEventListener('capturehandlechange', checkSource);
    timeout = setTimeout(() => finish('failed'), 15000);
    const target = await (globalThis as CaptureGlobal).RestrictionTarget!.fromElement(frame);
    if (!target || !checkSource()) return finish('failed');
    await track.restrictTo(target); // self-tab, this exact element, excludes siblings and overlays
    if (!checkSource()) return;

    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return finish('failed');
    let active = false;
    const sample = async () => {
      if (!video || !checkSource()) return;
      const requests = Array.from(waiting);
      const { videoWidth: w, videoHeight: h } = video;
      if (!(w && h)) return finish('failed');
      // Bounded JPEG only. Keep the last good poster if encoding fails.
      const scale = Math.min(1, 1280 / w, 960 / h);
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const encode = (quality: number) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      let blob = await encode(.82);
      if (blob && blob.size > 512 * 1024) blob = await encode(.55);
      if (!blob?.size || blob.type !== 'image/jpeg' || blob.size > 512 * 1024) return finish('failed');
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).join('.');
      if (!checkSource()) return;
      if (!active) {
        active = true;
        clearTimeout(timeout);
        onActive?.();
      }
      if (!closed && hash !== lastDigest) {
        lastDigest = hash;
        latest = blob;
        // Don't write an IDB object on every tick of an animated website.
        if (performance.now() - lastSent >= 6000) publish();
        else {
          clearTimeout(trailing);
          trailing = setTimeout(publish, 650);
        }
      }
      for (const ready of requests) ready();
      if (!closed) nextFrame = video.requestVideoFrameCallback(tick);
    };
    const tick = () => { void sample().catch(() => finish('failed')); };
    nextFrame = video.requestVideoFrameCallback(tick);
    await video.play();
  }
  void begin().catch(error => finish(error?.name === 'NotAllowedError' || error?.name === 'AbortError' ? 'denied' : 'failed'));
  return Object.assign(() => finish(), { flush });
}
