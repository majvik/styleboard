export const BOARD_CARD_LIMIT = 100;
export const MAX_LOCAL_MEDIA_BYTES = 96 * 1024 * 1024;

export type AddLease = {
  current: () => boolean;
  canWrite: () => boolean;
  release: () => void;
};

// A pending decode, large clipboard read or IDB transaction owns a slot before
// doing work. Final commit re-checks live items (an Undo may have restored cards).
export function makeBoardAddLimiter<Key extends string>(limit = BOARD_CARD_LIMIT) {
  const pending = new Map<Key, Set<AddLease>>();
  return (key: Key, count: () => number, ownsBoard: () => boolean): AddLease | null => {
    const slots = pending.get(key) ?? new Set<AddLease>();
    for (const slot of slots) if (!slot.current()) slots.delete(slot);
    if (!ownsBoard() || count() + slots.size >= limit) return null;
    let live = true;
    const lease: AddLease = {
      current: () => live && ownsBoard(),
      canWrite: () => live && ownsBoard() && count() < limit,
      release: () => { live = false; slots.delete(lease); },
    };
    slots.add(lease);
    pending.set(key, slots);
    return lease;
  };
}

export function boardExternalUrl(input: string): string | null {
  try {
    const value = new URL(input.trim());
    return (value.protocol === 'https:' || value.protocol === 'http:') && !value.username && !value.password
      ? value.href : null;
  } catch { return null; }
}

const formTarget = 'input, textarea, select, dialog, [role="textbox"], [contenteditable]:not([contenteditable="false"])';
type PasteTarget = { closest?: (selector: string) => unknown; parentElement?: PasteTarget | null };
export function boardPasteTarget(target: EventTarget | null, focused: Element | null, stage: HTMLElement | null, dialogOpen: boolean) {
  if (!stage || dialogOpen) return false;
  const subject = target as PasteTarget | null;
  const element = typeof subject?.closest === 'function' ? subject : subject?.parentElement;
  if (element?.closest?.(formTarget) || focused?.closest(formTarget)) return false;
  return Boolean((element && stage.contains(element as Node)) || (focused && stage.contains(focused)));
}

export function localMediaKind(type: string): 'image' | 'video' | null {
  if (/^image\/(?:png|jpeg|gif|webp|avif|bmp|heic|heif)$/i.test(type)) return 'image';
  if (/^video\/(?:mp4|webm|ogg|quicktime)$/i.test(type)) return 'video';
  return null;
}

export type LocalWriteResult = 'saved' | 'conflict' | 'unavailable';
export function makeWorkspaceWriteGuard(readKey: (key:string)=>string|null, saveKey: (key:string,value:string)=>boolean) {
  const loaded = new Map<string,string|null>();
  const invalid = new Set<string>();
  return {
    read(key: string, validate?: (raw:string)=>boolean) {
      try {
        const raw = readKey(key);
        loaded.set(key,raw);
        if (raw !== null && validate) {
          try { if (!validate(raw)) invalid.add(key); else invalid.delete(key); }
          catch { invalid.add(key); }
        } else invalid.delete(key);
        return raw;
      } catch { invalid.add(key); return null; }
    },
    stale(key: string) {
      try { return loaded.has(key) && readKey(key) !== loaded.get(key); }
      catch { return false; }
    },
    write(key: string,value: string): LocalWriteResult {
      try {
        if (invalid.has(key) || !loaded.has(key)) return 'unavailable';
        const current=readKey(key);
        if (current !== loaded.get(key) && current !== value) return 'conflict';
        if (current !== value && !saveKey(key,value)) return 'unavailable';
        if (readKey(key) !== value) return 'conflict';
        loaded.set(key,value);
        return 'saved';
      } catch { return 'unavailable'; }
    },
  };
}

// Unlike editor hydration, a complete archive must not conflate a corrupt saved
// board with an unopened, intentionally empty board.
export function parseSavedBackupBoard(raw: string | null): unknown[] {
  if (raw === null) return [];
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value) || value.some(card=>!card||typeof card!=='object'||typeof card.id!=='string'||!card.id||
    typeof card.url!=='string'||!['image','video','site'].includes(card.kind)||
    ![card.gx,card.gy,card.gw,card.gh].every(Number.isFinite)||card.gw<=0||card.gh<=0))
    throw new Error('Unreadable saved board');
  return value;
}
