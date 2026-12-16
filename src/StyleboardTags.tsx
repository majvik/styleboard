import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from 'glisse';
import { Sparkles, Tag } from 'lucide-react';
import { cleanTags, readTags, sameTagSource, tagBatch, tagBatchSize, tagEligible, tagGroups,
  tagRequest, tagStorage, writeTags, type TagCache, type TagCard } from './styleboard-tags';
import { PROJECT_TOMBSTONE_PREFIX } from './projects';
import './styleboard-tags.css';

type Options<T extends TagCard> = {
  enabled:boolean; canGenerate:boolean; hosted:boolean; scope:string; items: readonly T[];
  selectedId?:string | null; workspaceId?:string;
  getKind:(card:T) => T['kind'];
  resolveLocalBlob:(url:string) => Promise<Blob | null>;
  ask:(spec:{ title:string; detail:string; accept:string; field?:{name:string; initial:string; optional:true} })=> Promise<string|null>;
  settings:()=>void;
  notify:(message:string,kind:'ok'|'err')=>void;
};

type Index = { scope:string; cards:TagCard[]; rows:TagCache; controller:AbortController;
  storage?:Awaited<ReturnType<typeof tagStorage>> };
const empty: TagCache = new Map();

// This is a view, not a document operation. Never filter the source used by
// save, undo, sharing, the Approved-only export, or the Moodboard.
export function useStyleboardTags<T extends TagCard>(options: Options<T>) {
  const { enabled, canGenerate, hosted, workspaceId, items, selectedId, getKind, scope, notify, ask, settings } = options;
  const cards = useMemo(() => enabled && canGenerate
    ? items.filter(card => getKind(card) === 'image') : [], [enabled, canGenerate, items, getKind]);
  const [index, setIndex] = useState<Index>();
  const [active, setActive] = useState<string>();
  const [progress, setProgress] = useState('');
  const pending = useRef(false);

  // Geo/selection changes don't invalidate image identity. A changed source
  // immediately detaches old labels and aborts any in-flight batch.
  const source = useRef<Index>();
  const isCurrent = (value?: Index) => value && value.scope === scope && value.cards.length === cards.length &&
    value.cards.every((card, i) => sameTagSource(card, cards[i]));
  const current = isCurrent(index) ? index : undefined;
  useLayoutEffect(() => () => {
    source.current?.controller.abort();
    source.current = undefined;
  }, []);
  useLayoutEffect(() => {
    if (isCurrent(source.current)) return;
    source.current?.controller.abort();
    source.current = undefined;
    pending.current = false;
    setProgress('');
    setIndex(undefined);
    if (!cards.length) return;
    const controller = new AbortController();
    const next: Index = {scope, cards, rows:new Map(), controller};
    source.current = next;
    void tagStorage(scope, cards, hosted ? undefined : workspaceId).then(storage => {
      if (controller.signal.aborted) return;
      next.storage = storage;
      try { next.rows = readTags((hosted ? sessionStorage : localStorage).getItem(storage.key), storage.identities); }
      catch { /* Continue without persistent storage. */ }
    }).catch(() => { /* Manual tags still work in memory. */ }).finally(() => {
      if (!controller.signal.aborted) setIndex(next);
    });
  }, [scope, hosted, workspaceId, cards]);
  useLayoutEffect(() => { setActive(undefined); }, [scope, enabled, canGenerate]);
  // New cards have no labels yet. Never hide a successful add/drop behind
  // a filter, including a video or site which isn't in the image index.
  const previousCount = useRef(items.length);
  useLayoutEffect(() => {
    if (items.length > previousCount.current) setActive(undefined);
    previousCount.current = items.length;
  }, [items.length]);

  const rows = current?.rows ?? empty;
  const groups = useMemo(() => tagGroups(rows), [rows]);
  const matches = active && groups.get(active)?.ids || null;
  if (!cards.length) return { matches:null, toolbar:null };
  const selected = cards.find(card => card.id === selectedId && (!matches || matches.has(card.id)));
  const candidates = cards.filter(card => !rows.has(card.id) && tagEligible(card, hosted));
  const privateCount = cards.length - rows.size - candidates.length;

  function commit(snapshot: Index, next:TagCache) {
    if (snapshot.controller.signal.aborted) return;
    setIndex({...snapshot, rows:next});
    if (active && !tagGroups(next).has(active)) setActive(undefined);
    try {
      if (!snapshot.storage) throw new Error();
      if (!hosted && workspaceId && localStorage.getItem(PROJECT_TOMBSTONE_PREFIX + workspaceId)) return;
      const {key,identities} = snapshot.storage;
      (hosted ? sessionStorage : localStorage).setItem(key, writeTags(next, identities));
    } catch { notify('Tags are available until you leave this board. Browser storage is unavailable.', 'err'); }
  }

  async function edit() {
    if (!selected || !current || pending.current) return;
    const initial = rows.get(selected.id)?.join(', ') ?? '';
    const raw = await ask({title:'Edit image tags', accept:'Save tags',
      detail:'Separate up to eight tags with commas (80 characters total). Clear the field to remove them. Saved only in this '+(hosted?'tab.':'browser.'),
      field:{name:'Tags', initial, optional:true}});
    if (raw === null || current.controller.signal.aborted || raw === initial) return;
    const next = cleanTags(raw.split(',').filter(value => value.trim()));
    if (!next) return notify('Use up to eight tags of 1–24 letters, numbers, spaces or hyphens. “All” is reserved.', 'err');
    const changed = new Map(rows);
    if (next.length) changed.set(selected.id, next); else changed.delete(selected.id);
    commit(current, changed);
  }

  function explain(state: string) {
    if (state === 'connect') {
      settings();
      notify('Connect your OpenRouter account to tag images.', 'ok');
    } else if (state === 'rate' || state === 'busy') {
      notify('Image tagging is temporarily limited. Try again later.', 'err');
    } else notify('OpenRouter is unavailable. Select an image to edit its tags locally.', 'err');
  }

  async function generate() {
    if (pending.current || !current) return;
    if (!candidates.length) return notify('Private images stay local. Select an image and use Edit tags.', 'ok');
    const {signal} = current.controller;
    pending.current = true;
    setProgress('Checking…');
    try {
      const status = await tagRequest(signal);
      if (signal.aborted) return;
      if (status.state !== 'ready') return explain(status.state);
      const confirmation = await ask({title:'Send image previews?', accept:'Generate tags',
        detail:'OpenRouter and ' + (status.provider || 'the configured provider') + ' will receive ' +
          candidates.length + ' small image preview' + (candidates.length === 1 ? '' : 's') +
          ', including any unapproved images, using your free quota. Continue only for public images without personal data. ' +
          (privateCount ? privateCount + ' private or restricted images excluded. ' : '') +
          'No originals, links or filenames are sent. Tags stay in this ' + (hosted?'tab.':'browser.')});
      if (signal.aborted || confirmation === null) return;
      let done = 0;
      const next = new Map(rows);
      for (let i=0; i<candidates.length; i+=tagBatchSize) {
        setProgress('Tagging ' + (i+1) + '–' + Math.min(i+tagBatchSize,candidates.length) + '…');
        const result = await tagBatch(candidates.slice(i,i+tagBatchSize), hosted, options.resolveLocalBlob, signal);
        if (signal.aborted) return;
        if (result.state === 'skipped') continue;
        if (result.state !== 'generated') return explain(result.state);
        result.rows.forEach((labels,id) => next.set(id, labels));
        done += result.rows.size;
        commit(current, new Map(next));
      }
      if (done !== candidates.length)
        notify('Tagged ' + done + ' of ' + candidates.length + ' images. Edit unavailable images manually.', 'err');
    } catch { if (!signal.aborted) explain('unavailable'); }
    finally { if (!signal.aborted) { pending.current = false; setProgress(''); } }
  }

  const toolbar = <div className="sb-styleboard-tags" role="group" aria-label="Styleboard image tags">
    <Button size="sm" type="button" aria-pressed={!matches} onClick={() => setActive(undefined)}>All</Button>
    {selected && <Button size="sm" type="button" disabled={!current || !!progress} icon={<Tag size={14} aria-hidden="true" />}
      onClick={() => void edit()}>Edit tags</Button>}
    {!progress && rows.size === cards.length ? null : <Button size="sm" type="button" disabled={!current || !!progress}
      icon={<Sparkles size={14} aria-hidden="true" />} onClick={() => void generate()}>
      {progress || 'Tag images'}</Button>}
    {Array.from(groups, ([key, group]) =>
      <Button key={key} type="button" size="sm" aria-pressed={key === active}
        onClick={() => setActive(key === active ? undefined : key)}>{group.label}</Button>)}
  </div>;
  return { matches, toolbar };
}
