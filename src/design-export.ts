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
  if (!url) return;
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
  limits?: Partial<typeof EXPORT_LIMITS>;
};

class MediaTooLarge extends Error {}

async function readMediaBody(response: Response, maxBytes: number): Promise<Blob | null> {
  if (!response.ok || response.type === 'opaque' || !response.body) {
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

async function captureMedia(url: string, kind: ExportMediaKind, options: ExportOptions,
  maxBytes: number, timeoutMs: number): Promise<MediaCapture> {
  if (maxBytes <= 0) return { failure: 'too-large' };
  if (timeoutMs <= 0) return { failure: 'timeout' };
  const idb = url.startsWith('idb://');
  const data = /^data:(?:image|video)\/[a-z\d.+-]+[;,]/i.test(url);
  const object = url.startsWith('blob:');
  const webUrl = idb || data || object ? undefined : publicWebUrl(url);
  if (!idb && !data && !object && !webUrl) return { failure: 'private-source' };
  if (data && url.length > 3 * maxBytes + 1024) return { failure: 'too-large' };

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<MediaCapture>(resolve => {
    timer = setTimeout(() => { resolve({ failure: 'timeout' }); controller.abort(); }, timeoutMs);
  });
  const capturing = async (): Promise<MediaCapture> => {
    try {
      let blob: Blob | null | undefined;
      if (idb) blob = await options.resolveLocalBlob?.(url);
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

type Reference = {
  id: string;
  url: string;
  kind: ExportMediaKind | 'site';
  gx: number; gy: number; gw: number; gh: number;
  approved?: boolean | number;
  mediaView?: { zoom: number; x: number; y: number };
  natW?: number; natH?: number;
};
type Artboard = { width: number; height: number; cell: number };
type ReferenceRow = Omit<Reference, 'url' | 'approved' | 'id'> & {
  label: string;
  source?: ReturnType<typeof exportSourceLink>;
  path?: string;
  failure?: MediaFailure;
};

export function hasApprovedStyleboardReferences(board: string, items: readonly Pick<Reference, 'approved'>[]) {
  return board === 'styleboard' && items.some(item => item.approved === true || item.approved === 1);
}

function approvedRows<T extends Reference>(board: string, items: readonly T[]) {
  return board === 'styleboard'
    ? items.filter(item => item.approved === true || item.approved === 1)
      .sort((a, b) => a.gy - b.gy || a.gx - b.gx || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    : [];
}

const reasons: Record<MediaFailure, string> = {
  'not-found': 'the local file could not be read on this device',
  'network': 'the original could not be fetched (host access, CORS or a redirect)',
  'timeout': 'the export time limit was reached',
  'too-large': 'a file or archive size limit was reached',
  'unsupported': 'the response was not a supported passive image or video file',
  'private-source': 'the source was not an exportable public URL or local media',
};

function md(body: string) { return new Blob([body], { type: 'text/markdown;charset=utf-8' }); }

function designMarkdown(artboard: Artboard, rows: readonly ReferenceRow[], assetCount: number,
  mediaMissing: number, hasLinks: boolean) {
  const dimension = (n: number) => Number.isSafeInteger(n) && n > 0;
  const validArtboard = [artboard.width, artboard.height, artboard.cell].every(dimension);
  const lines = [
    '# Styleboard design references', '',
    '## Overview', '',
    'This handoff records the approved visual references from this Styleboard, not a finished design system.',
    'The board does not declare approved brand colors, fonts, or component tokens. No such values are inferred.',
    '',
    '- Approved cards: ' + rows.length,
    '- Media files included: ' + assetCount,
    '- Media originals not included: ' + mediaMissing,
    ...(hasLinks ? ['- [Online references and source links](links.md) — `@links.md`'] : []),
    '',
    '## Layout', '',
    ...(validArtboard ? [`Reference artboard: ${artboard.width} × ${artboard.height} px. Grid unit: ${artboard.cell} px.`]
      : ['The reference artboard dimensions are unavailable.']),
    'Positions describe the reference board (not an implementation grid). Cards are ordered top-to-bottom, then left-to-right.', '',
    '### Approved references', '',
  ];
  for (const row of rows) {
    const { gx, gy, gw, gh, label, path, source, kind, failure } = row;
    const px = [gx, gy, gw, gh].map(n => n * artboard.cell);
    const geometry = validArtboard && px.every(Number.isSafeInteger) && dimension(px[2]) && dimension(px[3])
      ? `x ${px[0]}, y ${px[1]}, ${px[2]} × ${px[3]} px` : 'position unavailable';
    const reference = path ? `[Open ${label} locally](${path}) — ` + '`@' + path + '`'
      : kind === 'site' ? (source ? 'Online reference in [links.md](links.md)' : 'No shareable source URL')
      : `Original not included: ${reasons[failure ?? 'unsupported']}${source ? '; see [links.md](links.md)' : '; no shareable source URL'}`;
    const details = [];
    if (kind !== 'site' && dimension(row.natW ?? 0) && dimension(row.natH ?? 0)) {
      details.push(`Source dimensions recorded on the board: ${row.natW} × ${row.natH} px.`);
    }
    const crop = row.mediaView;
    if (kind !== 'site' && crop && [crop.x, crop.y, crop.zoom].every(Number.isFinite)
      && crop.zoom > 0 && (crop.zoom !== 100 || crop.x !== 0 || crop.y !== 0)) {
      details.push(`Board preview only: ${crop.zoom}% zoom, ${crop.x}% horizontal / ${crop.y}% vertical pan.`);
    }
    lines.push(`- **${label}** (${geometry}): ${reference}.${details.length ? ' ' + details.join(' ') : ''}`);
  }
  lines.push('', "## Do's and Don'ts", '',
    '- Use the references as evidence when agreeing on design direction.',
    '- Validate concrete styling and accessibility requirements before treating them as design rules.',
    '- Do not treat colors, typography or layout inferred from screenshots as approved design tokens.', '');
  return lines.join('\n');
}

function linksMarkdown(rows: readonly ReferenceRow[]) {
  const links = rows.flatMap(row => {
    if (!row.source) return [];
    const { href, shortened } = row.source;
    return [`- [${row.label}](<${href.replace(/&/g, '&amp;')}>)${shortened ? ' (private or tracking parameters removed)' : ''}`];
  });
  return links.length ? [
    '# Styleboard links', '',
    'Online references and public source URLs for the approved cards in [design.md](design.md).',
    'Opening a link contacts its host. Some media hosts may restrict access or downloads.', '',
    ...links, '',
  ].join('\n') : null;
}

type BundleOptions<T> = ExportOptions & { getKind?: (item: T) => Reference['kind'] };

export async function collectStyleboardExport<T extends Reference>(board: string, items: readonly T[], artboard: Artboard,
  options: BundleOptions<T> = {}) {
  const references = approvedRows(board, items).map(item => ({
    ...item, kind: options.getKind?.(item) ?? item.kind, mediaView: item.mediaView ? { ...item.mediaView } : undefined,
  }));
  if (!references.length) return null;
  const limits = { ...EXPORT_LIMITS, ...options.limits };
  const end = Date.now() + limits.overallMs;
  const rows: ReferenceRow[] = [];
  const assets: { path: string; data: Blob }[] = [];
  const found = new Map<string, Pick<ReferenceRow, 'path' | 'failure'>>();
  const digits = Math.max(3, String(references.length).length);
  let bytes = 0, missing = 0;

  // Fetch a few originals in parallel; account for the archive budget in board order.
  for (let first = 0; first < references.length; first += 3) {
    const batch = references.slice(first, first + 3);
    const requests = new Map<string, Promise<MediaCapture>>();
    const keyOf = (item: Reference) => item.kind + '\n' + item.url;
    for (const item of batch) {
      const key = keyOf(item);
      if (item.kind === 'site' || found.has(key) || requests.has(key)) continue;
      requests.set(key, captureMedia(item.url, item.kind, options, Math.min(limits.fileBytes, limits.totalBytes - bytes),
        Math.min(limits.itemMs, end - Date.now())));
    }
    await Promise.all(requests.values());
    for (let i = 0; i < batch.length; i++) {
      const item = batch[i];
      const { kind, gx, gy, gw, gh, url } = item;
      const number = String(first + i + 1).padStart(digits, '0');
      const label = number + ' ' + (kind === 'site' ? 'Website' : kind === 'image' ? 'Image' : 'Video');
      const source = exportSourceLink(url);
      const key = keyOf(item);
      let result = found.get(key);
      if (kind !== 'site' && !result) {
        const captured = await requests.get(key)!;
        if ('failure' in captured) result = { failure: captured.failure };
        else if (bytes + captured.blob.size > limits.totalBytes || assets.length >= 65_532) {
          result = { failure: 'too-large' };
        } else {
          const path = `media/${number}-${kind}.${captured.ext}`;
          assets.push({ path, data: captured.blob });
          bytes += captured.blob.size;
          result = { path };
        }
        found.set(key, result);
      }
      if (kind === 'site' ? !source : !result?.path) missing++;
      rows.push({ label, kind, gx, gy, gw, gh, mediaView: item.mediaView, natW: item.natW, natH: item.natH, source, ...result });
    }
  }

  const links = linksMarkdown(rows);
  const design = designMarkdown(artboard, rows, assets.length, rows.filter(row => row.failure).length, Boolean(links));
  return {
    entries: [{ path: 'design.md', data: md(design) }, ...assets,
      ...(links ? [{ path: 'links.md', data: md(links) }] : [])],
    assetCount: assets.length,
    missing,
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
