import { isHostedPrivateExportSource, type HostedExportReference } from './hosted-export-originals.ts';

export type ExportMediaKind = 'image' | 'video';
export type MediaFailure = 'not-found' | 'network' | 'timeout' | 'too-large' | 'unsupported' | 'private-source';
export type MediaCapture = { blob: Blob; ext: string } | { failure: MediaFailure };

function publicWebUrl(raw: string): URL | undefined {
  if (!/^https?:\/\//i.test(raw) || /[\s\u0000-\u001f\u007f]/.test(raw)) return;
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || url.port || !host.includes('.') || /^\d+\.\d+\.\d+\.\d+$/.test(host)
      || host.startsWith('[') || /\.(?:localhost|local|internal|lan|home\.arpa)$/.test(host)) return;
    return url;
  } catch { return; }
}

export function exportSourceLink(raw: string): { href: string; shortened: boolean } | undefined {
  const url = publicWebUrl(raw);
  if (!url || isHostedPrivateExportSource({url:raw})) return;
  let path: string;
  try { path = decodeURIComponent(url.pathname); }
  catch { return; }
  // Do not publish likely path credentials or code-like secrets embedded in links.
  if (/(?:^|\/)(?:access[_-]?token|auth|api[_-]?key|credential|password|secret|signature|token)(?:[=/]|$)/i.test(path)
    || /(?:^|\/)[A-Za-z0-9_-]{48,}(?:[./]|$)/.test(path)
    || /[\u0000-\u001f\u007f]/.test(path)) return;
  const isYouTube = /^(?:(?:www|m)\.)?youtube\.com$/.test(url.hostname);
  const videoId = isYouTube && url.pathname === '/watch' ? url.searchParams.get('v') : null;
  const original = url.href;
  url.search = '';
  url.hash = '';
  if (videoId && /^[\w-]{11}$/.test(videoId)) url.searchParams.set('v', videoId);
  else if (isYouTube && url.pathname === '/watch') return;
  return { href: url.href, shortened: original !== url.href };
}

async function verifiedExtension(blob: Blob, kind: ExportMediaKind): Promise<string | undefined> {
  const b = new Uint8Array(await blob.slice(0, 96).arrayBuffer());
  const str = (at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
  const begins = (...bytes: number[]) => bytes.every((byte, i) => b[i] === byte);
  const box = str(4, 4), brand = str(8, 4);
  if (kind === 'image') {
    if (begins(137, 80, 78, 71, 13, 10, 26, 10)) return 'png';
    if (begins(255, 216, 255)) return 'jpg';
    if (/^GIF8[79]a$/.test(str(0, 6))) return 'gif';
    if (str(0, 4) === 'RIFF' && str(8, 4) === 'WEBP') return 'webp';
    if (str(0, 2) === 'BM' && b.length >= 26) return 'bmp';
    if (begins(73, 73, 42, 0) || begins(77, 77, 0, 42)) return 'tiff';
    if (begins(0, 0, 1, 0) && b.length >= 6 && (b[4] || b[5])) return 'ico';
    if (box === 'ftyp' && /^(avif|avis)$/.test(brand)) return 'avif';
    if (box === 'ftyp' && /^(heic|heix|heim|heis|mif1|msf1)$/.test(brand)) return 'heic';
    return; // Do not package executable HTML or active SVG as passive image assets.
  }
  if (str(0, 4) === 'RIFF' && str(8, 4) === 'AVI ') return 'avi';
  if (str(0, 4) === 'OggS') return 'ogv';
  if (begins(0x1a, 0x45, 0xdf, 0xa3)) return str(0, b.length).includes('matroska') ? 'mkv' : 'webm';
  if (begins(0, 0, 1, 0xba) || begins(0, 0, 1, 0xb3)) return 'mpeg';
  if (b.length >= 12 && (box === 'ftyp' || /^(moov|mdat|wide)$/.test(box))) {
    if (/^(avif|avis|heic|heix|heim|heis|mif1|msf1)$/.test(brand)) return;
    return brand === 'qt  ' || (box !== 'ftyp' && blob.type === 'video/quicktime') ? 'mov' : 'mp4';
  }
}

export const STYLEBOARD_EXPORT_ARCHIVE_NAME = 'styleboard.zip';
const MiB = 1024 * 1024;
export const EXPORT_LIMITS = { fileBytes: 96 * MiB, totalBytes: 384 * MiB, itemMs: 20_000, overallMs: 90_000 };
type ExportOptions = {
  fetchImpl?: typeof fetch;
  resolveLocalBlob?: (url: string) => Promise<Blob | null>;
  resolveHostedOriginal?: (item: HostedExportReference, signal: AbortSignal) => Promise<Response | null>;
  limits?: Partial<typeof EXPORT_LIMITS>;
};

class MediaTooLarge extends Error {}

async function readMediaBody(response: Response, maxBytes: number): Promise<Blob | null> {
  if (!response.ok || response.redirected || response.type === 'opaque' || !response.body) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel().catch(() => {});
    throw new MediaTooLarge();
  }
  const reader = response.body.getReader();
  const parts: BlobPart[] = [];
  let size = 0, finished = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { finished = true; break; }
      size += value.byteLength;
      if (size > maxBytes) throw new MediaTooLarge();
      parts.push(value.slice());
    }
  } finally {
    if (!finished) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new Blob(parts, { type: response.headers.get('content-type')?.split(';')[0] });
}

export async function captureMedia(item: HostedExportReference, kind: ExportMediaKind, options: ExportOptions,
  maxBytes: number, timeoutMs: number): Promise<MediaCapture> {
  if (maxBytes <= 0) return { failure: 'too-large' };
  if (timeoutMs <= 0) return { failure: 'timeout' };
  const {url}=item;
  const hosted=isHostedPrivateExportSource(item);
  if(hosted && !options.resolveHostedOriginal) return {failure:'private-source'};
  const idb = !hosted && url.startsWith('idb://');
  const data = /^data:(?:image|video)\/[a-z\d.+-]+[;,]/i.test(url);
  const object = url.startsWith('blob:');
  const webUrl = hosted || idb || data || object ? undefined : publicWebUrl(url);
  if (!hosted && !idb && !data && !object && !webUrl) return { failure: 'private-source' };
  if (data && url.length > 3 * maxBytes + 1024) return { failure: 'too-large' };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<MediaCapture>(resolve => {
    timer = setTimeout(() => { resolve({ failure: 'timeout' }); controller.abort(); }, timeoutMs);
  });
  const capturing = async (): Promise<MediaCapture> => {
    try {
      let blob: Blob | null | undefined;
      if (hosted) {
        const response=await options.resolveHostedOriginal?.(item,controller.signal);
        if(!response) return {failure:'private-source'};
        blob=await readMediaBody(response,maxBytes);
      } else if (idb) blob = await options.resolveLocalBlob?.(url);
      else {
        if (webUrl) webUrl.hash = '';
        const response = await (options.fetchImpl ?? fetch)(webUrl?.href ?? url, {
          mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: controller.signal,
        });
        blob = await readMediaBody(response, maxBytes);
      }
      if (!blob?.size) return { failure: idb ? 'not-found' : 'network' };
      if (blob.size > maxBytes) return { failure: 'too-large' };
      const ext = await verifiedExtension(blob, kind);
      return ext ? { blob, ext } : { failure: 'unsupported' };
    } catch (error) {
      return { failure: error instanceof MediaTooLarge ? 'too-large' : idb ? 'not-found' : 'network' };
    }
  };
  try { return await Promise.race([capturing(), expired]); }
  finally { clearTimeout(timer); }
}

type Reference = HostedExportReference & { gx: number; gy: number; gw: number; gh: number };

export type StyleboardArchiveEntry = { path: string; data: Blob };
type SourceLink = { label: string; source: NonNullable<ReturnType<typeof exportSourceLink>> };

export function hasApprovedStyleboardReferences(board: string, items: readonly Pick<Reference, 'approved'>[]) {
  return board === 'styleboard' && items.some(item => item.approved === true || item.approved === 1);
}

function approvedRows<T extends Reference>(board: string, items: readonly T[]) {
  return board === 'styleboard'
    ? items.filter(item => item.approved === true || item.approved === 1)
      .sort((a, b) => a.gy - b.gy || a.gx - b.gx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    : [];
}

export function styleboardArchiveEntries(entries: readonly StyleboardArchiveEntry[], design?: string): StyleboardArchiveEntry[] {
  return [
    ...(design ? [{ path: 'design.md', data: new Blob([design], { type: 'text/markdown;charset=utf-8' }) }] : []),
    ...entries.filter(entry => entry.path === 'links.md' || entry.path.startsWith('media/')),
  ];
}

function linksMarkdown(rows: readonly SourceLink[]) {
  const links = rows.flatMap(row => {
    const { href, shortened } = row.source;
    return [`- [${row.label}](<${href.replace(/&/g, '&amp;')}>)${shortened ? ' (private or tracking parameters removed)' : ''}`];
  });
  return links.length ? [
    '# Styleboard links', '',
    'Public links explicitly approved in the Styleboard.',
    'Opening a link contacts its host. Some media hosts may restrict access or downloads.', '',
    ...links, '',
  ].join('\n') : null;
}

// A locally-backed card in the hosted editor may already have been committed
// to a private R2 key, while the open editor still renders its IndexedDB copy.
export function isDesignPreviewEligible(item: HostedExportReference, hostedEditor = false) {
  return typeof item.url === 'string' && !isHostedPrivateExportSource(item)
    && (!hostedEditor || /^https?:\/\//i.test(item.url));
}

type BundleOptions<T> = ExportOptions & { getKind?: (item: T) => Reference['kind']; hostedEditor?: boolean };

export async function collectStyleboardExport<T extends Reference>(board: string, items: readonly T[],
  options: BundleOptions<T> = {}) {
  const references = approvedRows(board, items).map(item => ({ ...item, kind: options.getKind?.(item) ?? item.kind }));
  if (!references.length) return null;
  const limits = { ...EXPORT_LIMITS, ...options.limits };
  const end = Date.now() + limits.overallMs;
  const linkRows: SourceLink[] = [];
  const assets: StyleboardArchiveEntry[] = [];
  const previewEntries: StyleboardArchiveEntry[] = [];
  const found = new Map<string, { path?: string; failure?: MediaFailure }>();
  const digits = Math.max(3, String(references.length).length);
  let bytes = 0, missing = 0, missingHosted = 0;

  // Fetch a few originals in parallel; account for the archive budget in board order.
  for (let first = 0; first < references.length; first += 3) {
    const batch = references.slice(first, first + 3);
    const requests = new Map<string, Promise<MediaCapture>>();
    // Relative/private references are not interchangeable across cards, even if a URL is empty.
    const keyOf = (item: Reference) => isHostedPrivateExportSource(item)
      ? 'hosted\n' + item.id + '\n' + (item.version ?? '') : item.kind + '\n' + item.url;
    for (const item of batch) {
      const key = keyOf(item);
      if (item.kind === 'site' || found.has(key) || requests.has(key)) continue;
      requests.set(key, captureMedia(item, item.kind, options, Math.min(limits.fileBytes, limits.totalBytes - bytes),
        Math.min(limits.itemMs, end - Date.now())));
    }
    await Promise.all(requests.values());
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const { kind, url } = item;
      const number = String(first + i + 1).padStart(digits, '0');
      const label = number + ' ' + (kind === 'site' ? 'Website' : kind === 'image' ? 'Image' : 'Video');
      const hosted=isHostedPrivateExportSource(item);
      const source = kind === 'site' && !hosted ? exportSourceLink(url) : undefined;
      if (source) linkRows.push({ label, source });
      const key = keyOf(item);
      let result = found.get(key);
      if (kind !== 'site' && !result) {
        const captured = await requests.get(key)!;
        if ('failure' in captured) result = { failure: captured.failure };
        else if (bytes + captured.blob.size > limits.totalBytes || assets.length >= 65_532) {
          result = { failure: 'too-large' };
        } else {
          const path = `media/${number}-${kind}.${captured.ext}`;
          const entry={path,data:captured.blob};
          assets.push(entry);
          if(isDesignPreviewEligible(item,options.hostedEditor)) previewEntries.push(entry);
          bytes += captured.blob.size;
          result = { path };
        }
        found.set(key, result);
      }
      if (kind === 'site' ? !source : !result?.path) { missing++; if(hosted) missingHosted++; }
    }
  }

  const links = linksMarkdown(linkRows);
  return {
    entries: [...assets, ...(links ? [{ path: 'links.md', data: new Blob([links], { type: 'text/markdown;charset=utf-8' }) }] : [])],
    assetCount: assets.length,
    previewEntries,
    missing, missingHosted,
  };
}

/** Ask the browser to save. Completing the native download is outside our control. */
export function requestStyleboardZipDownload(href: string, doc: Pick<Document, 'createElement' | 'body'> = document) {
  const anchor = doc.createElement('a');
  anchor.href = href;
  anchor.download = STYLEBOARD_EXPORT_ARCHIVE_NAME;
  anchor.hidden = true;
  doc.body.append(anchor);
  try { anchor.click(); }
  finally { anchor.remove(); }
}
