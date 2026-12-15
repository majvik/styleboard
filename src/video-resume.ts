/** One controller per mounted, budgeted video. A saved poster never needs a decoder. */
export type VideoSample = { position: number; frame: Blob | null; autoplay?: false };
export type VideoResumeOptions = {
  /** Stable workspace/board/item/source identity, independent of signed or blob URLs. */
  sourceKey?: string;
  position?: number;
  autoplay?: boolean;
  /** A temporary scheduler decision is not a user preference. */
  permitted?: boolean;
  onCapture?: (sample: VideoSample) => void | Promise<void>;
  onCaptureError?: () => void;
  onAutoplayBlocked?: () => void;
  onManualPause?: () => void;
  onError?: () => void;
};

const MAX_EDGE = 640;
const MAX_BYTES = 512 * 1024;
const SAMPLE_MS = 5000;

// Rapid deselect/reselect can leave two controllers for the same card with
// outstanding encodes. Only keep keys while a capture is actually in flight.
const inFlight = new Map<string, Promise<void>>();

function encode(canvas: HTMLCanvasElement, type: 'image/webp' | 'image/jpeg'): Promise<Blob | null> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => resolve(null), 2000);
    try {
      canvas.toBlob(blob => {
        clearTimeout(timeout);
        resolve(blob?.type === type && blob.size > 0 && blob.size <= MAX_BYTES ? blob : null);
      }, type, 0.82);
    } catch (error) {
      clearTimeout(timeout);
      reject(error);
    }
  });
}

// Copy pixels synchronously, before React can unmount the element or revoke its URL.
function copyFrame(video: HTMLVideoElement, checkReadable = false) {
  const scale = Math.min(1, MAX_EDGE / Math.max(video.videoWidth, video.videoHeight));
  const canvas = video.ownerDocument.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  // A tainted canvas throws here, while the original gesture can still open a picker.
  if (checkReadable) ctx.getImageData(0, 0, 1, 1);
  return canvas;
}

async function encodeFrame(canvas: HTMLCanvasElement | null) {
  return canvas && ((await encode(canvas, 'image/webp')) ?? encode(canvas, 'image/jpeg'));
}

function seconds(value = 0) {
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) / 1000 : 0;
}

/**
 * Pass crossOrigin="anonymous" before src in the markup. An opaque third-party
 * source can play without exposing pixels; retain the old poster in that case.
 * Pass no onCapture in Review. Await flush() before serializing an editor save.
 */
export function attachVideoResume(video: HTMLVideoElement, options: VideoResumeOptions) {
  const doc = video.ownerDocument;
  let disposed = false;
  let requested = !!options.autoplay;
  let autoplay = requested && options.permitted !== false;
  let visible = typeof IntersectionObserver === 'undefined';
  let playAttempt = 0;
  let retried = false;
  let manualPlay = false;
  let holdPreview = false;
  let allowPixels = true;
  let warned = false;
  let restored = false;
  let lastPosition = seconds(options.position);
  let lastSample = performance.now();
  let generation = 0;
  const sourceKey = options.sourceKey;
  let pending = (sourceKey && inFlight.get(sourceKey)) || Promise.resolve();
  let seekTimer: ReturnType<typeof setTimeout> | undefined;
  const canPlay = () => visible && !doc.hidden && !disposed;

  function warnOnce() {
    if (!warned) options.onCaptureError?.();
    warned = true;
  }

  function canCapture() {
    return !disposed && !!options.onCapture && restored && !video.seeking && video.readyState >= 2
      && !video.error && Number.isFinite(video.currentTime) && !!video.videoWidth && !!video.videoHeight;
  }

  function safePixels(pixels: Promise<Blob | null>) {
    return pixels.catch(error => {
      if (error?.name === 'SecurityError') allowPixels = false;
      return null;
    });
  }

  function captureNow() {
    clearTimeout(seekTimer);
    if (holdPreview || !canCapture()) return pending;
    const position = seconds(video.currentTime);
    if (position === lastPosition) return pending;
    let pixels: Promise<Blob | null> = Promise.resolve(null);
    if (allowPixels) {
      // Preserve the asynchronous failure handling of automatic snapshots.
      const copy = async () => encodeFrame(copyFrame(video));
      pixels = safePixels(copy());
    }
    return queueFrame(position, pixels);
  }

  // A direct camera action must return synchronously when the user needs a picker.
  function capturePreview() {
    if (!canCapture() || !allowPixels || !video.currentSrc || video.currentSrc !== video.src) return null;
    let canvas:HTMLCanvasElement | null;
    try { canvas = copyFrame(video, true); }
    catch (error) {
      if (error instanceof DOMException && error.name === 'SecurityError') allowPixels = false;
      return null;
    }
    if (!canvas) return null;
    clearTimeout(seekTimer);
    // Queue the exact clicked pixels before pause can schedule an automatic snapshot.
    holdPreview = true;
    const queued = queueFrame(seconds(video.currentTime),safePixels(encodeFrame(canvas)),true);
    requested = autoplay = false;
    video.loop = false;
    playAttempt++;
    if (!video.paused) video.pause();
    return queued;
  }

  function queueFrame(position:number, pixels:Promise<Blob | null>, manual = false) {
    const save = options.onCapture!;
    const ticket = ++generation;
    lastSample = performance.now();
    lastPosition = position;
    // A slow encoder cannot commit an obsolete frame after a newer seek. A write
    // already submitted to storage must settle before the next write starts.
    const before = (sourceKey && inFlight.get(sourceKey)) || pending;
    const write: Promise<void> = Promise.all([before.catch(() => {}), pixels]).then(async ([, frame]) => {
      if (ticket !== generation || (sourceKey && inFlight.get(sourceKey) !== write)) return;
      if (!frame) warnOnce();
      await save(manual ? { position, frame, autoplay:false } : { position, frame });
    }).catch(error => {
      if (ticket === generation) lastPosition = -1; // allow retry on the next Save
      throw error;
    }).finally(() => {
      if (sourceKey && inFlight.get(sourceKey) === write) inFlight.delete(sourceKey);
    });
    pending = write;
    if (sourceKey) inFlight.set(sourceKey, write);
    return pending;
  }

  async function flush() {
    // An immediate Save after dragging the timeline must wait for decoded pixels,
    // but a dead network stream cannot be allowed to block Save indefinitely.
    if (!disposed && options.onCapture && video.seeking) {
      await new Promise<void>(resolve => {
        const finish = () => {
          clearTimeout(timer);
          video.removeEventListener('seeked', finish);
          video.removeEventListener('error', finish);
          resolve();
        };
        const timer = setTimeout(finish, 1200);
        video.addEventListener('seeked', finish);
        video.addEventListener('error', finish);
      });
    }
    await captureNow();
  }
  function sample() {
    void captureNow().catch(warnOnce);
  }
  function timeUpdate() {
    if (!video.paused && performance.now() - lastSample >= SAMPLE_MS) sample();
  }
  function seeked() {
    holdPreview = false;
    clearTimeout(seekTimer);
    if (video.paused) seekTimer = setTimeout(sample, 120);
  }
  function restore() {
    if (restored || video.readyState < 1) return;
    restored = true;
    if (!lastPosition || !Number.isFinite(video.duration) || video.duration <= 0) return;
    // The completed frame is the poster; pressing Play should replay, not seek
    // directly to the end and immediately stop again.
    if (lastPosition >= video.duration && (autoplay || !video.paused)) return;
    const time = Math.min(lastPosition, video.duration);
    try {
      video.currentTime = time;
      lastPosition = seconds(time);
    } catch {
      // A stream may expose metadata without a seekable range.
      lastPosition = seconds(video.currentTime);
    }
  }
  function start(retryManual = false) {
    if (!canPlay() || (!autoplay && !retryManual) || !video.paused) return;
    const attempt = ++playAttempt;
    if (autoplay) video.muted = true;
    const blocked = () => {
      if (attempt === playAttempt && canPlay() && (autoplay || retryManual) && !video.error) options.onAutoplayBlocked?.();
    };
    try { void video.play().catch(blocked); } catch { blocked(); }
  }
  function suspend() {
    manualPlay = false;
    playAttempt++;
    sample();
    if (!video.paused) video.pause();
  }
  function syncVisibility() {
    if (!canPlay()) suspend();
    else start();
  }
  function paused() {
    const userPlayback = autoplay || (manualPlay && requested);
    if (!video.error) manualPlay = false;
    sample();
    if (userPlayback && canPlay() && video.paused && !video.ended && !video.error && !video.seeking) {
      requested = autoplay = false;
      video.loop = false;
      options.onManualPause?.();
    }
  }
  function failed() {
    if (!retried && video.crossOrigin === 'anonymous' && video.readyState === 0) {
      retried = true;
      playAttempt++;
      const retryManual = manualPlay || !video.paused;
      video.removeAttribute('crossorigin');
      video.load();
      start(retryManual);
      return;
    }
    options.onError?.();
  }
  function setAutoplay(value: boolean, permitted = true) {
    if (disposed) return;
    const turnOff = requested && !value;
    requested = value;
    const next = requested && permitted;
    if (!turnOff && next === autoplay) return;
    autoplay = next;
    video.loop = autoplay;
    if (autoplay) {
      video.muted = true;
      start();
    } else suspend();
  }

  const observer = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
    if (disposed) return;
    visible = !!entries[entries.length - 1]?.isIntersecting;
    syncVisibility();
  }) : undefined;
  const events = {
    loadedmetadata: restore, play: () => { holdPreview = false; manualPlay = !autoplay; },
    pause: paused, ended: sample, timeupdate: timeUpdate,
    seeked, error: failed,
  };
  for (const [type, handler] of Object.entries(events)) video.addEventListener(type, handler);
  doc.addEventListener('visibilitychange', syncVisibility);
  observer?.observe(video);
  video.playsInline = true;
  video.loop = autoplay;
  if (autoplay) video.muted = true;
  if (video.error) failed();
  else {
    restore();
    start();
  }

  return {
    flush, setAutoplay, capturePreview,
    dispose() {
      if (disposed) return;
      for (const [type, handler] of Object.entries(events)) video.removeEventListener(type, handler);
      doc.removeEventListener('visibilitychange', syncVisibility);
      observer?.disconnect();
      suspend();
      disposed = true;
    },
  };
}

export type VideoResumeController = ReturnType<typeof attachVideoResume>;
