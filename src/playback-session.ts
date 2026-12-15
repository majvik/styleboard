import { persistPlayback, type PlaybackState, type PlaybackUpdate } from './media-playback.ts';

export type PlaybackCard = {
  id:string; url:string; mediaKey?:string; version?:string; kind:string;
  playback?:PlaybackState;
};

type PlaybackOptions = {
  current:(id:string) => PlaybackCard | undefined;
  apply:(card:PlaybackCard, playback:PlaybackState | undefined, deliberate:boolean) => void;
  writeBlob:(cardId:string, id:string, blob:Blob) => Promise<unknown>;
  notify:() => void;
};

function matches(candidate:PlaybackCard | undefined, original:PlaybackCard):candidate is PlaybackCard {
  return !!candidate && candidate.id === original.id && candidate.url === original.url &&
    candidate.kind === original.kind && candidate.version === original.version && candidate.mediaKey === original.mediaKey;
}

/**
 * Board-local write queue. A decoder may be gone by the time WebP is encoded.
 * Resolve against the live canonical card instead of replacing its geometry or
 * approvals with stale ones. Never use a workspace-global last-frame variable.
 */
export function createPlaybackSession(scope:string, options:PlaybackOptions) {
  const sources = new Set<() => Promise<void>>();
  const pending = new Map<string,Promise<void>>();
  let current = true;
  function update(original:PlaybackCard, change:PlaybackUpdate) {
    const id = original.id;
    const commit = async () => {
      const card = current && options.current(id);
      if (!card || !matches(card, original)) return;
      const before = card.playback;
      let next:PlaybackState | undefined;
      try {
        next = await persistPlayback(JSON.stringify([scope,id]), before, change, (key, blob) => options.writeBlob(id, key, blob));
      } catch {
        if (!current) return;
        // A failed still must not erase the old still, or prevent seeking to
        // the latest position. Never report that the preview was saved.
        options.notify();
        next = await persistPlayback(id, before, {...change,frame:null}, async () => {});
      }
      const latest = current && options.current(id);
      if (latest && matches(latest,original) && latest.playback === before && next !== before)
        options.apply(latest, next, change.autoplay !== undefined);
    };
    const task = (pending.get(id) ?? Promise.resolve()).then(commit).catch(() => {
      if (current) options.notify();
    });
    pending.set(id,task);
    void task.then(() => { if (pending.get(id) === task) pending.delete(id); });
    return task;
  }
  return {
    scope, update,
    activate() { current = true; },
    retire() { current = false; sources.clear(); },
    register(flush:() => Promise<void>) {
      sources.add(flush);
      return () => {
        // Keep the source registered until a final dispose-triggered encode
        // finishes; a Save immediately after deselecting must wait for it.
        void flush().catch(options.notify).finally(() => sources.delete(flush));
      };
    },
    async flush() {
      await Promise.all([...sources].map(flush => flush()));
      await Promise.all([...pending.values()]);
      return current;
    },
  };
}

export type PlaybackSession = ReturnType<typeof createPlaybackSession>;
