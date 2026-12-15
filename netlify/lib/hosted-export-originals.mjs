const TOKEN = /^[A-Za-z0-9_-]{1,96}$/;
const VERSION = /^[A-Za-z0-9_-]{16,96}$/;

export function exportCardRefs(input) {
  if (!input || Object.keys(input).length !== 1 || !Array.isArray(input.cards)
    || input.cards.length < 1 || input.cards.length > 100) return null;
  const ids = new Set();
  for (const card of input.cards) {
    if (!card || typeof card !== 'object' || Array.isArray(card) || Object.keys(card).length !== 2
      || typeof card.id !== 'string' || !TOKEN.test(card.id) || ids.has(card.id)
      || typeof card.version !== 'string' || !VERSION.test(card.version)) return null;
    ids.add(card.id);
  }
  return input.cards;
}

function signable(state, refs, workspace) {
  const items = new Map(state.boards.styleboard.items.map(card => [card.id, card]));
  const prefix = 'hosted/' + workspace + '/';
  return refs.flatMap(ref => {
    const card = items.get(ref.id);
    if (card?.approved !== true || card.version !== ref.version || !['image','video'].includes(card.kind)
      || typeof card.mediaKey !== 'string' || !card.mediaKey.startsWith(prefix)
      || !/^[a-f0-9-]{36}$/.test(card.mediaKey.slice(prefix.length))) return [];
    return [{...ref, key:card.mediaKey}];
  });
}

function verifiedSignedRead(value, account, bucket, key) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    const url = new URL(value);
    const expires = url.searchParams.get('X-Amz-Expires') || '';
    if (url.origin !== 'https://' + account + '.r2.cloudflarestorage.com'
      || url.username || url.password || url.hash || url.pathname !== '/' + bucket + '/' + key
      || !/^[a-f0-9]{64}$/i.test(url.searchParams.get('X-Amz-Signature') || '')
      || !/^[1-9]\d{0,2}$/.test(expires) || Number(expires) > 120) return null;
    return url.href;
  } catch { return null; }
}

/** Signs only current approved occurrences from the already authenticated workspace.
 * Does not fetch assets or accept destination URLs. Recheck after signing: no
 * capability leaves the handler for an archived, replaced, or unapproved card. */
export async function hostedExportOriginals({refs, workspace, media, load, env}) {
  const account = env.CLOUDFLARE_ACCOUNT_ID, bucket = env.STYLEBOARD_HOSTED_R2_BUCKET;
  if (!media || !/^[a-f0-9]{32}$/i.test(account || '') || !/^[a-z0-9-]{3,63}$/.test(bucket || '')
    || bucket === env.R2_BUCKET) return [];
  const initial = signable(await load(), refs, workspace);
  const grants = [];
  for (let offset = 0; offset < initial.length; offset += 8) {
    grants.push(...await Promise.all(initial.slice(offset, offset + 8).map(async card => {
      try {
        const url = verifiedSignedRead(await media.read(card.key, 120), account.toLowerCase(), bucket, card.key);
        return url ? {...card, url} : null;
      } catch { return null; }
    })));
  }
  if (!grants.some(Boolean)) return [];
  const latest = new Map(signable(await load(), refs, workspace).map(card => [card.id,card]));
  return grants.flatMap(card => card && latest.get(card.id)?.key === card.key
    ? [{id:card.id,version:card.version,url:card.url}] : []);
}
