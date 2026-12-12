const OWNER_EXPORT_API = '/.netlify/functions/hosted-workspace';
const ITEM_ID = /^[A-Za-z0-9_-]{1,96}$/;
const VERSION = /^[A-Za-z0-9_-]{16,96}$/;
const R2_HOST = /^[a-f0-9]{32}(?:\.[a-z]{2})?\.r2\.cloudflarestorage\.com$/i;

export type HostedExportReference = {
  id: string; url: string; kind: 'image'|'video'|'site'; approved?: boolean|number;
  version?: string; mediaKey?: string;
};

export function isHostedPrivateExportSource(item: Pick<HostedExportReference,'url'|'mediaKey'>) {
  // Legacy local drafts are restored from JSON without schema normalization.
  if (typeof item.url !== 'string' || typeof item.mediaKey === 'string' || item.url.startsWith(OWNER_EXPORT_API+'?')) return true;
  try {
    const url = new URL(item.url);
    return /(?:^|\.)r2\.cloudflarestorage\.com\.?$/i.test(url.hostname) || url.pathname === OWNER_EXPORT_API;
  } catch { return false; }
}

function isOriginalRef(card: HostedExportReference, workspace: string): card is HostedExportReference & {version:string;mediaKey:string} {
  const prefix = 'hosted/'+workspace+'/';
  return card.kind !== 'site' && (card.approved === true || card.approved === 1)
    && ITEM_ID.test(card.id) && typeof card.version === 'string' && VERSION.test(card.version)
    && typeof card.mediaKey === 'string' && card.mediaKey.startsWith(prefix)
    && /^[a-f0-9-]{36}$/.test(card.mediaKey.slice(prefix.length));
}

function signedOriginal(raw: unknown, objectKey: string) {
  if (typeof raw !== 'string' || raw.length > 4096) return;
  try {
    const url = new URL(raw);
    const parts = url.pathname.split('/');
    const expiry = url.searchParams.get('X-Amz-Expires') || '';
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash || !R2_HOST.test(url.hostname)
      || !/^[a-z0-9-]{3,63}$/.test(parts[1] || '') || parts.slice(2).join('/') !== objectKey
      || !/^[a-f0-9]{64}$/i.test(url.searchParams.get('X-Amz-Signature') || '')
      || !/^[1-9]\d{0,2}$/.test(expiry) || Number(expiry)>120) return;
    return url.href;
  } catch { return; }
}

/** Bundles identity grants, never upstream URLs or object keys. Called only
 * by the owner editor's local ZIP pipeline, once for an export invocation. */
export function makeHostedOriginalResolver(workspace: string, items: readonly HostedExportReference[], fetchImpl: typeof fetch = fetch) {
  const selected=ITEM_ID.test(workspace)?items.filter(card=>isOriginalRef(card,workspace)):[];
  const byId=new Map(selected.map((card,i)=>[card.id,{card,chunk:Math.floor(i/100)}]));
  const active=new Map<number,Promise<Map<string,string>>>();
  async function grants(chunk: number, signal: AbortSignal) {
    const result=new Map<string,string>();
    const cards=selected.slice(chunk*100,(chunk+1)*100).map(({id,version})=>({id,version}));
    const scoped=new Map(cards.map(card=>[card.id,card.version]));
    const response=await fetchImpl(OWNER_EXPORT_API+'?op=export-originals&workspace='+encodeURIComponent(workspace),{
      method:'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',referrerPolicy:'no-referrer',redirect:'error',signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({cards}),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel().catch(()=>{});return result;
    }
    const data=await response.json() as {originals?:{id:string;version:string;url:unknown}[]};
    if (!Array.isArray(data?.originals) || data.originals.length > cards.length) return result;
    const seen=new Set();
    for (const grant of data.originals) {
      if (!grant || !scoped.has(grant.id) || scoped.get(grant.id)!==grant.version || seen.has(grant.id)) return new Map<string,string>();
      seen.add(grant.id);
      const card=byId.get(grant.id)?.card;
      const url=card&&signedOriginal(grant.url,card.mediaKey);
      if (url) result.set(grant.id,url);
    }
    return result;
  }
  return async (item: HostedExportReference, signal: AbortSignal): Promise<Response|null> => {
    const ref=byId.get(item.id);
    if (!ref || !isOriginalRef(item,workspace) || ref.card.version!==item.version || ref.card.mediaKey!==item.mediaKey
      || signal.aborted) return null;
    let collection=active.get(ref.chunk);
    if (!collection) { collection=grants(ref.chunk,signal);active.set(ref.chunk,collection); }
    const url=(await collection).get(item.id);
    if (!url || signal.aborted) return null;
    return fetchImpl(url,{mode:'cors',credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',cache:'no-store',signal});
  };
}
