import type { StyleboardArchiveEntry } from './design-export';

export type DesignStatus = {
  state: 'connect' | 'ready' | 'disabled' | 'daily' | 'rate' | 'busy' | 'unavailable' | 'generated';
  connected?: boolean; provider?: string; retryAt?: number; markdown?: string;
};
type Preview = { id: string; path: string; data: string };
export const DESIGN_PREVIEW_LIMIT = 24;
const maxFrameChars = 32_000;

export async function designAiRequest(op: 'status' | 'start' | 'generate' | 'disconnect', options?: { previews?: Preview[] }, fetcher = fetch) {
  const request = op === 'status' ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(op === 'generate' ? { consent: true, previews: options?.previews } : {}) };
  const response = await fetcher('/api?op=design-' + op, { ...request, credentials: 'same-origin', cache: 'no-store',
    redirect: 'error', signal: AbortSignal.timeout(op === 'generate' ? 45_000 : 7000) });
  if (!response.ok) return { state: 'unavailable' } as DesignStatus & { authorizing?: string };
  return await response.json() as DesignStatus & { authorizing?: string };
}

export function designButtonMode(status: DesignStatus) {
  return status.state === 'ready' || status.state === 'connect' ? 'design' : 'archive';
}

export function designAuthDestination(raw: string | undefined) {
  if (!raw) return;
  try {
    const url = new URL(raw);
    if (url.origin === 'https://openrouter.ai' && url.pathname === '/auth' && !url.username && !url.password) return url.href;
  } catch { /* No navigation to an untrusted destination. */ }
}

export async function prepareDesignPreviews(entries: readonly StyleboardArchiveEntry[],
  render: (entry: StyleboardArchiveEntry) => Promise<string | undefined> = rasterPreview) {
  const media = entries.filter(entry => /^media\/\d{3,5}-(?:image|video)\.[a-z0-9]{2,5}$/.test(entry.path));
  const take = Math.min(DESIGN_PREVIEW_LIMIT, media.length);
  const selected = Array.from({ length: take }, (_, n) =>
    media[take < media.length ? Math.round(n * (media.length - 1) / Math.max(1, take - 1)) : n]);
  const previews: Preview[] = [];
  for (let first = 0; first < selected.length; first += 3) {
    const batch = selected.slice(first, first + 3);
    const results = await Promise.all(batch.map(entry => render(entry).catch(() => undefined)));
    for (let i = 0; i < batch.length; i++) {
      const data = results[i];
      if (!data || data.length > maxFrameChars || !data.startsWith('data:image/jpeg;base64,/9j/')) continue;
      const path = batch[i].path;
      const id = 'R' + path.slice(6).split('-')[0];
      previews.push({ id, path, data });
    }
  }
  return { previews, available: media.length };
}

const imageTypes: Record<string, string> = { jpg: 'image/jpeg', tiff: 'image/tiff', ico: 'image/x-icon' };
const videoTypes: Record<string, string> = {
  mov: 'video/quicktime', ogv: 'video/ogg', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
};
function rasterPreview(entry: StyleboardArchiveEntry): Promise<string | undefined> {
  const kind = entry.path.includes('-video.') ? 'video' : 'image';
  const ext = entry.path.split('.').pop()!;
  const types = kind === 'video' ? videoTypes : imageTypes;
  const blob = entry.data.slice(0, entry.data.size, types[ext] ?? kind + '/' + ext);
  const href = URL.createObjectURL(blob);
  const media = kind === 'video' ? document.createElement('video') : document.createElement('img');
  return new Promise(resolve => {
    let finished = false;
    const finish = (data?: string) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      media.removeAttribute('src');
      if (media instanceof HTMLVideoElement) media.load();
      URL.revokeObjectURL(href);
      resolve(data);
    };
    const timer = window.setTimeout(() => finish(), 3800);
    const paint = () => {
      try {
        const video = media instanceof HTMLVideoElement;
        const w = video ? media.videoWidth : media.naturalWidth;
        const h = video ? media.videoHeight : media.naturalHeight;
        if (!(w && h)) return finish();
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) return finish();
        for (const bound of [384, 240, 160]) {
          const scale = Math.min(1, bound / Math.max(w, h));
          canvas.width = Math.max(1, Math.round(w * scale));
          canvas.height = Math.max(1, Math.round(h * scale));
          context.fillStyle = '#fff';
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(media, 0, 0, canvas.width, canvas.height);
          const jpg = canvas.toDataURL('image/jpeg', 0.69);
          if (jpg.startsWith('data:image/jpeg;base64,') && jpg.length <= maxFrameChars) return finish(jpg);
        }
      } catch { /* Broken or unsupported media stays in the archive when its bytes are available. */ }
      finish();
    };
    media.onerror = () => finish();
    if (media instanceof HTMLVideoElement) {
      media.muted = true;
      media.preload = 'auto';
      media.playsInline = true;
      media.onloadeddata = paint; // A still frame, never audio or the full video.
    } else media.onload = paint;
    media.src = href;
  });
}
