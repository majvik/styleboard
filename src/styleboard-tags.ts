import { projectStorageKey, WORKSPACE_TAGS_KEY } from './projects.ts';
import { captureMedia, exportSourceLink, isDesignPreviewEligible } from './design-export.ts';
import { DESIGN_PREVIEW_LIMIT, prepareDesignPreviews } from './styleboard-ai.ts';
import type { HostedExportReference } from './hosted-export-originals.ts';

export type TagCard = HostedExportReference;
export type TagCache = Map<string, string[]>;
export const tagBatchSize = DESIGN_PREVIEW_LIMIT;

// Manual labels and cached results are untrusted too. Don't accept links, markup,
// secret-like strings or unbounded output from a provider or browser storage.
export function cleanTags(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 8) return;
  const labels = new Map<string, string>();
  for (const value of raw) {
    if (typeof value !== 'string') return;
    const label = value.normalize('NFC').trim().replace(/ +/g, ' ');
    if (!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} -]{0,23}$/u.test(label) || /^(all|sk-or-.*)$/i.test(label)) return;
    labels.set(label.toLowerCase(), label);
  }
  return [...labels.values()];
}

export function tagEligible(card: TagCard, hosted: boolean) {
  if (card.kind !== 'image' || !isDesignPreviewEligible(card, hosted)) return false;
  if (!hosted && /^(?:idb:\/\/|blob:|data:image\/)/.test(card.url)) return true;
  const publicLink = exportSourceLink(card.url);
  // Don't fetch signed/capability URLs to produce previews.
  return Boolean(publicLink && !publicLink.shortened);
}

export function sameTagSource(a: TagCard, b?: TagCard) {
  return !!b && a.id === b.id && a.kind === b.kind && a.version === b.version &&
    a.mediaKey === b.mediaKey && (a.mediaKey !== undefined || a.url === b.url);
}

async function hash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2, '0')).join('');
}

export async function tagStorage(scope: string, cards: TagCard[], localWorkspace?: string) {
  const key = localWorkspace ? projectStorageKey(localWorkspace, WORKSPACE_TAGS_KEY) : WORKSPACE_TAGS_KEY + ':' + await hash(scope);
  const identities = new Map<string,string>();
  for (const card of cards) {
    // A rotating delivery URL is not the identity of a hosted image.
    const source = card.mediaKey ? ['asset',card.mediaKey] : ['source',card.url];
    identities.set(card.id, await hash(JSON.stringify([scope,card.id,card.version,card.kind,...source])));
  }
  return { key, identities };
}

export function readTags(raw: string | null, identities: Map<string,string>): TagCache {
  const rows: TagCache = new Map();
  if (!raw || raw.length > 90_000) return rows;
  try {
    const data = JSON.parse(raw);
    for (const [id, identity] of identities) {
      const tags = cleanTags(data?.[identity]);
      if (tags?.length) rows.set(id, tags);
    }
  } catch { /* Corrupt UI cache is never a reason to block editing. */ }
  return rows;
}

export function writeTags(rows: TagCache, identities: Map<string,string>) {
  const data: Record<string,string[]> = {};
  for (const [id, identity] of identities) {
    const tags = cleanTags(rows.get(id));
    if (tags?.length) data[identity] = tags;
  }
  return JSON.stringify(data);
}

export function tagGroups(rows: TagCache) {
  const groups = new Map<string,{ label: string; ids:Set<string> }>();
  for (const [id, tags] of rows) for (const label of tags) {
    const key = label.toLowerCase();
    if (!groups.has(key)) groups.set(key, { label, ids: new Set<string>() });
    groups.get(key)!.ids.add(id);
  }
  return groups;
}

type Previews = Awaited<ReturnType<typeof prepareDesignPreviews>>['previews'];
type TagResponse = { state: string; provider?: string; tags?: Record<string,unknown> };

export async function tagRequest(signal: AbortSignal, previews?: Previews, fetcher = fetch): Promise<TagResponse> {
  const timeout = AbortSignal.timeout(previews ? 45_000 : 7_000);
  const response = await fetcher('/api?op=' + (previews ? 'design-tags' : 'design-tags-status'), {
    credentials:'same-origin', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer',
    signal: typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal,
    ...(previews ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({consent:true, previews})} : {}),
  });
  return response.ok ? response.json() : { state:'unavailable' };
}

export async function tagBatch(cards: TagCard[], hosted: boolean,
  resolveLocalBlob: (url:string) => Promise<Blob | null>, signal: AbortSignal,
  request = tagRequest, render = prepareDesignPreviews) {
  if (cards.length > tagBatchSize || cards.some(card => !tagEligible(card, hosted))) throw new Error('Invalid batch');
  const previews: Previews = [];
  const sources = new Map<string, string>();
  // Keep at most three originals resident. Only downsampled JPEGs cross the AI boundary.
  for (let i=0; i<cards.length; i+=3) {
    signal.throwIfAborted();
    const entries = await Promise.all(cards.slice(i, i+3).map(async (card, j) => {
      const captured = await captureMedia(card, 'image', {resolveLocalBlob}, 32 * 1024 * 1024, 8000);
      if ('failure' in captured) return;
      const n = String(i+j+1).padStart(3, '0');
      sources.set('R'+n, card.id);
      return { path:'media/'+n+'-image.'+captured.ext, data:captured.blob };
    }));
    signal.throwIfAborted();
    const prepared = await render(entries.filter(entry => entry !== undefined));
    previews.push(...prepared.previews);
  }
  const rows: TagCache = new Map();
  signal.throwIfAborted();
  if (!previews.length) return { state:'skipped', rows };
  const result = await request(signal, previews);
  if (result.state !== 'generated') return {state:result.state,rows};
  for (const {id} of previews) {
    const tags = cleanTags(result.tags?.[id]);
    const cardId = sources.get(id);
    if (!tags?.length || !cardId) throw new Error('Invalid labels');
    rows.set(cardId,tags);
  }
  return { state:'generated', rows };
}
