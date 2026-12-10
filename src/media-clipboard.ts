export type TileMediaClipboardRequest = {
  kind: 'image' | 'video' | 'site';
  url: string;
  /** Optional MIME metadata already known at click time, not an extra preflight request. */
  mimeType?: string;
  resolveLocalBlob?: () => Promise<Blob | null | undefined>;
};

export type TileMediaCopyResult = 'media' | 'url' | 'url-retry' | 'unavailable';

type ClipboardWriter = Partial<Pick<Clipboard, 'write' | 'writeText'>>;
type ItemConstructor = {
  new(items: Record<string, Blob | Promise<Blob>>): ClipboardItem;
  supports?: (type: string) => boolean;
};

export type MediaClipboardDependencies = {
  clipboard?: ClipboardWriter | null;
  ClipboardItem?: ItemConstructor | null;
  fetchMedia?: typeof fetch | null;
  encodePng?: (blob: Blob, signal: AbortSignal) => Promise<Blob>;
};

const PNG = 'image/png';
const JPEG = 'image/jpeg';
const WEBP = 'image/webp';
const MAX_BYTES = 32 * 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_PIXELS = 16_000_000;
const HEADER_BYTES = 512 * 1024;
const LOAD_TIMEOUT_MS = 15_000;
const EXTENSIONS: Readonly<Record<string, string>> = {
  png: PNG, jpg: JPEG, jpeg: JPEG, webp: WEBP, gif: 'image/gif', avif: 'image/avif',
  svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon', tiff: 'image/tiff',
  tif: 'image/tiff', heic: 'image/heic', heif: 'image/heif',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', m4v: 'video/x-m4v',
  ogv: 'video/ogg', ogg: 'video/ogg',
};

function stableHttpUrl(value: string): string | null {
  const raw = value.trim();
  try {
    const url = new URL(raw);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname && !url.username && !url.password) return raw;
  } catch { /* Internal IDs and invalid values are not portable URLs. */ }
  return null;
}

function knownMime(value?: string) {
  const type = value?.split(';', 1)[0].trim().toLowerCase();
  if (type === 'image/jpg' || type === 'image/pjpeg') return JPEG;
  if (type === 'image/x-png') return PNG;
  return type && /^(image|video)\/[a-z0-9][a-z0-9.+-]*$/.test(type) ? type : undefined;
}

function dataImageMime(raw: string) {
  return raw.length <= Math.ceil(MAX_BYTES * 4 / 3) + 128
    ? knownMime(/^data:(image\/[a-z0-9][a-z0-9.+-]*)[;,]/i.exec(raw)?.[1]) : undefined;
}

function mimeFromUrl(raw: string) {
  try {
    const extension = /\.([a-z0-9]+)$/i.exec(new URL(raw).pathname)?.[1].toLowerCase();
    return extension ? EXTENSIONS[extension] : undefined;
  } catch { return undefined; }
}

function getClipboard(deps: MediaClipboardDependencies): ClipboardWriter | null {
  if (deps.clipboard !== undefined) return deps.clipboard;
  try { return typeof navigator === 'undefined' ? null : navigator.clipboard ?? null; }
  catch { return null; }
}

function supportsMime(factory: ItemConstructor, type: string) {
  // PNG is the interoperable image representation if the older constructor
  // has no supports() method. Optional binary types are opt-in only.
  if (!factory.supports) return type === PNG;
  try { return factory.supports(type); }
  catch { return type === PNG; }
}

function chooseMime(request: TileMediaClipboardRequest, factory: ItemConstructor, dataMime?: string) {
  const hint = knownMime(request.mimeType) ?? dataMime ?? mimeFromUrl(request.url);
  if (request.kind === 'video') {
    return hint?.startsWith('video/') && supportsMime(factory, hint) ? hint : undefined;
  }
  if (request.kind !== 'image') return undefined;
  if (hint?.startsWith('image/') && supportsMime(factory, hint)) return hint;
  if ((!hint || hint === JPEG || hint === WEBP || hint === PNG) && supportsMime(factory, PNG)) return PNG;
  return undefined;
}

/** Write a portable URL directly. Call again from a fresh gesture when activation is needed. */
export async function copyTileLink(
  url: string, deps: MediaClipboardDependencies = {},
): Promise<Exclude<TileMediaCopyResult, 'media'>> {
  const stable = stableHttpUrl(url);
  const clipboard = getClipboard(deps);
  if (!stable || !clipboard?.writeText) return 'unavailable';
  try {
    await clipboard.writeText(stable);
    return 'url';
  } catch { return 'url-retry'; }
}

async function fetchBoundedBlob(load: typeof fetch, url: string, signal: AbortSignal) {
  const response = await load(url, {
    mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
  });
  if (!response.ok || response.type === 'opaque') throw new Error('Media is not readable');
  const expectedSize = Number(response.headers.get('content-length'));
  if (expectedSize > MAX_BYTES) {
    void response.body?.cancel().catch(() => undefined);
    throw new Error('Media is too large to copy');
  }
  if (!response.body) {
    const blob = await response.blob();
    if (blob.size > MAX_BYTES) throw new Error('Media is too large to copy');
    return blob;
  }
  const reader = response.body.getReader();
  const parts: BlobPart[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error('Media is too large to copy');
      }
      parts.push(new Uint8Array(value));
    }
  } finally { reader.releaseLock(); }
  return new Blob(parts, { type: response.headers.get('content-type')?.split(';', 1)[0] });
}

type ImageSize = { width: number; height: number };

function boundedSize(width: number, height: number): ImageSize | undefined {
  return width >= 1 && height >= 1 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_PIXELS
    ? { width, height } : undefined;
}

async function hasPngSignature(blob: Blob) {
  const magic = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  return [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => magic[index] === value);
}

async function inspectRaster(blob: Blob): Promise<ImageSize | undefined> {
  const bytes = new Uint8Array(await blob.slice(0, HEADER_BYTES).arrayBuffer());
  const equals = (offset: number, tag: string) => [...tag].every((letter, index) => bytes[offset + index] === letter.charCodeAt(0));
  const be16 = (offset: number) => bytes[offset] * 256 + bytes[offset + 1];
  if (knownMime(blob.type) === JPEG && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let pos = 2;
    while (pos + 3 < bytes.length && bytes[pos] === 0xff) {
      while (bytes[pos] === 0xff) pos++;
      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda || pos + 2 > bytes.length) break;
      const length = be16(pos);
      if (length < 2 || pos + length > bytes.length) break;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc && length >= 8) {
        return boundedSize(be16(pos + 5), be16(pos + 3));
      }
      pos += length;
    }
  }
  if (knownMime(blob.type) === WEBP && bytes.length >= 25 && equals(0, 'RIFF') && equals(8, 'WEBP')) {
    if (equals(12, 'VP8X') && bytes.length >= 30 && !(bytes[20] & 0x02)) {
      const size = (pos: number) => 1 + bytes[pos] + bytes[pos + 1] * 256 + bytes[pos + 2] * 65536;
      return boundedSize(size(24), size(27));
    }
    if (equals(12, 'VP8L') && bytes[20] === 0x2f) {
      return boundedSize(1 + bytes[21] + (bytes[22] & 0x3f) * 256,
        1 + (bytes[22] >> 6) + bytes[23] * 4 + (bytes[24] & 0x0f) * 1024);
    }
    if (equals(12, 'VP8 ') && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      return boundedSize((bytes[26] + bytes[27] * 256) & 0x3fff, (bytes[28] + bytes[29] * 256) & 0x3fff);
    }
  }
  return undefined;
}

/** Only raster formats whose dimensions we can bound before decoding are transcoded. */
async function encodeRasterPng(blob: Blob, signal: AbortSignal) {
  if (typeof document === 'undefined' || !(await inspectRaster(blob)) || signal.aborted) {
    throw new Error('Image cannot be encoded for clipboard');
  }
  const canvas = document.createElement('canvas');
  let bitmap: ImageBitmap | undefined;
  let localUrl: string | undefined;
  try {
    let source: CanvasImageSource;
    let size: ImageSize | undefined;
    if (typeof createImageBitmap === 'function') {
      try { bitmap = await createImageBitmap(blob); } catch { /* WebKit can require Image.decode for some types. */ }
    }
    if (bitmap) {
      source = bitmap;
      size = boundedSize(bitmap.width, bitmap.height);
    } else {
      localUrl = URL.createObjectURL(blob);
      const image = new Image();
      source = image;
      if (signal.aborted) throw new Error('Media copy canceled');
      let stopLoad!: () => void;
      const loaded = new Promise<void>((resolve, reject) => {
        stopLoad = () => {
          image.removeAttribute('src');
          reject(new Error('Media copy canceled'));
        };
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('Image could not be decoded'));
      });
      signal.addEventListener('abort', stopLoad, { once: true });
      try {
        image.src = localUrl;
        await loaded;
      } finally {
        signal.removeEventListener('abort', stopLoad);
        image.onload = null;
        image.onerror = null;
      }
      size = boundedSize(image.naturalWidth, image.naturalHeight);
    }
    if (!size || signal.aborted) throw new Error('Image dimensions exceed clipboard limits');
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Image encoder is unavailable');
    context.drawImage(source, 0, 0);
    let stopEncode!: () => void;
    try {
      return await new Promise<Blob>((resolve, reject) => {
        stopEncode = () => reject(new Error('Media copy canceled'));
        signal.addEventListener('abort', stopEncode, { once: true });
        canvas.toBlob(result => result ? resolve(result) : reject(new Error('Image encoder failed')), PNG);
      });
    } finally { signal.removeEventListener('abort', stopEncode); }
  } finally {
    bitmap?.close();
    if (localUrl) URL.revokeObjectURL(localUrl);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Invoke from the user gesture, without awaiting a fetch or IndexedDB first.
 * Safari binds clipboard write permission to that synchronous invocation, so
 * the item contains a promised representation while loading runs afterward.
 */
export async function copyTileMedia(
  request: TileMediaClipboardRequest, deps: MediaClipboardDependencies = {},
): Promise<TileMediaCopyResult> {
  const clipboard = getClipboard(deps);
  const fallback = () => copyTileLink(request.url, { clipboard });
  const stable = stableHttpUrl(request.url);
  const dataMime = request.kind === 'image' ? dataImageMime(request.url) : undefined;
  const factory = deps.ClipboardItem === undefined
    ? (typeof ClipboardItem === 'undefined' ? null : ClipboardItem)
    : deps.ClipboardItem;
  const fetchMedia = deps.fetchMedia === undefined
    ? (typeof fetch === 'undefined' ? null : fetch.bind(globalThis))
    : deps.fetchMedia;
  const urlToLoad = stable ?? (dataMime ? request.url : null);
  if (!factory || !clipboard?.write || (!request.resolveLocalBlob && (!urlToLoad || !fetchMedia))) return fallback();
  const mime = chooseMime(request, factory, dataMime);
  if (!mime) return fallback();

  const ctl = new AbortController();
  const encode = deps.encodePng ?? encodeRasterPng;
  let startData!: () => void;
  let rejectData!: (reason: unknown) => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const media = new Promise<Blob>((resolve, reject) => {
    rejectData = reject;
    startData = () => {
      timer = setTimeout(() => {
        ctl.abort();
        reject(new Error('Media copy timed out'));
      }, LOAD_TIMEOUT_MS);
      void (async () => {
        const original = request.resolveLocalBlob
          ? await request.resolveLocalBlob()
          : await fetchBoundedBlob(fetchMedia!, urlToLoad!, ctl.signal);
        if (!original?.size || original.size > MAX_BYTES || ctl.signal.aborted) throw new Error('Media is unavailable');
        const type = knownMime(original.type);
        if (type === mime) {
          // MIME aliases are uncommon. Re-label identical bytes if an alias was reported.
          return original.type === mime ? original : original.slice(0, original.size, mime);
        }
        if (mime === PNG && !type && await hasPngSignature(original)) return original.slice(0, original.size, PNG);
        if (mime !== PNG || (type !== JPEG && type !== WEBP)) throw new Error('Media type is unsupported');
        const converted = await encode(original, ctl.signal);
        if (converted.type !== PNG || !converted.size || converted.size > MAX_BYTES || ctl.signal.aborted) {
          throw new Error('Converted image is unavailable');
        }
        return converted;
      })().then(resolve, reject);
    };
  });
  // A platform can reject the write without ever observing its data promises.
  void media.catch(() => undefined);
  try {
    const representations = { [mime]: media } as Record<string, Blob | Promise<Blob>>;
    if (stable) representations['text/plain'] = new Blob([stable], { type: 'text/plain' });
    const writing = clipboard.write([new factory(representations)]);
    startData();
    await Promise.all([writing, media]);
    return 'media';
  } catch (error) {
    ctl.abort();
    rejectData(error);
    return fallback();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}