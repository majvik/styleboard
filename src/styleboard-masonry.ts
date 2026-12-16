// Styleboard geometry only. All lengths are in the 16-pixel world grid.
type Card = {
  id: string; gx: number; gy: number; gw: number; gh: number;
  natR?: number; natW?: number; natH?: number; kind?: string;
};
type GridPoint = { x: number; y: number };
export const STYLE_MIN_COLUMN = 8; // 128 world px even on a dense 1,920px board

function aspect(card: Card) {
  const ratio = card.natW && card.natH ? card.natW / card.natH : card.natR;
  if (ratio && Number.isFinite(ratio) && ratio > 0) return ratio;
  if (card.kind === 'site') return 4 / 3;
  return card.gw / card.gh;
}

function relocate<T extends Card>(card: T, gx: number, gy: number, gw: number, gh: number): T {
  return card.gx === gx && card.gy === gy && card.gw === gw && card.gh === gh
    ? card : { ...card, gx, gy, gw, gh };
}

/** Increase width and count independently of zoom, screen width or how many cards
 * happen to be mounted. Only make columns narrower if the actual stack overflows. */
export function styleboardMasonry<T extends Card>(cards: T[], width: number, height: number, gap: number): T[] | null {
  if (!cards.length) return cards;
  if (![width, height, gap].every(Number.isSafeInteger) || width < STYLE_MIN_COLUMN || height < 1 || gap < 0 ||
      new Set(cards.map(card => card.id)).size !== cards.length) return null;
  const desired = Math.max(STYLE_MIN_COLUMN, Math.round(Math.sqrt(width * 3.2)));
  const ratios = cards.map(aspect);
  if (ratios.some(value => !Number.isFinite(value) || value <= 0)) return null;
  // The final pass bounds thumbnail height for very tall captures, but never
  // discards one. The expanded view always uses the source aspect, not the crop.
  for (let candidate = desired; candidate >= STYLE_MIN_COLUMN - 1; --candidate) {
    const column = Math.max(candidate, STYLE_MIN_COLUMN);
    const count = Math.floor((width + gap) / (column + gap));
    if (count < 1) continue;
    const base = new Array<number>(Math.min(count, cards.length)).fill(0);
    const rows = Math.ceil(cards.length / count);
    const cap = candidate < STYLE_MIN_COLUMN ? Math.floor((height + gap) / rows) - gap : height;
    if (cap < 1) return null;
    const result: T[] = [];
    for (let i = 0; i < cards.length; i++) {
      let lane = 0;
      for (let j = 1; j < base.length; j++) if (base[j] < base[lane]) lane = j;
      const gh = Math.min(cap, Math.max(1, Math.round(column / ratios[i])));
      const y = base[lane];
      if (y + gh > height) break;
      result.push(relocate(cards[i], lane * (column + gap), y, column, gh));
      base[lane] += gh + gap;
    }
    if (result.length === cards.length) return result.every((tile, i) => tile === cards[i]) ? cards : result;
  }
  return null;
}

/** A drop over an existing card inserts at that card's position in the sequence;
 * blank space, paste and chooser append to the shortest column. */
export function insertStyleboard<T extends Card>(
  cards: T[], card: T, width: number, height: number, gap: number, drop?: GridPoint,
) {
  const index = drop ? cards.findIndex(c => drop.x >= c.gx && drop.x < c.gx + c.gw &&
    drop.y >= c.gy && drop.y < c.gy + c.gh) : -1;
  const next = cards.slice();
  next.splice(index < 0 ? cards.length : index, 0, card);
  return styleboardMasonry(next, width, height, gap);
}

type DetailView = {left: number; right: number; posterAspect?: number};

/** Widen by exactly one complete column. Prefer the next lane unless it
 * would move the camera more; fall back to the previous lane at the edge.
 * Pre-masonry/manual widths need not describe whole lanes; don't split them. */
function detailColumns<T extends Card>(cards: T[], target: T, width: number, gap: number, view?: DetailView) {
  const lane = target.gw;
  const stride = lane + gap;
  const span = 2 * lane + gap;
  const score = (x: number) => view
    ? Math.max(0, view.left - x) + Math.max(0, x + span - view.right) : 0;
  const candidates = [target.gx, target.gx - stride]
    .filter(x => x >= 0 && x + span <= width)
    .sort((a,b) => score(a)-score(b));
  for (const gx of candidates) {
    if (cards.every(card => !crossesColumns(card,gx,span,gap)
      || card.gw === lane && (card.gx === gx || card.gx === gx + stride))) return {gx, gw:span, lanes:[gx,gx+stride]};
  }
  const gx = target.gx;
  const whole = cards.every(card => !crossesColumns(card,gx,lane,gap) || card.gx === gx && card.gw === lane);
  return {gx, gw:lane, lanes:whole ? [gx] : []};
}

function crossesColumns(card: Card, x: number, w: number, gap: number) {
  return x < card.gx + card.gw + gap && card.gx < x + w + gap;
}

/** Display-only geometry. Preserve every unaffected lane and internal stack
 * gutter. A second reserved lane fills the gap left by the former grid cell,
 * rather than inheriting an equal but visibly misplaced global translation. */
export function expandStyleboard<T extends Card>(cards: T[], id: string | null, width: number, gap: number,
  view?: DetailView, kind?: string): T[] {
  const target = id && cards.find(c => c.id === id);
  if (!target) return cards;
  const {gx,gw,lanes} = detailColumns(cards, target, width, gap, view);
  // Real room for tall media. Guard pathological metadata before it creates a
  // million-pixel-plus DOM box; contain still shows the entire image in it.
  // An embedded site is a viewport with its own scroll, not a 4:3 image.
  const poster = view?.posterAspect;
  const ratio = poster && Number.isFinite(poster) && poster > 0 ? poster : aspect(target);
  const gh = (kind ?? target.kind) === 'site' && !poster
    ? Math.max(target.gh + gap, Math.round(target.gw * 1.08))
    : Math.max(target.gh + (gw === target.gw ? Math.max(1, gap) : 0), Math.min(65536, Math.round(gw / ratio)));
  const centerY = target.gy + target.gh / 2;
  // The aligned top cards go in the lower stack together. A shorter thumbnail
  // in the adjacent column must not unexpectedly shoot above the board.
  const isAbove = (card: T) => card.gy < target.gy && card.gy + card.gh / 2 < centerY;
  if (lanes.length) {
    const neighbours = cards.filter(c => c !== target && lanes.includes(c.gx));
    const origin = neighbours.filter(c => c.gx === target.gx);
    const hasAbove = origin.some(isAbove), hasBelow = origin.some(c => !isAbove(c));
    const gy = Math.max(0, !hasAbove ? target.gy : !hasBelow ? target.gy + target.gh - gh : Math.floor(centerY - gh / 2));
    const detail = relocate(target,gx,gy,gw,gh);
    const offsets = new Map<number,{up:number;down:number}>();
    for (const lane of lanes) {
      let earliestLower = Infinity, latestUpper = -Infinity;
      for (const card of neighbours) {
        if (card.gx !== lane) continue;
        if (isAbove(card)) latestUpper = Math.max(latestUpper,card.gy+card.gh);
        else earliestLower = Math.min(earliestLower,card.gy);
      }
      offsets.set(lane,{up:gy-gap-latestUpper,down:gy+gh+gap-earliestLower});
    }
    return cards.map(card => {
      if (card === target) return detail;
      const offsetsForLane = offsets.get(card.gx);
      if (!offsetsForLane) return card;
      return relocate(card,card.gx,card.gy+(isAbove(card) ? offsetsForLane.up : offsetsForLane.down),card.gw,card.gh);
    });
  }
  // Irregular legacy boxes can bridge multiple horizontal lanes. Keep their
  // collision-safe translation independent of the common masonry path.
  let upperBottom = -Infinity, lowerTop = Infinity;
  const affected = new Set<T>();
  const pendingColumns = [{gx, gw}];
  for (let lane = 0; lane < pendingColumns.length; lane++) {
    const column = pendingColumns[lane];
    for (const card of cards) {
      if (card === target || affected.has(card) || !crossesColumns(card,column.gx,column.gw,gap)) continue;
      affected.add(card);
      pendingColumns.push(card);
      if (lane !== 0) continue;
      if (isAbove(card)) upperBottom = Math.max(upperBottom, card.gy + card.gh);
      else lowerTop = Math.min(lowerTop, card.gy);
    }
  }
  // Anchor at the start/end of a lone bank instead of opening a void on the
  // empty side. Around two banks find the nearest balanced seam; keep the
  // original clicked card inside the enlarged detail even on uneven stacks.
  const preferred = (upperBottom + lowerTop - gh) / 2;
  const gy = Math.max(0, Math.floor(Number.isFinite(preferred)
    ? Math.max(target.gy + target.gh - gh, Math.min(target.gy, preferred))
    : Number.isFinite(upperBottom) ? target.gy + target.gh - gh : target.gy));
  const distance = Math.max(0, upperBottom + gap - gy, gy + gh + gap - lowerTop);
  const detail = relocate(target, gx, gy, gw, gh);
  return cards.map(card => card === target ? detail : affected.has(card)
    ? relocate(card, card.gx, card.gy + (isAbove(card) ? -distance : distance), card.gw, card.gh)
    : card);
}

type Frame = {x: number; y: number; width: number; height: number};
type Camera = {scale: number; tx: number; ty: number};
const TALL_RATIO = 2.4;
const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Leave stage context at its edges instead of zooming every detail to fill
 * the screen. A tall image stays wide enough to read; pan to see its end. */
export function styleboardDetailCamera(rect: Frame, anchor: Frame, frame: Frame, camera: Camera, maximum: number): Camera {
  const tall = rect.height > rect.width * TALL_RATIO;
  const scale = Math.min(maximum, frame.width * .78 / rect.width, tall ? Infinity : frame.height * .78 / rect.height,
    Math.max(camera.scale, Math.min(280, frame.width * .68) / rect.width));
  const w = rect.width * scale, h = rect.height * scale;
  const marginX = Math.min(16, (frame.width - w) / 2);
  const padY = Math.min(16, frame.height * .1);
  const marginY = Math.min(padY, Math.max(0, (frame.height - h) / 2));
  // Context stays pixel-stable while an already-visible detail expands at
  // the current zoom. If it clips, bring in only the clipped edge.
  const x = anchor.x * (camera.scale - scale) + rect.x * scale + camera.tx;
  const y = anchor.y * (camera.scale - scale) + rect.y * scale + camera.ty;
  return {
    scale,
    tx: limit(x, frame.x + marginX, frame.x + frame.width - w - marginX) - rect.x * scale,
    ty: (h > frame.height - 2 * padY ? frame.y + padY : limit(y, frame.y + marginY, frame.y + frame.height - h - marginY)) - rect.y * scale,
  };
}

/** Ordinary wheel and keyboard movement for details taller than the frame.
 * Pinch and space drag remain the ordinary unconstrained board navigation. */
export function scrollStyleboardDetail(rect: Frame, frame: Frame, camera: Camera, distance: number): number | undefined {
  const height = rect.height * camera.scale;
  const pad = Math.min(16, frame.height * .1);
  if (height <= frame.height - 2 * pad) return undefined;
  const top = frame.y + pad - rect.y * camera.scale;
  const bottom = top + frame.height - 2 * pad - height;
  return limit(camera.ty - distance, bottom, top);
}
