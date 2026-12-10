import { placeTile } from './placement';
import { CANVAS_RATIO, MAX_ARTBOARD_SIDE, canvasFromCloud, canvasToCloud, containingCanvas, fitsCanvas,
  mergeCanvasSizes, needsModernArtboard, proportionalSize, sameCanvasSize, validCanvasSize, type CanvasSize } from './editor-artboard';
import { createPortal } from 'react-dom';
import { frameBetweenChrome, placeCompactTileControls, type StageFrame } from './editor-overlays';
import { copyTileLink, copyTileMedia } from './media-clipboard';
import { hasTileGaps, sameTileGeometry, shuffleTilesByStrength } from './shuffle';
import { LARGE_MOODBOARD_THRESHOLD, layoutLargeMoodboard, reseedDenseMoodboard } from './mood-layout';
import { useVisibleTiles } from './useVisibleTiles';
import { ViewportOverview } from './ViewportOverview';
import { screenToWorld, worldToScreen, zoomAtScreenPoint } from './viewport-engine';
import { computeEdgeShift, computeResizeDraft, type Dir } from './resize';
import React, { useEffect, useRef, useState, useLayoutEffect } from "react";
import { remoteLoad, remotePoll, remoteSave, remoteSaveNow, remoteSetupStatus, uploadBlobToS3,
  type ArtboardDimensions, type RemoteSaveError, type RemoteSavedResult, type RemoteSaveOptions } from './remote';
import { BoardStorageDialog } from './BoardStorageDialog';
import { mergeBoardItems } from './collaboration';
import { approvedStyleboardMarkdown } from './design-export';
import { Check, ChevronDown, ClipboardPaste, Combine, Copy, Download, Hand, ImagePlus, Link2, Minus, Move, Plus, RotateCcw, Settings2, Shuffle, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Glass, Input, Modal, Progress, SegmentedControl, Spinner, Toolbar } from 'glisse';
/**
 * Website Styleboard — Local (React + TS + Tailwind)
 * - Two boards (Moodboard / Styleboard)
 * - URL input + add +
 * - Zoom +/- (buttons + kbd), Ctrl/Cmd + wheel (cursor-centered)
 * - Space + drag panning (Miro-like)
 * - 16px grid, ordered auto-placement (not random)
 * - Items: image, video, site(iframe exact 1440x1080)
 * - Per-item HUD: copy, Approve (prominent), Delete
 * - Preloader
 * - localStorage per board
 */

const BOARD_KEYS = ["moodboard", "styleboard"] as const;
type BoardKey = typeof BOARD_KEYS[number];
type ItemKind = "image" | "video" | "site";

const CONTROL_ICONS = {
  check: Check, chevronDown: ChevronDown, clipboard: ClipboardPaste,
  combine: Combine, copy: Copy, download: Download, image: ImagePlus,
  link: Link2, minus: Minus, move: Move, plus: Plus, reset: RotateCcw, settings: Settings2,
  shuffle: Shuffle, trash: Trash2, x: X, zoomIn: ZoomIn, zoomOut: ZoomOut,
} as const;

function StyleboardIcon({ name }: { name: keyof typeof CONTROL_ICONS }) {
  const Icon = CONTROL_ICONS[name];
  return <Icon className="sb-control-icon" size={16} strokeWidth={1} absoluteStrokeWidth aria-hidden="true" />;
}

// NEW: натуральные размеры для точного аспекта (используются в moodboard)
interface SBItem {
  id: string;
  url: string;
  kind: ItemKind;
  gx: number;
  gy: number;
  gw: number;
  gh: number;
  approved: boolean;
  mediaView?: { zoom: number; x: number; y: number };
  natW?: number;       // пиксельная ширина исходного изображения
  natH?: number;       // пиксельная высота исходного изображения
  natR?: number;       // нат. аспект = natW / natH (кэш)
  board?: BoardKey;    // опционально для дебага и будущих миграций
}

const GRID = 16;
const GUTTER = 1; // 1 клетка (16px) вокруг каждого материала
const DEBUG = true;
const TILE_W = 45;        // 720px
const TILE_H = 30;        // 480px
const TILE_IFRAME_W = 90; // 1440/16
const TILE_IFRAME_H = 68; // ~1088/16 ~ 68 (render exact 1080px)

const CANVAS_W = 12000;
const CANVAS_H = 12000;
const WORLD_COLS = Math.floor(CANVAS_W / GRID);
const WORLD_ROWS = Math.floor(CANVAS_H / GRID);

// ——— Moodboard config ———
const HD = { BASE_W: 1920, BASE_H: 1080, MIN_SIDE: 480, MAX_SIDE: 1920 };
const MOOD_ASPECTS = [1, 4/3, 3/4, 16/9, 9/16, 3/2, 2/3];

// ——— Moodboard aspect bounds ———
const R_MIN = 9 / 16;  // 0.5625   (не уже чем 9:16)
const R_MAX = 16 / 9;  // 1.7777…  (не шире чем 16:9)

// NEW: расширенный набор аспектов и утилиты для пачек/шахматности
const MOOD_ASPECTS_EXT = [
  1, 4/3, 3/4, 16/9, 9/16, 3/2, 2/3, 5/4, 4/5, 7/5, 5/7
].map(r => clamp(r, R_MIN, R_MAX));

// слегка «вкуснее» распределение размеров строк: короткая/высокая
function pickRowHeight(baseMin:number, baseMax:number, rowIndex:number){
  // чётные строки — «короче», нечётные — «выше», чтобы получалась «стяжка» как в Picasa
  const shortMin = Math.max(baseMin, Math.floor((baseMin*1.0)));
  const shortMax = Math.max(shortMin, Math.floor((baseMax*0.78)));
  const tallMin  = Math.max(baseMin, Math.floor((baseMin*1.1)));
  const tallMax  = Math.min(baseMax, Math.floor((baseMax*1.15)));
  const [lo, hi] = (rowIndex % 2 === 0) ? [shortMin, shortMax] : [tallMin, tallMax];
  return randInt(lo, hi);
}

// NEW: «фаза» ослабления аспектов, чтобы гарантированно заполнить строку/артборд
const RATIO_EPS_BASE = 0.00;   // старт: строго натуральные аспекты
const RATIO_EPS_STEP = 0.03;   // шаг расширения допусков (±3%)
const RATIO_EPS_MAX  = 0.10;   // максимум ±10% от натурального аспекта

// Небольшое «прилипание» к колонкам между соседними строками (чем больше — тем сильней)
const COLUMN_BIAS = 0.35;      // 0..1 (0 — нет, 1 — максимум) — низкий приоритет, как просили

// 480..1920 → в клетках 16px
const MIN_SIDE_CELLS = Math.floor(HD.MIN_SIDE / GRID); // 30
const MAX_SIDE_CELLS_MOOD = Math.floor(HD.MAX_SIDE / GRID); // 120

const MIN_ARTBOARD_SIDE = 1_000;
type BoardSnapshot = { items: SBItem[]; canvas: CanvasSize };

function loadCanvasSize(board: BoardKey, fallback: CanvasSize): CanvasSize {
  try {
    const saved = JSON.parse(localStorage.getItem('sb:canvas:' + board) || 'null');
    if (saved && !saved.version) {
      const wasDefault = board === 'moodboard'
        ? saved.w === 1920 && saved.h === 1080
        : saved.w === saved.h && (saved.w === 2048 || saved.w === 12000);
      if (wasDefault) return fallback;
    }
    const minimum = board === 'styleboard' ? 1920 : MIN_ARTBOARD_SIDE;
    if (saved && [saved.w, saved.h].every(value => Number.isSafeInteger(value) && value >= minimum)) {
      const ratio = CANVAS_RATIO[board];
      const enclosingUnits = Math.ceil(Math.max(saved.w / ratio.w, saved.h / ratio.h));
      const maxUnits = Math.floor(MAX_ARTBOARD_SIDE / Math.max(ratio.w, ratio.h));
      return proportionalSize(board, Math.min(enclosingUnits, maxUnits));
    }
  } catch { /* Use the default size if local settings are unavailable. */ }
  return fallback;
}

function randInt(min:number, max:number){ return Math.floor(Math.random()*(max-min+1))+min; }
function randChoice<T>(arr:T[]){ return arr[Math.floor(Math.random()*arr.length)]; }
function shuffleInPlace<T>(a:T[]){ for(let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; }

// NEW: извлечение натуральных размеров из Blob (используйте при добавлении изображений)
async function readImageBlobSize(blob: Blob): Promise<{w:number; h:number}> {
  try {
    // createImageBitmap быстрее и без CORS-плясок
    const bmp = await createImageBitmap(blob);
    const w = bmp.width, h = bmp.height;
    bmp.close?.();
    if (w > 0 && h > 0) return { w, h };
  } catch {}
  // Fallback через <img>
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { 
      const w = img.naturalWidth, h = img.naturalHeight;
      URL.revokeObjectURL(url);
      if (w>0 && h>0) resolve({w,h}); else reject(new Error('bad image'));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load error')); };
    img.src = url;
  });
}

// NEW: применяем к только что созданному элементу (не блокирует UI)
function assignNatSizeToItem(item: SBItem, blob: Blob, onReady?: ()=>void) {
  readImageBlobSize(blob).then(({w,h})=>{
    item.natW = w; item.natH = h; item.natR = (w > 0 && h > 0) ? (w/h) : undefined;
    onReady?.();
    // Ре-лейаут будет вызван из компонента при необходимости
  }).catch(()=>{ /* тихо игнорируем */ });
}

// --- sizes & grid ---
const MAX_SIDE = 1440;           // px
const MAX_SIDE_CELLS = Math.floor(MAX_SIDE / GRID); // 90

function nearestGrid(px: number) {
  return Math.max(1, Math.round(px / GRID));
}
function capToMaxSide(w:number, h:number, maxSide=MAX_SIDE) {
  const m = Math.max(w, h);
  if (m <= maxSide) return { w, h };
  const s = maxSide / m;
  return { w: Math.round(w*s), h: Math.round(h*s) };
}

// --- helpers to keep aspect in cells (<= 1440 px, snap to 16px) ---
function cellsFromPxNoCrop(pxW:number, pxH:number) {
  const { w, h } = capToMaxSide(pxW, pxH); // сохраняет пропорции, режет только длинную сторону до 1440px
  const gw = Math.min(MAX_SIDE_CELLS, Math.ceil(w / GRID));
  const gh = Math.min(MAX_SIDE_CELLS, Math.ceil(h / GRID));
  return { gw, gh };
}

// --- media probing ---
const FALLBACK_IMG = { w: 720, h: 480 };
const FALLBACK_VID = { w: 720, h: 480 };

function probeImage(url: string): Promise<{w:number;h:number}> {
  return new Promise(res => {
    const im = new Image();
    im.onload = () => res({ w: im.naturalWidth || FALLBACK_IMG.w, h: im.naturalHeight || FALLBACK_IMG.h });
    im.onerror = () => res(FALLBACK_IMG);
    im.src = url;
  });
}
function probeVideo(url: string): Promise<{w:number;h:number}> {
  return new Promise(res => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { res({ w: v.videoWidth || FALLBACK_VID.w, h: v.videoHeight || FALLBACK_VID.h }); v.remove(); };
    v.onerror = () => { res(FALLBACK_VID); v.remove(); };
    v.src = url;
  });
}

// Минимальные логи
const LOG = {
  placement: true,     // одна строка на добавление
  itemsTable: false,   // сводная таблица всех айтемов
  tileRender: false,   // логи внутри Tile (по умолчанию выкл)
  conflicts: false,    // логи конфликтов в canPlace
} as const;

function uid() { return Math.random().toString(36).slice(2, 9); }

function isHostedVideoPage(value: string) {
  try {
    const host = new URL(value).hostname.replace(/^(www|m)\./, '');
    return ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com'].includes(host);
  } catch {
    return false;
  }
}

function effectiveMediaKind(item: SBItem): ItemKind {
  return item.kind === 'video' && isHostedVideoPage(item.url) ? 'site' : item.kind;
}

function siteFrameUrl(value: string) {
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/^(www|m)\./, '');
    const id = host === 'youtu.be' ? url.pathname.split('/')[1]
      : host === 'youtube.com' || host === 'youtube-nocookie.com'
        ? url.searchParams.get('v') ?? url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1]
        : undefined;
    if (id && /^[\w-]{11}$/.test(id)) {
      return `https://www.youtube-nocookie.com/embed/${id}?autoplay=0&controls=0`;
    }
  } catch {
    return value;
  }
  return value;
}

function detectKind(url: string): ItemKind {
  const u = url.split('?')[0].toLowerCase();
  if (u.startsWith('data:image/')) return 'image';
  if (u.startsWith('data:video/')) return 'video';
  if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(u)) return "image";
  if (/\.(mp4|webm|ogg|ogv|mov)(?:$|[?#])/.test(url.toLowerCase())) return "video";
  return "site";
}

// idb:// helpers
const IDB_URL_PREFIX = 'idb://';
const isIdbUrl = (u: string) => u.startsWith(IDB_URL_PREFIX);
const idFromIdbUrl = (u: string) => u.slice(IDB_URL_PREFIX.length);
// permissions + validation
async function ensureClipboardReadPermission(): Promise<void> {
  try {
    // @ts-ignore
    if (navigator.permissions?.query) {
      // @ts-ignore
      const st = await navigator.permissions.query({ name: 'clipboard-read' });
      if (st.state === 'denied') throw new Error('denied');
    }
  } catch {}
}


// строгая проверка доступности URL
function validateImageUrl(url: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const im = new Image();
    im.onload = () => resolve(true);
    im.onerror = () => resolve(false);
    im.src = url;
  });
}
function validateVideoUrl(url: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { v.remove(); resolve(true); };
    v.onerror = () => { v.remove(); resolve(false); };
    v.src = url;
  });
}
async function validateUrl(u: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(u)) return false;
  const kind = detectKind(u);
  // Video URLs are references only: do not probe or embed their media payload.
  if (kind === 'video') return true;
  if (kind === 'image') return validateImageUrl(u);
  return true; // сайт: проверим формат, доступность до загрузки не проверяем
}

function round2(n:number){ return Math.round(n*100)/100 }

function loadBoard(key: BoardKey): SBItem[] {
  try {
    const raw = localStorage.getItem(`styleboard:${key}`);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveBoard(key: BoardKey, items: SBItem[]) {
  try { localStorage.setItem(`styleboard:${key}`, JSON.stringify(items)); } catch {}
}

// Only viewport bounds expand to show saved placements. Loading should never edit
// tile coordinates to match a local artboard preference or trigger a cloud overwrite.
function getBoardViewportBounds(items: readonly SBItem[], canvas: CanvasSize) {
  let left = 0, top = 0, right = canvas.w, bottom = canvas.h;
  for (const { gx, gy, gw, gh } of items) {
    const x = gx * GRID, y = gy * GRID, w = gw * GRID, h = gh * GRID;
    if (![x, y, w, h, x + w, y + h].every(Number.isFinite) || w <= 0 || h <= 0) continue;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + w);
    bottom = Math.max(bottom, y + h);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

// The resize solver assumes every input tile is inside a finite integer grid.
// Honor valid legacy extents without changing the saved artboard preference.
function editableResizeBounds(items: readonly Pick<SBItem, 'gx' | 'gy' | 'gw' | 'gh'>[],
  W: number, H: number, board: BoardKey = 'styleboard') {
  const maxColumns = Math.floor(MAX_ARTBOARD_SIDE / GRID);
  const maxRows = board === 'moodboard' ? Math.floor(maxColumns * 9 / 16) : maxColumns;
  let columns = W, rows = H;
  for (const { gx, gy, gw, gh } of items) {
    if (![gx, gy, gw, gh].every(Number.isSafeInteger) || gx < 0 || gy < 0 || gw < 1 || gh < 1
      || gx + gw > maxColumns || gy + gh > maxRows) return null;
    columns = Math.max(columns, gx + gw);
    rows = Math.max(rows, gy + gh);
  }
  return { columns, rows };
}

type BoardCamera = { scale: number; tx: number; ty: number };
type StagePoint = { x: number; y: number };
const TILE_HUD_INSET = 9;
const TILE_HUD_BUTTON = 32;
const TILE_HUD_GAP = 6;
const TILE_RESIZE_MIN_SIDE = 40;

function tileHudFits(width: number, height: number, border: number) {
  // Opposite bottom groups contain two and three buttons. A 1px world border
  // is scaled with the tile, while the HUD and its insets stay in screen pixels.
  const rowWidth = 5 * TILE_HUD_BUTTON + 3 * TILE_HUD_GAP;
  const rowsHeight = 2 * TILE_HUD_BUTTON;
  const padding = 2 * (TILE_HUD_INSET + border);
  return width >= rowWidth + padding && height >= rowsHeight + padding;
}


const MIN_CAMERA_SCALE = 0.00001;
const MAX_CAMERA_SCALE = 3;
function stagePoint(clientX: number, clientY: number, rect: Pick<DOMRect, 'left' | 'top'>): StagePoint {
  return { x: clientX - rect.left, y: clientY - rect.top };
}
function itemWorldRect(item: SBItem) {
  return { x: item.gx * GRID, y: item.gy * GRID, width: item.gw * GRID, height: item.gh * GRID };
}

type StageResize = {
  kind: 'resize'; pointer: number; id: string; start: StagePoint; unit: number;
  horizontal?: 'left' | 'right'; vertical?: 'up' | 'down'; dx: number; dy: number;
  appliedX: number; appliedY: number;
  board: BoardKey; base: SBItem[]; draft: SBItem[]; columns: number; rows: number;
  frame: number | null; latest: StagePoint | null;
};
type StageEdit = StageResize
  | { kind: 'swap'; pointer: number; id: string; start: StagePoint;
    dragging: boolean; fromButton: boolean; onMode: (moving: boolean) => void };
type StageTouch =
  | { kind: 'pan'; start: StagePoint; camera: BoardCamera }
  | { kind: 'pinch'; world: StagePoint; distance: number; camera: BoardCamera };

function canPlaceRect(gx:number, gy:number, gw:number, gh:number, items:SBItem[], W:number, H:number) {
  // границы полотна
  if (gx < 0 || gy < 0) return false;
  if (gx + gw > W || gy + gh > H) return false;

  // прямоугольные пересечения с учётом GUTTER
  const me = {
    x1: gx - GUTTER, y1: gy - GUTTER,
    x2: gx + gw + GUTTER - 1, y2: gy + gh + GUTTER - 1
  };
  for (const it of items) {
    const o = {
      x1: it.gx - GUTTER, y1: it.gy - GUTTER,
      x2: it.gx + it.gw + GUTTER - 1, y2: it.gy + it.gh + GUTTER - 1
    };
    // пересечение?
    if (!(me.x2 < o.x1 || o.x2 < me.x1 || me.y2 < o.y1 || o.y2 < me.y1)) {
      return false;
    }
  }
  return true;
}

function canPlaceWithStdGutter(
  gx:number, gy:number, gw:number, gh:number,
  others: SBItem[], W:number, H:number
){
  if (gx < 0 || gy < 0 || gx + gw > W || gy + gh > H) return false;
  return others.every(it =>
    gx + gw <= it.gx - GUTTER || gx >= it.gx + it.gw + GUTTER ||
    gy + gh <= it.gy - GUTTER || gy >= it.gy + it.gh + GUTTER
  );
}

function getBBoxTight(items: SBItem[]) {
  if (!items.length) return null as any;
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for (const it of items) {
    const x1 = it.gx;
    const y1 = it.gy;
    const x2 = it.gx + it.gw - 1;
    const y2 = it.gy + it.gh - 1;
    if (x1<minX) minX=x1;
    if (y1<minY) minY=y1;
    if (x2>maxX) maxX=x2;
    if (y2>maxY) maxY=y2;
  }
  return { minX, minY, maxX, maxY };
}

function getBBox(items: SBItem[]) {
  if (!items.length) return null as null | {minX:number,minY:number,maxX:number,maxY:number};
  let minX=Infinity,minY=Infinity,maxX=-Infinity,maxY=-Infinity;
  for (const it of items) {
    const x1 = it.gx - GUTTER;
    const y1 = it.gy - GUTTER;
    const x2 = it.gx + it.gw + GUTTER - 1;
    const y2 = it.gy + it.gh + GUTTER - 1;
    if (x1<minX) minX=x1;
    if (y1<minY) minY=y1;
    if (x2>maxX) maxX=x2;
    if (y2>maxY) maxY=y2;
  }
  return { minX, minY, maxX, maxY };
}

function spawnFor(gw:number, gh:number, W:number, H:number) {
  const cx = Math.floor(W / 2) - Math.floor(gw/2);
  const cy = Math.floor(H / 2) - Math.floor(gh/2);
  return { gx: cx, gy: cy };
}

// --- utils ---
function clamp(v:number, lo:number, hi:number){ return Math.max(lo, Math.min(hi, v)); }

// --- только для site ---
function getSiteItems(items: SBItem[]) { return items.filter(i => i.kind === 'site'); }

function getNextSiteRingSide(items: SBItem[]) {
  const n = getSiteItems(items).length;
  if (n === 0) return { ring: 0, side: -1 as -1 | 0 | 1 | 2 | 3 }; // первый — в центр
  const k = n - 1;
  return { ring: Math.floor(k / 4), side: (k % 4) as 0 | 1 | 2 | 3 }; // 0:R 1:D 2:L 3:U
}

// БАЗОВЫЕ координаты стороны: строго с зазором 1 клетка (2*GUTTER в сумме двух footprint'ов)
function sideOffsetCoords(
  origin: { gx:number; gy:number; gw:number; gh:number },
  gw:number, gh:number,
  ring:number, side:0|1|2|3
) {
  const XMIN=0, YMIN=0, XMAX=WORLD_COLS - gw, YMAX=WORLD_ROWS - gh;

  // шаг кольца от размера ПЕРВОГО site
  const stepX = origin.gw + 2*GUTTER;
  const stepY = origin.gh + 2*GUTTER;

  // важно: используем ±(2*GUTTER), а не "+GUTTER (+1)"
  const baseRightX = origin.gx + origin.gw + 2*GUTTER + ring * stepX;
  const baseDownY  = origin.gy + origin.gh + 2*GUTTER + ring * stepY;
  const baseLeftX  = origin.gx - gw - 2*GUTTER - ring * stepX;
  const baseUpY    = origin.gy - gh - 2*GUTTER - ring * stepY;

  let x=origin.gx, y=origin.gy;
  if (side===0) { x = baseRightX; y = origin.gy; }         // RIGHT
  else if (side===1) { y = baseDownY;  x = origin.gx; }    // DOWN
  else if (side===2) { x = baseLeftX;  y = origin.gy; }    // LEFT
  else {                y = baseUpY;    x = origin.gx; }    // UP

  return { gx: clamp(x, XMIN, XMAX), gy: clamp(y, YMIN, YMAX) };
}

// компактный центр-наружу по 1D (0, +1, −1, +2, −2) для МАЛЕНЬКОЙ компенсации
function* centerOut1D(anchor:number, lo:number, hi:number){
  let step = 0;
  while (true){
    const a = anchor + step;
    if (a >= lo && a <= hi) yield a;
    if (step !== 0) {
      const b = anchor - step;
      if (b >= lo && b <= hi) yield b;
    }
    step++;
    if (anchor - step < lo && anchor + step > hi) break;
  }
}

// === IndexedDB for media blobs ===
const IDB_NAME = 'styleboard';
const IDB_STORE = 'media';
// было: 1
const IDB_VERSION = 2; // ← чтобы не «даунгрейдить» существующую БД
type SBMediaRow = { id: string; blob: Blob; mime: string; createdAt: number };

// helper для полного удаления БД (используем при ?sb=clear)
function idbDrop(): Promise<void> {
  return new Promise((resolve) => {
    const del = indexedDB.deleteDatabase(IDB_NAME);
    del.onsuccess = () => resolve();
    del.onerror = () => resolve(); // игнорируем сбой — нам важна идемпотентность
    del.onblocked = () => resolve();
  });
}

function idbOpen(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'id' });
      }
    };

    req.onsuccess = () => resolve(req.result);

    // NEW: аккуратно обрабатываем «даунгрейд» — открываем без указания версии
    req.onerror = () => {
      const err = req.error;
      if (err && (err as any).name === 'VersionError') {
        const req2 = indexedDB.open(IDB_NAME); // откроет текущую (старшую) версию БД
        req2.onsuccess = () => resolve(req2.result);
        req2.onerror = () => reject(req2.error);
        return;
      }
      reject(err);
    };
  });
}

async function idbPutBlob(blob: Blob): Promise<string> {
  const db = await idbOpen();
  const id = Math.random().toString(36).slice(2, 10);
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    const store = tx.objectStore(IDB_STORE);
    const row: SBMediaRow = { id, blob, mime: blob.type || 'application/octet-stream', createdAt: Date.now() };
    store.put(row);
  });
  db.close();
  return id;
}

async function idbGetBlob(id: string): Promise<Blob | null> {
  const db = await idbOpen();
  const blob = await new Promise<Blob | null>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    tx.onerror = () => reject(tx.error);
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result ? (req.result as SBMediaRow).blob : null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return blob;
}

// === fast occupancy: grid + prefix sums (O(1) проверка прямоугольника) ===

type OccPS = { grid: Uint8Array; ps: Uint32Array };

function buildOccPS(items: SBItem[], W:number, H:number): OccPS {
  const grid = new Uint8Array(W * H);

  for (const it of items) {
    const minX = Math.max(0, it.gx - GUTTER);
    const maxX = Math.min(W - 1, it.gx + it.gw + GUTTER - 1);
    const minY = Math.max(0, it.gy - GUTTER);
    const maxY = Math.min(H - 1, it.gy + it.gh + GUTTER - 1);
    for (let y = minY; y <= maxY; y++) {
      const rowStart = y * W + minX;
      const rowEnd   = y * W + maxX + 1;
      grid.fill(1, rowStart, rowEnd);
    }
  }

  // 2D prefix sums
  const ps = new Uint32Array((W + 1) * (H + 1));
  for (let y = 1; y <= H; y++) {
    let rowSum = 0;
    for (let x = 1; x <= W; x++) {
      rowSum += grid[(y - 1) * W + (x - 1)];
      ps[y * (W + 1) + x] = ps[(y - 1) * (W + 1) + x] + rowSum;
    }
  }
  return { grid, ps };
}

// === exact occupancy (без GUTTER) для moodboard-проверок ===
function hasOverlapExact(items: SBItem[]): boolean {
  // Rectangle sweep: validation cost follows the number of items and actual
  // x-overlaps, rather than allocating/scanning a W×H occupancy canvas.
  const sorted = items.map(it => ({ x1: it.gx, x2: it.gx + it.gw, y1: it.gy, y2: it.gy + it.gh }))
    .sort((a, b) => a.x1 - b.x1 || a.y1 - b.y1);
  const active: typeof sorted = [];
  for (const rect of sorted) {
    let write = 0;
    for (const other of active) {
      if (other.x2 > rect.x1) {
        if (other.y1 < rect.y2 && rect.y1 < other.y2) return true;
        active[write++] = other;
      }
    }
    active.length = write;
    active.push(rect);
  }
  return false;
}

function rectHasOcc(ps: Uint32Array, x1: number, y1: number, x2: number, y2: number, W: number) {
  const S = W + 1;
  const A = ps[y1 * S + x1];
  const B = ps[y1 * S + (x2 + 1)];
  const C = ps[(y2 + 1) * S + x1];
  const D = ps[(y2 + 1) * S + (x2 + 1)];
  return (D - B - C + A) > 0;
}

function canPlacePS(gx:number, gy:number, gw:number, gh:number, ps: Uint32Array, W:number, H:number) {
  if (gx < 0 || gy < 0) return false;
  if (gx + gw > W || gy + gh > H) return false;
  return !rectHasOcc(ps, gx, gy, gx + gw - 1, gy + gh - 1, W);
}

// 2) Быстрая проверка "можно ли поставить сюда"
function canPlaceFast(gx:number, gy:number, gw:number, gh:number, occ:Set<string>) {
  // в пределах мира (без учета собственного GUTTER — он уже включен в occ соседей)
  if (gx < 0 || gy < 0) return false;
  if (gx + gw > WORLD_COLS || gy + gh > WORLD_ROWS) return false;

  // клетки прямоугольника кандидата
  for (let y = 0; y < gh; y++) {
    const yy = gy + y;
        for (let x = 0; x < gw; x++) {
      const xx = gx + x;
      if (occ.has(`${xx},${yy}`)) return false;
    }
  }
  return true;
}

// граница вокруг каждого айтема (кольцо шириной 1 клетка, с учётом GUTTER)
function buildFrontierFromItems(items: SBItem[], grid: Uint8Array, W:number, H:number) {
  const f = new Set<string>();
  for (const it of items) {
    const minX = Math.max(0, it.gx - GUTTER);
    const maxX = Math.min(W - 1, it.gx + it.gw + GUTTER - 1);
    const minY = Math.max(0, it.gy - GUTTER);
    const maxY = Math.min(H - 1, it.gy + it.gh + GUTTER - 1);

    const yTop = minY - 1, yBot = maxY + 1, xLeft = minX - 1, xRight = maxX + 1;

    if (yTop >= 0) for (let x = minX; x <= maxX; x++) if (grid[yTop * W + x] === 0) f.add(`${x},${yTop}`);
    if (yBot <  H) for (let x = minX; x <= maxX; x++) if (grid[yBot * W + x] === 0) f.add(`${x},${yBot}`);
    if (xLeft >= 0) for (let y = minY; y <= maxY; y++) if (grid[y * W + xLeft] === 0) f.add(`${xLeft},${y}`);
    if (xRight <  W) for (let y = minY; y <= maxY; y++) if (grid[y * W + xRight] === 0) f.add(`${xRight},${y}`);
  }
  return f;
}

// Быстрый подсчёт касания рёбер (нужен порог >=2, >=1)
function edgeTouchSum(gx:number, gy:number, gw:number, gh:number, grid: Uint8Array, W:number, H:number) {
  let s = 0;
  for (let x=gx; x<gx+gw; x++) {
    if (gy-1>=0 && grid[(gy-1)*W + x]) s++;         // top
    if (gy+gh<H && grid[(gy+gh)*W + x]) s++;        // bottom
  }
  for (let y=gy; y<gy+gh; y++) {
    if (gx-1>=0 && grid[y*W + (gx-1)]) s++;         // left
    if (gx+gw<W && grid[y*W + (gx+gw)]) s++;        // right
  }
  return s;
}

// подсчёт «прижима» по рёбрам (используем grid — быстро)
function edgeTouchScore(gx:number, gy:number, gw:number, gh:number, grid: Uint8Array, anchor: SBItem, W:number, H:number) {
  let top=0,bottom=0,left=0,right=0;

  for (let x = gx; x < gx + gw; x++) {
    if (gy - 1 >= 0 && grid[(gy - 1) * W + x]) top++;
    if (gy + gh <  H && grid[(gy + gh) * W + x]) bottom++;
  }
  for (let y = gy; y < gy + gh; y++) {
    if (gx - 1 >= 0 && grid[y * W + (gx - 1)]) left++;
    if (gx + gw <  W && grid[y * W + (gx + gw)]) right++;
  }

  const bySide = [right, bottom, left, top]; // R,D,L,U
  const sum = top + bottom + left + right;
  const cornerBonus =
    (bySide[0] && bySide[3]) || (bySide[0] && bySide[1]) ||
    (bySide[2] && bySide[3]) || (bySide[2] && bySide[1]) ? 1000 : 0;

  const ax = anchor.gx + anchor.gw/2, ay = anchor.gy + anchor.gh/2;
  const cx = gx + gw/2,               cy = gy + gh/2;
  const dist = Math.abs(cx - ax) + Math.abs(cy - ay);
  const sideIdx = sideIndexRDLU(anchor, gx, gy, gw, gh); // твоя функция

  return sum * 100000 + cornerBonus - dist * 10 - sideIdx;
}

// сколько я «касаюсь» существующих по рёбрам (учитываем R,D,L,U в таком порядке)
function edgeTouchCount(gx:number, gy:number, gw:number, gh:number, occ:Set<string>) {
  let top=0,bottom=0,left=0,right=0;
  for (let x=gx; x<gx+gw; x++) {
    if (occ.has(`${x},${gy-1}`)) top++;
    if (occ.has(`${x},${gy+gh}`)) bottom++;
  }
  for (let y=gy; y<gy+gh; y++) {
    if (occ.has(`${gx-1},${y}`)) left++;
    if (occ.has(`${gx+gw},${y}`)) right++;
  }
  const bySide = [right, bottom, left, top]; // R, D, L, U
  const sum = top + bottom + left + right;
  return { sum, bySide };
}

// куда лежит кандидат относительно якоря — для R→D→L→U tie-break'а
function sideIndexRDLU(anchor: SBItem, gx:number, gy:number, gw:number, gh:number) {
  const ax = anchor.gx + anchor.gw/2, ay = anchor.gy + anchor.gh/2;
  const cx = gx + gw/2,            cy = gy + gh/2;
  const dx = cx - ax,               dy = cy - ay;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? 0 : 2; // R/L
  return dy >= 0 ? 1 : 3; // D/U
}

// 3) Жёсткая R → D → L → U раскладка для site, с углами и ограничением количества колец
function findPlacementSiteRDLUStrict(items: SBItem[], gw: number, gh: number, W:number, H:number) {
  // первый site — в центр
  const anchor = items.find(i => i.kind === 'site') ?? null;
  if (!anchor) return spawnFor(gw, gh, W, H);

  const { ps } = buildOccPS(items, W, H);

  const XMAX = W - gw;
  const YMAX = H - gh;

  // шаг кольца — от РАЗМЕРА site-тайла (фикс: 90x68) + двойной GUTTER
  const stepX = anchor.gw + 2 * GUTTER;
  const stepY = anchor.gh + 2 * GUTTER;

  // максимальный номер кольца, который ещё может попадать в границы мира
  const rRightMax = Math.floor((XMAX - (anchor.gx + anchor.gw + 2*GUTTER)) / stepX);
  const rLeftMax  = Math.floor((anchor.gx - gw - 2*GUTTER) / stepX);
  const rDownMax  = Math.floor((YMAX - (anchor.gy + anchor.gh + 2*GUTTER)) / stepY);
  const rUpMax    = Math.floor((anchor.gy - gh - 2*GUTTER) / stepY);
  const RMAX = Math.max(rRightMax, rLeftMax, rDownMax, rUpMax);

  if (RMAX < 0) return null; // совсем некуда

  // перечисляем координаты в строгом порядке R → D → L → U,
  // на каждой стороне — топ-даун/лево-направо, + добавляем 4 угла
  for (let r = 0; r <= RMAX; r++) {
    const xR = anchor.gx + anchor.gw + 2*GUTTER + r*stepX;
    const yD = anchor.gy + anchor.gh + 2*GUTTER + r*stepY;
    const xL = anchor.gx - gw - 2*GUTTER - r*stepX;
    const yU = anchor.gy - gh - 2*GUTTER - r*stepY;

    // RIGHT: фикс x, y: top -> bottom
    if (xR >= 0 && xR <= XMAX) {
      for (let k = -r; k <= r; k++) {
        const y = anchor.gy + k*stepY;
        if (y < 0 || y > YMAX) continue;
        if (canPlacePS(xR, y, gw, gh, ps, W, H)) return { gx: xR, gy: y };
      }
      // угол TR (вне полосы [-r..r], закрывает "дырку")
      if (yU >= 0 && yU <= YMAX && canPlacePS(xR, yU, gw, gh, ps, W, H)) return { gx: xR, gy: yU };
    }

    // DOWN: фикс y, x: left -> right
    if (yD >= 0 && yD <= YMAX) {
      for (let k = -r; k <= r; k++) {
        const x = anchor.gx + k*stepX;
        if (x < 0 || x > XMAX) continue;
        if (canPlacePS(x, yD, gw, gh, ps, W, H)) return { gx: x, gy: yD };
      }
      // угол BR
      if (xR >= 0 && xR <= XMAX && canPlacePS(xR, yD, gw, gh, ps, W, H)) return { gx: xR, gy: yD };
    }

    // LEFT: фикс x, y: top -> bottom
    if (xL >= 0 && xL <= XMAX) {
      for (let k = -r; k <= r; k++) {
        const y = anchor.gy + k*stepY;
        if (y < 0 || y > YMAX) continue;
        if (canPlacePS(xL, y, gw, gh, ps, W, H)) return { gx: xL, gy: y };
      }
      // угол BL
      if (yD >= 0 && yD <= YMAX && canPlacePS(xL, yD, gw, gh, ps, W, H)) return { gx: xL, gy: yD };
    }

    // UP: фикс y, x: left -> right
    if (yU >= 0 && yU <= YMAX) {
      for (let k = -r; k <= r; k++) {
        const x = anchor.gx + k*stepX;
        if (x < 0 || x > XMAX) continue;
        if (canPlacePS(x, yU, gw, gh, ps, W, H)) return { gx: x, gy: yU };
      }
      // угол TL
      if (xL >= 0 && xL <= XMAX && canPlacePS(xL, yU, gw, gh, ps, W, H)) return { gx: xL, gy: yU };
    }
  }

  // нет места на всём холсте
  return null;
}

// Змейка: центр-наружу по X (колонки), в колонке — центр-наружу по Y
function findPlacementPacked(items: SBItem[], gw: number, gh: number, W:number, H:number) {
  if (!items.length) return spawnFor(gw, gh, W, H);

  const { grid, ps } = buildOccPS(items, W, H);
  const frontier = buildFrontierFromItems(items, grid, W, H);
  const anchor = items[items.length - 1];

  const candidates = new Set<string>();

  // генерим узкий набор top-left, «прижатых» к занятым
  for (const key of frontier) {
    const [fx, fy] = key.split(',').map(Number);

    const leftOcc  = (fx - 1 >= 0) && grid[fy * W + (fx - 1)] === 1;
    const rightOcc = (fx + 1 <  W) && grid[fy * W + (fx + 1)] === 1;
    const upOcc    = (fy - 1 >= 0) && grid[(fy - 1) * W + fx] === 1;
    const downOcc  = (fy + 1 <  H) && grid[(fy + 1) * W + fx] === 1;

    // прижать справа от соседнего блока
    if (leftOcc)  for (let t = 0; t < gh; t++) candidates.add(`${fx},${fy - t}`);
    // прижать слева от соседнего блока
    if (rightOcc) for (let t = 0; t < gh; t++) candidates.add(`${fx - gw + 1},${fy - t}`);
    // прижать снизу от соседнего блока
    if (upOcc)    for (let t = 0; t < gw; t++) candidates.add(`${fx - t},${fy}`);
    // прижать сверху от соседнего блока
    if (downOcc)  for (let t = 0; t < gw; t++) candidates.add(`${fx - t},${fy - gh + 1}`);
  }

  let best: { gx:number; gy:number; score:number } | null = null;

  for (const c of candidates) {
    const [gx, gy] = c.split(',').map(Number);
    if (!canPlacePS(gx, gy, gw, gh, ps, W, H)) continue; // O(1) проверка
    const score = edgeTouchScore(gx, gy, gw, gh, grid, anchor, W, H);
    if (!best || score > best.score) best = { gx, gy, score };
  }

  if (best) return { gx: best.gx, gy: best.gy };

  // запасные варианты (дешёвые)
  return findPlacementRDLUDense(items, gw, gh, W, H) || findPlacementGeneric(items, gw, gh, W, H);
}

function findPlacementRDLUDense(items: SBItem[], gw: number, gh: number, W:number, H:number) {
  if (!items.length) return spawnFor(gw, gh, W, H);

  const { ps } = buildOccPS(items, W, H); // включает GUTTER вокруг ВСЕХ существующих
  const XMAX = W - gw;
  const YMAX = H - gh;

  // якорь — последний добавленный (чтобы «прилипать» к уже растущему кластеру)
  const anchor = items[items.length - 1];

  // базовые «вплотную» координаты: +GUTTER (а не 2*GUTTER!)
  const baseR = anchor.gx + anchor.gw + GUTTER;
  const baseL = anchor.gx - gw - GUTTER;
  const baseD = anchor.gy + anchor.gh + GUTTER;
  const baseU = anchor.gy - gh - GUTTER;

  const tryFast = (x:number,y:number)=> (
    x>=0 && y>=0 && x<=XMAX && y<=YMAX && canPlacePS(x,y,gw,gh,ps,W,H)
  );

  // макс радиус по границам мира
  const rMaxR = Math.max(0, XMAX - baseR);
  const rMaxL = Math.max(0, baseL);
  const rMaxD = Math.max(0, YMAX - baseD);
  const rMaxU = Math.max(0, baseU);
  const RMAX = Math.max(rMaxR, rMaxL, rMaxD, rMaxU);

  for (let r = 0; r <= RMAX; r++) {
    // RIGHT: x фиксируем, y сверху вниз около anchor.gy
    {
      const x = baseR + r;
      if (x >= 0 && x <= XMAX) {
        for (let y = anchor.gy - r; y <= anchor.gy + r; y++) {
          if (tryFast(x, y)) return { gx: x, gy: y };
        }
      }
    }
    // DOWN: y фиксируем, x слева направо около anchor.gx
    {
      const y = baseD + r;
      if (y >= 0 && y <= YMAX) {
        for (let x = anchor.gx - r; x <= anchor.gx + r; x++) {
          if (tryFast(x, y)) return { gx: x, gy: y };
        }
      }
    }
    // LEFT
    {
      const x = baseL - r;
      if (x >= 0 && x <= XMAX) {
        for (let y = anchor.gy - r; y <= anchor.gy + r; y++) {
          if (tryFast(x, y)) return { gx: x, gy: y };
        }
      }
    }
    // UP
    {
      const y = baseU - r;
      if (y >= 0 && y <= YMAX) {
        for (let x = anchor.gx - r; x <= anchor.gx + r; x++) {
          if (tryFast(x, y)) return { gx: x, gy: y };
        }
      }
    }
  }
  return null; // нет места
}

// Общий fallback для image/video — спираль от центра под конкретный размер
function findPlacementGeneric(items: SBItem[], gw: number, gh: number, W:number, H:number) {
  const o = spawnFor(gw, gh, W, H);
  const ok = (x:number,y:number)=> canPlaceRect(x,y,gw,gh,items,W,H);
  return spiralFrom(o.gx, o.gy, ok, 30000);
}

// Спираль от точки (sx, sy) по часовой с шагом 1 клетка
function spiralFrom(
  sx:number, sy:number,
  ok:(x:number,y:number)=>boolean,
  maxRun=6000
): {gx:number;gy:number}|null {
  let x = sx, y = sy;
  if (ok(x,y)) return { gx:x, gy:y };
  let run = 1;
  const walk = (dx:number,dy:number,steps:number) => {
    for (let i=0;i<steps;i++){
      x += dx; y += dy;
      if (ok(x,y)) return true;
    }
    return false;
  };
  while (run<maxRun){
    if (walk(1,0,run)) return {gx:x,gy:y};   // R
    if (walk(0,1,run)) return {gx:x,gy:y};   // D
    run++;
    if (walk(-1,0,run)) return {gx:x,gy:y};  // L
    if (walk(0,-1,run)) return {gx:x,gy:y};  // U
    run++;
  }
  return null;
}

function* zigzag(start:number, step:number, min:number, max:number) {
  const seen = new Set<number>();
  let k = 0;
  const clamp = (v:number)=> Math.max(min, Math.min(max, v));
  while (true) {
    const off = (k===0) ? 0 : Math.ceil(k/2) * (k%2===0 ? -step : step);
    const v = clamp(start + off);
    if (!seen.has(v)) {
      seen.add(v);
      yield v;
    }
    if (seen.size >= Math.floor((max-min)/step) + 1) break;
    k++;
  }
}

// возвращает [lo, hi], выровненные к классу (start mod step)
function alignedBounds(start:number, step:number, min:number, max:number){
  const lo = start + Math.ceil((min - start)/step)*step;
  const hi = start + Math.floor((max - start)/step)*step;
  return [lo, hi];
}

// центр-наружу, только по допустимым выровненным точкам в [min,max]
function* zigzagAligned(start:number, step:number, min:number, max:number) {
  const [lo, hi] = alignedBounds(start, step, min, max);
  if (lo > hi) return;
  const clamp = (v:number)=> Math.max(lo, Math.min(hi, v));
  const c = clamp(start);

  yield c;
  for (let off = step; ; off += step) {
    let any = false;
    const a = c + off; if (a <= hi) { yield a; any = true; }
    const b = c - off; if (b >= lo) { yield b; any = true; }
    if (!any) break;
  }
}

// ——— Layout для Moodboard: justified-строки без отступов ———
// Возвращает [mins[], maxs[]] для рядовых карточек при высоте h и допуске eps
function rowRangesForRatios(ratios:number[], h:number, eps:number, minCell:number, maxCell:number) {
  const mins:number[] = [];
  const maxs:number[] = [];
  for (const r of ratios) {
    const rLo = Math.max(r * (1 - eps), R_MIN); // не меньше глобального минимума
    const rHi = Math.min(r * (1 + eps), R_MAX); // не больше глобального максимума
    const wMin = Math.max(minCell, Math.ceil(rLo * h));
    const wMax = Math.min(maxCell, Math.floor(rHi * h));
    mins.push(wMin);
    maxs.push(Math.max(wMax, wMin)); // safety
  }
  return { mins, maxs };
}

// ——— Колонки: обратные диапазоны по высоте при фиксированной ширине колонки w ———
function colRangesForRatios(ratios:number[], w:number, eps:number, minCell:number, maxCell:number) {
  const mins:number[] = [];
  const maxs:number[] = [];
  for (const r of ratios) {
    const rLo = Math.max(r * (1 - eps), R_MIN);
    const rHi = Math.min(r * (1 + eps), R_MAX);
    // h = w / r  → при ослаблении берём диапазон [w / rHi, w / rLo]
    const hMin = Math.max(minCell, Math.ceil(w / rHi));
    const hMax = Math.min(maxCell, Math.floor(w / rLo));
    mins.push(hMin);
    maxs.push(Math.max(hMax, hMin));
  }
  return { mins, maxs };
}

type MoodLayoutMode = 'rows' | 'cols' | 'combo';
type MoodShuffleMode = 'auto' | 'rows' | 'cols' | 'combo';
type MoodOpts = {
  fullFill: boolean;
  keepAspect: boolean;
  mode: MoodLayoutMode;
  intensity: number;   // 0..1
  columnBias: number;  // 0..1
};

function layoutMoodboardCombo(itemsIn: SBItem[], W:number, H:number, optsBase: MoodOpts): SBItem[] {
  const items = itemsIn.filter(Boolean).map(i => ({ ...i }));
  if (!items.length) return items;

  const fullFill = !!optsBase.fullFill;
  if (fullFill) shuffleInPlace(items);

  // разбиваем на 2 или 3 блока
  const blocks = (Math.random() < (0.5 + 0.4*optsBase.intensity)) ? 3 : 2;
  // случайно — вертикальные (делим W) или горизонтальные (делим H)
  const vertical = Math.random() < 0.5;

  // пропорции (мягкие, чтобы не было «узких» полос)
  const parts:number[] = [];
  let rest = 1;
  for (let i=0;i<blocks-1;i++){
    const p = clamp(Math.random()*0.5 + 0.25, 0.2, 0.6); // 0.25..0.75
    const take = (i===blocks-1) ? rest : clamp(p*rest, 0.2, rest - 0.2*(blocks-1-i));
    parts.push(take); rest -= take;
  }
  parts.push(rest);

  // раздаём айтемы пропорционально площади блока
  const counts = parts.map(p => Math.max(1, Math.round(items.length * p)));
  // поправка, чтобы сумма была ровно N
  let diff = counts.reduce((a,b)=>a+b,0) - items.length;
  while (diff !== 0) {
    for (let i=0;i<counts.length && diff!==0;i++) {
      if (diff > 0 && counts[i] > 1) { counts[i]--; diff--; }
      else if (diff < 0) { counts[i]++; diff++; }
    }
  }

  // разрезаем список и раскладываем каждый блок своим режимом
  let cursor = 0;
  let offX = 0, offY = 0;
  const out: SBItem[] = [];

  for (let bi=0; bi<blocks; bi++) {
    const cnt = counts[bi];
    const batch = items.slice(cursor, cursor + cnt).map(i => ({ ...i }));
    cursor += cnt;

    const wPart = vertical ? Math.max(1, Math.floor(W * parts[bi])) : W;
    const hPart = vertical ? H : Math.max(1, Math.floor(H * parts[bi]));

    // иногда в блоке — строки, иногда — колонки
    const mode: MoodLayoutMode = Math.random() < 0.5 ? 'rows' : 'cols';
    const opts: MoodOpts = { ...optsBase, mode, fullFill: true };

    const laid = layoutMoodboard(batch, wPart, hPart, { fullFill: true, intensity: opts.intensity });

    // сдвигаем координаты блоком
    for (const it of laid) {
      const i2 = { ...it, gx: it.gx + offX, gy: it.gy + offY };
      out.push(i2);
    }

    if (vertical) offX += wPart; else offY += hPart;
  }

  return out;
}

type MoodBspOpts = { fullFill: boolean; intensity: number }; // intensity: 0..1

type Region = { x:number; y:number; w:number; h:number; n:number; depth:number };

function computeMinSideCells(W:number, H:number, count:number, t:number, attempt:number){
  // Площадь на картинку
  const areaPer = (W*H) / Math.max(1, count);

  // Оценка "средней" стороны квадрата из этой площади
  const sideEst = Math.sqrt(areaPer);

  // Интенсивность: чем выше t — тем разрешаем мельче (больше разнообразия)
  // Попытки: каждый ретрай ещё ужимает минимум
  const intenK = 0.65 - 0.15*t;        // t=0 → 0.65, t=1 → 0.50
  const retryK = Math.max(0.35, 1 - 0.22*attempt); // 1.00, 0.78, 0.56, 0.35

  // Итоговый минимум в клетках
  const minC = Math.floor(sideEst * intenK * retryK);

  // Жёсткие рамки
  const minClamp = 2;                               // минимум — 2 клетки (32px)
  const maxClamp = Math.floor(Math.min(W,H) / 2);   // не больше половины краткой стороны
  return Math.max(minClamp, Math.min(maxClamp, minC));
}

function bspTile(count:number, W:number, H:number, t:number, attempt:number=0): Region[] {
  // динамический минимум
  const MINC = computeMinSideCells(W, H, count, t, attempt);
  const RMIN = R_MIN, RMAX = R_MAX;

  const regions: Region[] = [{ x:0, y:0, w:W, h:H, n:Math.max(1,count), depth:0 }];
  let guard = 50000;
  let debt  = 0; // "лишние" элементы от неделимых регионов

  const vRange = (w:number,h:number) => {
    const min = Math.max(MINC, Math.ceil(RMIN*h), w - Math.floor(RMAX*h));
    const max = Math.min(w - MINC, Math.floor(RMAX*h), w - Math.ceil(RMIN*h));
    return (min <= max) ? [min, max] as const : null;
  };
  const hRange = (w:number,h:number) => {
    const min = Math.max(MINC, Math.ceil(w / RMAX), h - Math.floor(w / RMIN));
    const max = Math.min(h - MINC, Math.floor(w / RMIN), h - Math.ceil(w / RMAX));
    return (min <= max) ? [min, max] as const : null;
  };

  const pickRegionIndex = () => {
    const idxs = regions.map((r,i)=>({i, a:r.w*r.h, ar:r.w/r.h, n:r.n}))
                        .filter(r=>r.n>1);
    if (!idxs.length) return -1;
    if (t > 0.6) return idxs[randInt(0, idxs.length-1)].i;
    idxs.sort((A,B)=>{
      const fa = Math.abs(Math.log(A.ar));
      const fb = Math.abs(Math.log(B.ar));
      return (fb - fa) || (B.a - A.a);
    });
    return idxs[0].i;
  };

  const allocateDebtTo = (r: Region) => {
    if (debt <= 0) return;
    r.n += debt;
    debt = 0;
  };

  while (regions.some(r=>r.n>1) && guard-- > 0) {
    const idx = pickRegionIndex();
    if (idx < 0) break;
    const r = regions[idx];

    const vr = vRange(r.w, r.h);
    const hr = hRange(r.w, r.h);

    // если совсем не делится — отдаём "долг" и фиксируем как лист
    if (!vr && !hr) {
      if (r.n > 1) debt += (r.n - 1);
      r.n = 1;
      // попробуем сразу прицепить долг к самой большой области
      const cand = regions.filter(rr => rr !== r)
                          .sort((a,b)=> (b.w*b.h) - (a.w*a.h))[0];
      if (cand) allocateDebtTo(cand);
      continue;
    }

    // ориентация разреза
    const preferV = r.w > r.h;
    const coin = Math.random();
    let tryV = coin < (0.5 + (preferV ? (0.15*(1-t)) : -(0.15*(1-t))));
    if (tryV && !vr && hr) tryV = false;
    if (!tryV && !hr && vr) tryV = true;

    // сколько элементов отправить в первую часть (с учётом возможного долга, который прилепим позже)
    const n = r.n;
    const k = randInt(1, n-1);

    // целевая доля площади
    const jitter = 0.1 + 0.35*t;
    const wantP = clamp(k / n + (Math.random()*2 - 1)*jitter, 0.15, 0.85);

    if (tryV) {
      const [wMin, wMax] = vr!;
      let w1 = clamp(Math.round(r.w * wantP), wMin, wMax);
      const left:Region  = { x:r.x,     y:r.y, w:w1,       h:r.h, n:k,       depth:r.depth+1 };
      const right:Region = { x:r.x+w1,  y:r.y, w:r.w - w1, h:r.h, n:n - k,   depth:r.depth+1 };
      // долг всегда лучше отдавать более крупному ребёнку
      const big = (left.w*left.h >= right.w*right.h) ? left : right;
      allocateDebtTo(big);
      regions.splice(idx, 1, left, right);
    } else {
      const [hMin, hMax] = hr!;
      let h1 = clamp(Math.round(r.h * wantP), hMin, hMax);
      const top:Region    = { x:r.x, y:r.y,      w:r.w, h:h1,         n:k,       depth:r.depth+1 };
      const bottom:Region = { x:r.x, y:r.y+h1,   w:r.w, h:r.h - h1,   n:n - k,   depth:r.depth+1 };
      const big = (top.w*top.h >= bottom.w*bottom.h) ? top : bottom;
      allocateDebtTo(big);
      regions.splice(idx, 1, top, bottom);
    }
  }

  // если остался долг — положим его на самый большой делимый регион и продолжим делить ещё чуть-чуть
  if (debt > 0) {
    const cand = regions
      .map((r,i)=>({r,i, vr:vRange(r.w,r.h), hr:hRange(r.w,r.h)}))
      .filter(o => (o.vr || o.hr))
      .sort((a,b)=> (b.r.w*b.r.h) - (a.r.w*a.r.h))[0];
    if (cand) {
      regions[cand.i].n += debt;
      debt = 0;
      let extraGuard = 20000;
      while (regions.some(r=>r.n>1) && extraGuard-- > 0) {
        const idx = pickRegionIndex();
        if (idx < 0) break;
        const r = regions[idx];
        const vr = vRange(r.w, r.h);
        const hr = hRange(r.w, r.h);
        if (!vr && !hr) { r.n = 1; continue; }
        const preferV = r.w > r.h;
        const coin = Math.random();
        let tryV = coin < (0.5 + (preferV ? (0.15*(1-t)) : -(0.15*(1-t))));
        if (tryV && !vr && hr) tryV = false;
        if (!tryV && !hr && vr) tryV = true;
        const k = randInt(1, r.n-1);
        const jitter = 0.1 + 0.35*t;
        const wantP = clamp(k / r.n + (Math.random()*2 - 1)*jitter, 0.15, 0.85);

        if (tryV) {
          const [wMin, wMax] = vr!;
          const w1 = clamp(Math.round(r.w * wantP), wMin, wMax);
          const A:Region  = { x:r.x,     y:r.y, w:w1,       h:r.h, n:k,         depth:r.depth+1 };
          const B:Region  = { x:r.x+w1,  y:r.y, w:r.w - w1, h:r.h, n:r.n - k,   depth:r.depth+1 };
          regions.splice(idx, 1, A, B);
        } else {
          const [hMin, hMax] = hr!;
          const h1 = clamp(Math.round(r.h * wantP), hMin, hMax);
          const A:Region    = { x:r.x, y:r.y,      w:r.w, h:h1,         n:k,         depth:r.depth+1 };
          const B:Region    = { x:r.x, y:r.y+h1,   w:r.w, h:r.h - h1,   n:r.n - k,   depth:r.depth+1 };
          regions.splice(idx, 1, A, B);
        }
      }
    }
  }

  // листья
  const leaves = regions.filter(r=>r.n===1);

  // Если всё ещё не хватает листьев — это значит, что MINC великоват.
  // Вернём сигнал: пусть вызывающий попробует меньший MINC (через attempt+1).
  return leaves;
}

function layoutMoodboard(itemsIn: SBItem[], W:number, H:number, opts: { fullFill: boolean; intensity: number }): SBItem[] {
  if (!itemsIn?.length) return [];
  if (!Number.isFinite(W) || !Number.isFinite(H) || W <= 0 || H <= 0) {
    return itemsIn.filter(Boolean).map(i => ({ ...i }));
  }

  const items = itemsIn.filter(Boolean).map(i => ({ ...i }));
  if (opts.fullFill) shuffleInPlace(items);

  const count = items.length;
  let leaves: Region[] = [];
  // до 4 попыток: каждый раз динамический мин.размер ещё меньше
  for (let attempt = 0; attempt < 4; attempt++) {
    leaves = bspTile(count, W, H, opts.intensity, attempt);
    if (leaves.length === count) break;
  }

  // если вдруг всё равно не совпало — последний шанс: берём столько, сколько есть,
  // остальным отдадим самые большие листья по два (но это практически не случится с п.1–2)
  if (leaves.length !== count) {
    console.warn('[moodboard] bsp produced', leaves.length, 'of', count, '— retrying with minimal cells');
    leaves = bspTile(count, W, H, opts.intensity, 99); // максимально агрессивно: min side → 2
  }

  // сортировки по аспекту
  const byLeafRatio = leaves.map((r,idx)=>({idx, ratio: r.w / r.h})).sort((a,b)=>a.ratio-b.ratio);
  const withNat = items.map((it,idx)=>({idx, ratio: getAspect(it)}));
  if (opts.intensity < 0.2) withNat.sort((a,b)=>a.ratio-b.ratio);
  else shuffleInPlace(withNat);

  const out = items.slice();
  const N = Math.min(leaves.length, out.length);
  for (let i=0; i<N; i++) {
    const it = out[withNat[i].idx];
    const r  = leaves[byLeafRatio[i].idx];
    it.gx = r.x; it.gy = r.y; it.gw = r.w; it.gh = r.h;
  }

  // Страховка: если внезапно что-то не разложили — притянем «хвосты» в свободные листья
  for (let i=N; i<out.length; i++) {
    const r = leaves[(i - N) % leaves.length];
    const it = out[withNat[i].idx];
    it.gx = r.x; it.gy = r.y; it.gw = r.w; it.gh = r.h;
  }

  return out;
}

function getAspect(it?: SBItem): number {
  if (!it) return 4/3;
    if (typeof it.natR === 'number' && isFinite(it.natR) && it.natR > 0.01) {
      return clamp(it.natR, R_MIN, R_MAX);
    }
    const w = Number(it.natW), h = Number(it.natH);
  if (isFinite(w) && isFinite(h) && w>0 && h>0) return clamp(w/h, R_MIN, R_MAX);
    return 4/3;
}

function validMoodLayout(items: SBItem[], source: SBItem[], W:number, H:number) {
  if (!Array.isArray(items) || items.length !== source.length || !Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1) return false;
  const expected = new Set(source.map(item => item.id));
  if (expected.size !== source.length || items.some(item => !item || !expected.has(item.id))) return false;
  if (items.some(item => !Number.isInteger(item.gx) || !Number.isInteger(item.gy) || !Number.isInteger(item.gw) || !Number.isInteger(item.gh) || item.gx < 0 || item.gy < 0 || item.gw < 1 || item.gh < 1 || item.gx + item.gw > W || item.gy + item.gh > H)) return false;
  return !hasOverlapExact(items);
}

// Guaranteed guillotine partition used only when the aspect-optimized BSP layout fails.
function partitionMoodboard(itemsIn: SBItem[], W:number, H:number, fullFill:boolean): SBItem[] | null {
  if (!itemsIn.length) return [];
  if (!Number.isInteger(W) || !Number.isInteger(H) || W < 1 || H < 1 || itemsIn.length > W * H) return null;

  const split = (x:number, y:number, w:number, h:number, count:number, depth=0): Region[] | null => {
    if (count === 1) return [{ x, y, w, h, n: 1, depth }];
    const axes: Array<'x'|'y'> = w >= h ? ['x','y'] : ['y','x'];
    for (const axis of axes) {
      const span = axis === 'x' ? w : h;
      const cross = axis === 'x' ? h : w;
      if (span < 2 || cross < 1) continue;
      const firstCount = Math.floor(count / 2);
      const secondCount = count - firstCount;
      const minCut = Math.ceil(firstCount / cross);
      const maxCut = span - Math.ceil(secondCount / cross);
      if (minCut > maxCut) continue;
      const cut = Math.max(minCut, Math.min(maxCut, Math.round(span * firstCount / count)));
      const first = axis === 'x'
        ? split(x, y, cut, h, firstCount, depth + 1)
        : split(x, y, w, cut, firstCount, depth + 1);
      if (!first) continue;
      const second = axis === 'x'
        ? split(x + cut, y, w - cut, h, secondCount, depth + 1)
        : split(x, y + cut, w, h - cut, secondCount, depth + 1);
      if (second) return [...first, ...second];
    }
    return null;
  };

  const leaves = split(0, 0, W, H, itemsIn.length);
  if (!leaves || leaves.length !== itemsIn.length) return null;
  const items = itemsIn.filter(Boolean).map(item => ({ ...item }));
  if (fullFill) shuffleInPlace(items);
  const byLeafRatio = leaves.map((region, index) => ({ index, ratio: region.w / region.h })).sort((a,b) => a.ratio - b.ratio);
  const byItemRatio = items.map((item,index) => ({ index, ratio: getAspect(item) })).sort((a,b) => a.ratio - b.ratio);
  for (let i=0; i<items.length; i++) {
    const item = items[byItemRatio[i].index];
    const region = leaves[byLeafRatio[i].index];
    item.gx = region.x; item.gy = region.y; item.gw = region.w; item.gh = region.h;
  }
  return validMoodLayout(items, itemsIn, W, H) ? items : null;
}

function reflowMoodboard(prev: SBItem[], W:number, H:number, intensity100:number=40): SBItem[] | null {
  const items = prev.filter(Boolean);
  if (items.length >= LARGE_MOODBOARD_THRESHOLD) return layoutLargeMoodboard(items, W, H, getAspect);
  const t = Math.min(1, Math.max(0, intensity100/100));
  for (const fullFill of [false, true]) {
    const candidate = layoutMoodboard(items, W, H, { fullFill, intensity: t });
    if (validMoodLayout(candidate, items, W, H)) return candidate;
  }
  return partitionMoodboard(items, W, H, false) ?? (validMoodLayout(items, items, W, H) ? items.map(item => ({ ...item })) : null);
}

function shuffleMoodboard(prev: SBItem[], canvas: CanvasSize, intensity: number): SBItem[] | null {
  if (!Number.isFinite(intensity) || intensity <= 0 || prev.length < 2) return prev;
  if (!validCanvasSize('moodboard', canvas)) return null;

  // Older saves can have tiles beyond this device's stored dimensions. Preserve
  // those slots without changing the saved size; use only supported grid extents.
  const maximum = proportionalSize('moodboard', Math.floor(MAX_ARTBOARD_SIDE / CANVAS_RATIO.moodboard.w));
  const maxColumns = Math.floor(maximum.w / GRID);
  const maxRows = Math.floor(maximum.h / GRID);
  let columns = Math.floor(canvas.w / GRID);
  let rows = Math.floor(canvas.h / GRID);
  for (const { gx, gy, gw, gh } of prev) {
    if (![gx, gy, gw, gh].every(Number.isFinite) || gw <= 0 || gh <= 0
      || gx < -maxColumns || gy < -maxRows || gw > maxColumns || gh > maxRows
      || gx + gw > maxColumns || gy + gh > maxRows) return null;
    columns = Math.max(columns, Math.ceil(gx + gw));
    rows = Math.max(rows, Math.ceil(gy + gh));
  }

  // The normal path moves disjoint seams in place, keeping the occupied
  // area exact. Irregular old mosaics can have no movable full-width edge.
  const reshaped = shuffleTilesByStrength(prev, columns, rows, intensity);
  if (reshaped && intensity > 40) {
    const reseeded = reseedDenseMoodboard(prev, reshaped, intensity, getAspect);
    if (reseeded) return reseeded;
  }
  if (reshaped && (reshaped !== prev || hasTileGaps(prev))) return reshaped;

  // Repartition only the occupied cluster in the exceptional case. Expanding
  // just enough for overlapping old cards avoids moving a cluster to the
  // center/edges of a much larger artboard. Do not edit saved dimensions.
  let left = columns, top = rows, right = 0, bottom = 0;
  for (const { gx, gy, gw, gh } of prev) {
    left = Math.min(left, Math.floor(gx)); top = Math.min(top, Math.floor(gy));
    right = Math.max(right, Math.ceil(gx + gw)); bottom = Math.max(bottom, Math.ceil(gy + gh));
  }
  left = Math.max(0, Math.min(columns - 1, left));
  top = Math.max(0, Math.min(rows - 1, top));
  let width = Math.max(1, right - left), height = Math.max(1, bottom - top);
  if (width * height < prev.length) {
    if (columns * rows < prev.length) return null;
    const growth = Math.sqrt(prev.length / (width * height));
    width = Math.min(columns, Math.ceil(width * growth));
    height = Math.min(rows, Math.max(height, Math.ceil(prev.length / width)));
    width = Math.min(columns, Math.max(width, Math.ceil(prev.length / height)));
    left = Math.min(left, columns - width);
    top = Math.min(top, rows - height);
  }
  if (reshaped && width * height === prev.length) {
    // All occupied cells are 1×1. Only extend the immediate cluster, and
    // report a real no-op when the entire available board is saturated.
    if (width === columns && height === rows) return prev;
    const extra = Math.max(1, Math.floor(Math.min(width, height) * 0.08 * Math.min(1, intensity / 100)));
    if (width < columns && (height === rows || width <= height)) width = Math.min(columns, width + extra);
    else height = Math.min(rows, height + extra);
    left = Math.min(left, columns - width);
    top = Math.min(top, rows - height);
  }

  const partition = (seed?: number, alternate = false) => layoutLargeMoodboard(prev, width, height, getAspect,
    seed === undefined ? undefined : { strength: intensity, seed, alternate })
    ?.map(tile => ({ ...tile, gx: tile.gx + left, gy: tile.gy + top }));
  for (const seed of [0x9e3779b9, 0x85ebca6b, 0xc2b2ae35]) {
    const next = partition(seed, seed === 0xc2b2ae35);
    if (!next) return null;
    if (!sameTileGeometry(prev, next) && next.some((tile, index) => tile.gw !== prev[index].gw || tile.gh !== prev[index].gh)) {
      return next;
    }
  }
  // Old malformed geometry still gets repaired even if no alternate sizes
  // are possible. A valid saturated or immovable layout stays an exact no-op.
  return reshaped === null ? partition() ?? null : prev;
}

function growTileEdge(items: SBItem[], tile: SBItem, direction: Dir, bounds: { minX: number; minY: number; maxX: number; maxY: number }) {
  const horizontal = direction === 'left' || direction === 'right';
  const backwards = direction === 'left' || direction === 'up';
  const pos = horizontal ? 'gx' : 'gy';
  const size = horizontal ? 'gw' : 'gh';
  const cross = horizontal ? 'gy' : 'gx';
  const span = horizontal ? 'gh' : 'gw';
  const start = tile[pos];
  const end = start + tile[size];
  let limit = horizontal
    ? (backwards ? bounds.minX : bounds.maxX + 1)
    : (backwards ? bounds.minY : bounds.maxY + 1);
  for (const other of items) {
    if (other === tile || tile[cross] + tile[span] + GUTTER <= other[cross] ||
        other[cross] + other[span] + GUTTER <= tile[cross]) continue;
    if (backwards && other[pos] + other[size] <= start) limit = Math.max(limit, other[pos] + other[size] + GUTTER);
    if (!backwards && other[pos] >= end) limit = Math.min(limit, other[pos] - GUTTER);
  }
  if (backwards && limit < start) {
    tile[pos] = limit;
    tile[size] = end - limit;
  }
  if (!backwards && limit > end) tile[size] = limit - start;
}

function stretchToCanvasEdges(arrIn: SBItem[], W:number, H:number): SBItem[] {
  const arr = arrIn.map(i => ({ ...i }));
  const target = { minX: 0, minY: 0, maxX: W-1, maxY: H-1 };

  // порядок обхода: сначала тянем к левому/верхнему краю (чтобы «прилипли»),
  // потом к правому/нижнему (закрываем финальные щели)
  const stages: Dir[] = ['left','up','right','down'];

  // упорядочиваем индексы под конкретный этап (к ближайшему краю)
  const sortFor = (dir: Dir) => {
    const idxs = arr.map((_,i)=>i);
    if (dir==='left')  idxs.sort((a,b)=>arr[a].gx - arr[b].gx);
    if (dir==='right') idxs.sort((a,b)=> (arr[b].gx + arr[b].gw) - (arr[a].gx + arr[a].gw));
    if (dir==='up')    idxs.sort((a,b)=>arr[a].gy - arr[b].gy);
    if (dir==='down')  idxs.sort((a,b)=> (arr[b].gy + arr[b].gh) - (arr[a].gy + arr[a].gh));
    return idxs;
  };

  // Every edge reaches its first obstacle in one pass. Later growth can only reduce free space.
  for (const direction of stages) {
    for (const index of sortFor(direction)) growTileEdge(arr, arr[index], direction, target);
  }
  return arr;
}

// A tile's handlers must see the latest board even when a camera move skips its render.
function useTileHandler<A extends unknown[], R>(handler: (...args: A) => R) {
  const ref = useRef(handler);
  useLayoutEffect(() => { ref.current = handler; }, [handler]);
  return React.useCallback((...args: A) => ref.current(...args), []);
}

function AppInner() {
  const [board, setBoard] = useState<BoardKey>("moodboard");
  const [items, setItems] = useState<SBItem[]>(() => loadBoard("moodboard"));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null);
  const onActiveMediaChange = React.useCallback((id: string, active: boolean) => {
    setActiveMediaId(current => active ? id : current === id ? null : current);
  }, []);
  const [itemsBoard, setItemsBoard] = useState<BoardKey>("moodboard");
  const [setupGuideOpen, setSetupGuideOpen] = useState(false);
  const [collaborationConflict, setCollaborationConflict] = useState<{ board: BoardKey; items: SBItem[] | null; revision: number; message: string;
    artboard?: ArtboardDimensions; metadataVersion?: 1 } | null>(null);
  const [remoteReadyVersion, setRemoteReadyVersion] = useState(0);
  const mediaPopoverRef = useRef<HTMLDivElement>(null);
  const mediaFileInputRef = useRef<HTMLInputElement | null>(null);
  // Только интенсивность для Moodboard
  const [moodShuffleIntensity, setMoodShuffleIntensity] = useState<number>(40); // 0..100
  const [intensityDraft, setIntensityDraft] = useState<string | null>(null);

  function readShuffleIntensity(rawValue: string) {
    if (!rawValue.trim() || !Number.isFinite(Number(rawValue))) return null;
    return Math.max(0, Math.min(100, Math.round(Number(rawValue) / 10) * 10));
  }

  function commitIntensityDraft(rawValue: string) {
    const strength = readShuffleIntensity(rawValue);
    if (strength !== null) setMoodShuffleIntensity(strength);
    setIntensityDraft(null);
  }

  async function pasteLinkFromClipboard() {
    try {
      await ensureClipboardReadPermission();
      const text = (await navigator.clipboard.readText() || '').trim();
      if (!(await validateUrl(text))) {
        showToast('Link is not available', 'err');
        return;
      }
      await addUrl(text);
    } catch {
      showToast('Clipboard permission required', 'err');
    }
  }

  async function pasteImageFromClipboard() {
    try {
      await ensureClipboardReadPermission();
      if (!('clipboard' in navigator) || !('read' in navigator.clipboard)) {
        showToast('Clipboard API is not available', 'err');
        return;
      }
      // @ts-ignore
      const items: ClipboardItem[] = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find(t => t.startsWith('image/'));
        if (!type) continue;
        const blob = await it.getType(type);
        await addImageBlob(blob);
        return;
      }
      showToast('No image in clipboard', 'err');
    } catch {
      showToast('Clipboard permission required', 'err');
    }
  }

  async function probeImageFromBlob(blob: Blob): Promise<{w:number;h:number}> {
    const obj = URL.createObjectURL(blob);
    try { return await probeImage(obj); }
    finally { URL.revokeObjectURL(obj); }
  }

  function selectAddedItem(id: string) {
    setSelectedId(id);
  }

  async function addImageBlob(blob: Blob) {
    const mediaKind: ItemKind = blob.type.startsWith('image/') ? 'image' : blob.type.startsWith('video/') ? 'video' : 'site';
    if (mediaKind === 'site') { showToast('Choose an image or video file', 'err'); return; }
    const objectUrl = URL.createObjectURL(blob);
    const dim = mediaKind === 'image' ? await probeImageFromBlob(blob) : await probeVideo(objectUrl);
    URL.revokeObjectURL(objectUrl);
    const { gw, gh } = cellsFromPxNoCrop(dim.w, dim.h);
    
    let url: string;
    const id = uid(); // используем ваш ID элемента
    if (mediaKind === 'video' && (!remoteReadyRef.current || !passRef.current)) {
      showToast('Video uploads require configured cloud sync', 'err');
      return;
    }
    
    if (remoteReadyRef.current && passRef.current) {
      const { publicUrl } = await uploadBlobToS3(board, id, blob, passRef.current);
      url = publicUrl;
    } else {
      const idbId = await idbPutBlob(blob);
      url = IDB_URL_PREFIX + idbId;
    }

    setItemsUndo(prev => {
      const curBoard = boardRef.current;
      const curW = WRef.current, curH = HRef.current;
      if (curBoard === 'moodboard') {
        const it: SBItem = { id, url, kind: mediaKind, gx: 0, gy: 0, gw, gh, approved: false, natW: dim.w, natH: dim.h, natR: dim.w > 0 && dim.h > 0 ? dim.w / dim.h : undefined, board: boardRef.current };
        const laid = reflowMoodboard([...prev, it], curW, curH, moodShuffleIntensity);
        if (!laid) { showToast('Canvas is full. Increase its size before adding more items.', 'err'); return prev; }
        showToast('Added', 'ok');
        selectAddedItem(it.id);
        return laid;
      }

      // — styleboard как было —
      console.time('place');
      const pos = placeTile(prev, gw, gh, curW, curH, GUTTER);
      console.timeEnd('place');
      if (!pos) { showToast('Canvas size is limited', 'err'); return prev; }
      const it: SBItem = { id, url, kind: mediaKind, gx: pos.gx, gy: pos.gy, gw, gh, approved: false, board: boardRef.current };
      showToast('Added', 'ok');
      if (LOG.placement) {
        const idx = prev.length + 1;
        console.log(`#${idx} image ${gw}x${gh} gx=${pos.gx} gy=${pos.gy} px=(${pos.gx*GRID},${pos.gy*GRID})`);
      }
      const next = [...prev, it];
      selectAddedItem(it.id);
      return next;
    });
  }

  // ——— репакет "как при авто-подстановке" (в текущем порядке items) ———
  function repackLikeAuto(prev: SBItem[], W:number, H:number, firstAnchor?: Pick<SBItem, 'gx' | 'gy'>): SBItem[] | null {
    const placed: SBItem[] = [];
    for (const it of prev) {
      if (it.gw > W || it.gh > H) return null;
      const pos = !placed.length && firstAnchor
        ? { gx: Math.max(0, Math.min(W - it.gw, firstAnchor.gx)), gy: Math.max(0, Math.min(H - it.gh, firstAnchor.gy)) }
        : placeTile(placed, it.gw, it.gh, W, H, GUTTER);
      if (!pos) return null;
      placed.push({ ...it, gx: pos.gx, gy: pos.gy });
    }
    return placed;
  }

  // Promote existing local images when remote sync is configured.
  async function upgradeIdbUrls(arr: SBItem[], targetBoard: BoardKey, pass: string): Promise<SBItem[]> {
    const next: SBItem[] = [];
    for (const it of arr) {
      let blob: Blob | null = null;
      if (isIdbUrl(it.url)) {
        blob = await idbGetBlob(idFromIdbUrl(it.url));
        if (!blob) throw new Error(`Local media for item ${it.id} is missing; replace it before saving.`);
      } else if (/^data:image\//i.test(it.url)) {
        const response = await fetch(it.url);
        if (!response.ok) throw new Error(`Could not read local image for item ${it.id}.`);
        blob = await response.blob();
      }
      if (!blob) { next.push({ ...it }); continue; }
      if (!blob.type.startsWith('image/') && !blob.type.startsWith('video/')) {
        throw new Error(`Unsupported local media for item ${it.id}; replace it before saving.`);
      }
      const { publicUrl } = await uploadBlobToS3(targetBoard, it.id, blob, pass);
      next.push({ ...it, url: publicUrl, board: targetBoard });
    }
    return next;
  }

  // The explicit clear flow also replaces the complete board atomically, retaining its size.
  async function flushBoardToCloud(boardKey: BoardKey, itemsNow: SBItem[], pass: string) {
    const current = await remoteLoad(boardKey);
    if (!current) throw new Error('Could not verify the cloud board before clearing it.');
    if (current.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
    const size = canvasFromCloud(boardKey, current.artboard) ?? canvasByBoardRef.current[boardKey];
    return remoteSaveNow(boardKey, itemsNow, pass, current.revision, current.items,
      { ...saveOptions(boardKey, size, current.artboard), overwrite: true });
  }

  function collectStyleboard(prev: SBItem[], canvas: CanvasSize): SBItem[] | null {
    if (prev.length < 2) return prev;
    const size = containingCanvas('styleboard', canvas, prev);
    if (!size) return null;
    const cols = Math.floor(size.w / GRID);
    const rows = Math.floor(size.h / GRID);
    let repacked = repackLikeAuto(prev, cols, rows);
    if (!repacked) {
      // A centered first tile can divide the remaining space so nothing fits.
      // Retry once at the existing cluster's anchor instead.
      const first = prev[0];
      const center = placeTile([], first.gw, first.gh, cols, rows, GUTTER);
      if (center && (center.gx !== first.gx || center.gy !== first.gy)) repacked = repackLikeAuto(prev, cols, rows, first);
      if (!repacked) return null;
    }
    const compact = collectCompute(repacked);
    const bounds = getBBoxTight(compact);
    // Packing starts at the artboard center. Anchor the whole compacted group
    // at its original first tile instead of moving it away from the user's view.
    const dx = Math.max(-bounds.minX, Math.min(cols - 1 - bounds.maxX, prev[0].gx - compact[0].gx));
    const dy = Math.max(-bounds.minY, Math.min(rows - 1 - bounds.maxY, prev[0].gy - compact[0].gy));
    const collected = compact.map(tile => ({ ...tile, gx: tile.gx + dx, gy: tile.gy + dy }));
    const changed = collected.some((tile, index) => {
      const current = prev[index];
      return tile.gx !== current.gx || tile.gy !== current.gy || tile.gw !== current.gw || tile.gh !== current.gh;
    });
    return changed ? collected : prev;
  }

  function collectFill() {
    setItemsUndo(prev => {
      const collected = collectStyleboard(prev, canvasByBoardRef.current.styleboard);
      if (!collected) {
        showToast('These items could not be collected within the artboard. The previous layout was kept.', 'err');
        return prev;
      }
      showToast(collected === prev ? 'No layout changes needed.' : 'Collected', 'ok');
      return collected;
    });
  }

  function shuffleFill() {
    const strength = intensityDraft === null ? moodShuffleIntensity
      : readShuffleIntensity(intensityDraft) ?? moodShuffleIntensity;
    if (strength === 0) return;
    void runHeavy('shuffle', () => setItemsUndo(prev => {
      const shuffled = shuffleMoodboard(prev, canvasByBoardRef.current.moodboard, strength);
      if (!shuffled) {
        showToast('Could not create a valid layout; the previous board was kept.', 'err');
        return prev;
      }
      if (shuffled !== prev) showToast('Shuffled', 'ok');
      else showToast(prev.length < 2 ? 'Add at least two cards to shuffle.' : 'No safe layout change was found.', 'ok');
      return shuffled;
    }));
  }

  // ——— чистая "растяжка до tight-бокса" с учётом стандартного GUTTER ———
  function collectCompute(arrIn: SBItem[]): SBItem[] {
    const arr = arrIn.map(i => ({ ...i }));
    const target = getBBoxTight(arr)!;

    type Dir = 'right'|'left'|'down'|'up';
    const dirs: Dir[] = ['right','left','down','up'];
    const order = arr
      .map((it, idx) => ({ idx, key: it.gx * 100000 + it.gy }))
      .sort((a,b)=>a.key - b.key)
      .map(o => o.idx);

    for (const direction of dirs) {
      const indices = direction === 'left' || direction === 'up' ? [...order].reverse() : order;
      for (const index of indices) growTileEdge(arr, arr[index], direction, target);
    }
    return arr;
  }

  // прием Ctrl/Cmd+V без поля ввода
  useEffect(() => {
    const onPaste = async (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;

      // 1) Картинка из буфера (в приоритете)
      const items = Array.from(dt.items || []);
      const imgIt = items.find(i => i.kind === 'file' && i.type.startsWith('image/'));
      if (imgIt) {
        e.preventDefault();
        const file = imgIt.getAsFile();
        if (file) await addImageBlob(file);
        return;
      }

      // 2) Ссылка текстом
      const text = (dt.getData('text') || '').trim();
      if (text && /^https?:\/\//i.test(text)) {
        e.preventDefault();
        if (!(await validateUrl(text))) {
          showToast('Link is not available', 'err');
          return;
        }
        await addUrl(text);
      }
    };

    window.addEventListener('paste', onPaste as any);
    return () => window.removeEventListener('paste', onPaste as any);
  }, [board]); // ← теперь хэндлер перевешивается при смене борда

  const [cameraByBoard, setCameraByBoard] = useState<Record<BoardKey, BoardCamera>>(() => ({
    moodboard:  { scale: 1, tx: 0, ty: 0 },
    styleboard: { scale: 1, tx: 0, ty: 0 },
  }));
  const cameraRef = useRef(cameraByBoard);
  const initializedCameraRef = useRef<Record<BoardKey, boolean>>({ moodboard: false, styleboard: false });
  const cam = cameraByBoard[board];
  const { scale, tx, ty } = cam;

  function setCam(patch: Partial<BoardCamera>) {
    initializedCameraRef.current[board] = true;
    const previous = cameraRef.current[board];
    const next = { ...previous, ...patch };
    if (previous.scale === next.scale && previous.tx === next.tx && previous.ty === next.ty) return;
    cameraRef.current = { ...cameraRef.current, [board]: next };
    setCameraByBoard(cameraRef.current);
  }

  const [spaceHeld, setSpaceHeld] = useState(false);
  const [ctrlHeld, setCtrlHeld] = useState(false);

  // undo/redo
  const historyRef = useRef<BoardSnapshot[]>([]);
  const redoRef    = useRef<BoardSnapshot[]>([]);
  const MAX_HIST = 20;

  // хранить «актуальные» items для синхронного расчёта
  const itemsRef = useRef(items);
  useEffect(()=>{ itemsRef.current = items; }, [items]);

  // remote functionality refs
  const passRef = useRef<string | null>(sessionStorage.getItem('sb:pass'));
  const remoteReadyRef = useRef<boolean>(false);
  const boardRemoteReadyRef = useRef<Record<BoardKey, boolean>>({ moodboard: false, styleboard: false });
  const boardRevisionRef = useRef<Record<BoardKey, number>>({ moodboard: 0, styleboard: 0 });
  const boardObservedRevisionRef = useRef<Record<BoardKey, number>>({ moodboard: 0, styleboard: 0 });
  const boardBaselineRef = useRef<Record<BoardKey, SBItem[]>>({ moodboard: [], styleboard: [] });
  const boardEditRevisionRef = useRef<Record<BoardKey, number>>({ moodboard: 0, styleboard: 0 });
  const boardSyncedEditRevisionRef = useRef<Record<BoardKey, number>>({ moodboard: 0, styleboard: 0 });
  const boardBaselineCanvasRef = useRef<Partial<Record<BoardKey, CanvasSize>>>({});
  const cloudMetadataRef = useRef<1 | undefined>(undefined);
  const boardSaveRequestsRef = useRef<Record<BoardKey, number>>({ moodboard: 0, styleboard: 0 });
  const boardSaveSettledRef = useRef<Record<BoardKey, Set<() => void>>>({
    moodboard: new Set(), styleboard: new Set(),
  });
  const queuedBoardEditRef = useRef<Record<BoardKey, number>>({ moodboard: -1, styleboard: -1 });
  const warnedLegacyRef = useRef<Partial<Record<BoardKey, number>>>({});
  const boardLoadRevisionRef = useRef(0);
  const [savingBoard, setSavingBoard] = useState(false);

  // The transient resize model is never exposed to save, export, or history.
  const [resizeDraft, setResizeDraft] = useState<{ board: BoardKey; base: SBItem[]; items: SBItem[] } | null>(null);
  const displayItems = resizeDraft?.board === board && resizeDraft.base === items ? resizeDraft.items : items;

  function cloneSnap(arr: SBItem[]): BoardSnapshot {
    return { items: arr.map(i => ({ ...i })), canvas: canvasByBoardRef.current[boardRef.current] };
  }

  function pushHistory(snapshot: SBItem[]) {
    historyRef.current.push(cloneSnap(snapshot));
    if (historyRef.current.length > MAX_HIST) historyRef.current.shift();
    // любое новое действие обнуляет "будущее"
    redoRef.current = [];
  }

  function setItemsUndo(updater: (prev:SBItem[]) => SBItem[]) {
    const prev = itemsRef.current;
    const next = updater(prev);
    if (next === prev) return;
    markBoardEdit(boardRef.current);
    pushHistory(prev);
    itemsRef.current = next;
    setItems(next);
  }

  function undoLast() {
    const snap = historyRef.current.pop();
    if (!snap) return;
    markBoardEdit(boardRef.current);
    redoRef.current.push(cloneSnap(itemsRef.current));
    setBoardCanvas(boardRef.current, snap.canvas);
    itemsRef.current = snap.items;
    setItems(snap.items);
  }

  function redoLast() {
    const snap = redoRef.current.pop();
    if (!snap) return;
    markBoardEdit(boardRef.current);
    historyRef.current.push(cloneSnap(itemsRef.current));
    setBoardCanvas(boardRef.current, snap.canvas);
    itemsRef.current = snap.items;
    setItems(snap.items);
  }

  // canvas size per board
  const [canvasByBoard, setCanvasByBoard] = useState<{[K in BoardKey]: {w:number; h:number}}>(() => ({
    moodboard: loadCanvasSize('moodboard', { w: 3840, h: 2160 }),
    styleboard: loadCanvasSize('styleboard', { w: 3840, h: 3840 }),
  }));

  const canvasByBoardRef = useRef(canvasByBoard);

  function setBoardCanvas(targetBoard: BoardKey, size: CanvasSize) {
    if (sameCanvasSize(canvasByBoardRef.current[targetBoard], size)) return;
    const next = { ...canvasByBoardRef.current, [targetBoard]: size };
    canvasByBoardRef.current = next;
    setCanvasByBoard(next);
    try { localStorage.setItem('sb:canvas:' + targetBoard, JSON.stringify({ version: 2, ...size })); }
    catch { /* The new size is still available in this session. */ }
  }

  function finishBoardRequest(targetBoard: BoardKey) {
    boardSaveRequestsRef.current[targetBoard]--;
    if (!boardSaveRequestsRef.current[targetBoard]) {
      for (const complete of boardSaveSettledRef.current[targetBoard]) complete();
    }
  }

  function hasPendingLocalBoard(targetBoard: BoardKey) {
    if (boardEditRevisionRef.current[targetBoard] !== boardSyncedEditRevisionRef.current[targetBoard]) return true;
    try { return localStorage.getItem('sb:cloud-pending:' + targetBoard) === '1'; }
    catch { return false; }
  }

  function markBoardEdit(targetBoard: BoardKey) {
    boardEditRevisionRef.current[targetBoard]++;
    try { localStorage.setItem('sb:cloud-pending:' + targetBoard, '1'); } catch { /* Session dirty state still works. */ }
  }

  function clearPendingBoard(targetBoard: BoardKey) {
    try { localStorage.removeItem('sb:cloud-pending:' + targetBoard); } catch { /* No persistent storage. */ }
  }

  const canvas = canvasByBoard[board];
  const canvasW = canvas.w;
  const canvasH = canvas.h;

  // форма ввода привязана к активному табу
  const [formW, setFormW] = useState(canvasW.toString());
  const [formH, setFormH] = useState(canvasH.toString());


  // Состояние для тяжелых действий
  const [heavyBusy, setHeavyBusy] = useState(false);
  const [heavyAction, setHeavyAction] = useState<'collect'|'shuffle'|null>(null);
  const [heavyCooldown, setHeavyCooldown] = useState(false);
  const heavyPendingRef = useRef(false);
  const boardSelectionEpochRef = useRef(0);

  async function runHeavy(label: 'collect'|'shuffle', job: () => void) {
    if (heavyPendingRef.current) return;
    const target = label === 'collect' ? 'styleboard' : 'moodboard';
    if (boardRef.current !== target) return;
    const epoch = boardSelectionEpochRef.current;
    heavyPendingRef.current = true;
    setHeavyBusy(true);
    setHeavyAction(label);
    try {
      // Let the progress card paint, without depending on an animation frame
      // (which may be suspended) to release both layout commands.
      await new Promise<void>(resolve => {
        const timeout = window.setTimeout(resolve, 50);
        try {
          window.requestAnimationFrame(() => { resolve(); window.clearTimeout(timeout); });
        } catch { /* The timer still releases the job. */ }
      });
      if (boardRef.current === target && boardSelectionEpochRef.current === epoch) job();
    } catch (error) {
      console.error('[board layout]', error);
      showToast('Layout failed. The previous board was kept.', 'err');
    } finally {
      setHeavyBusy(false);
      setHeavyAction(null);
      setHeavyCooldown(true);
      const release = () => {
        heavyPendingRef.current = false;
        setHeavyCooldown(false);
      };
      try { window.setTimeout(release, 500); } catch { release(); }
    }
  }
  useLayoutEffect(() => {
    setFormW(canvasW.toString());
    setFormH(canvasH.toString());
  }, [board, canvasW, canvasH]);

  const W = Math.floor(canvasW / GRID);
  const H = Math.floor(canvasH / GRID);

  // Refs для актуальных значений в обработчиках событий
  const boardRef = useRef(board);
  const WRef = useRef(W);
  const HRef = useRef(H);
  useEffect(() => { boardRef.current = board; }, [board]);
  useEffect(() => { WRef.current = W; }, [W]);
  useEffect(() => { HRef.current = H; }, [H]);

  function editCanvasDimension(axis: keyof CanvasSize, value: string) {
    const digits = value.replace(/\D/g, '');
    const ratio = CANVAS_RATIO[board];
    const otherAxis = axis === 'w' ? 'h' : 'w';
    const pixels = Number(digits);
    const linked = digits && Number.isSafeInteger(pixels)
      ? String(Math.round(pixels / ratio[axis]) * ratio[otherAxis])
      : '';
    setFormW(axis === 'w' ? digits : linked);
    setFormH(axis === 'h' ? digits : linked);
  }

  function applyCanvasSize() {
    const input = { w: Number(formW), h: Number(formH) };
    const size = proportionalSize(board, Math.round(input.w / CANVAS_RATIO[board].w));
    const minimum = board === 'styleboard' ? 1920 : MIN_ARTBOARD_SIDE;
    if (![input.w, input.h].every(side => Number.isSafeInteger(side) && side >= minimum && side <= MAX_ARTBOARD_SIDE)
      || !validCanvasSize(board, size)) {
      const ratio = CANVAS_RATIO[board];
      const minSide = board === 'styleboard' ? 1920 : MIN_ARTBOARD_SIDE;
      const min = proportionalSize(board, Math.ceil(minSide / ratio.h));
      const max = proportionalSize(board, MAX_ARTBOARD_SIDE / ratio.w);
      showToast(`Canvas size must be between ${min.w} × ${min.h} and ${max.w} × ${max.h} px.`, 'err');
      return;
    }
    setFormW(String(size.w));
    setFormH(String(size.h));
    if (size.w === canvasW && size.h === canvasH) return;
    const cols = Math.floor(size.w / GRID);
    const rows = Math.floor(size.h / GRID);
    const current = itemsRef.current;
    let layout: SBItem[] | null = current;
    // Enlarging the logical canvas should not move the existing cards.
    if (!fitsCanvas(size, current)) {
      layout = board === 'moodboard' ? reflowMoodboard(current, cols, rows, moodShuffleIntensity)
        : repackLikeAuto(current, cols, rows);
    }
    if (!layout) {
      showToast('These items need a larger canvas.', 'err');
      return;
    }
    pushHistory(current);
    markBoardEdit(board);
    if (layout !== current) {
      itemsRef.current = layout;
      setItems(layout);
    }
    setBoardCanvas(board, size);
    if (!current.length || layout !== current) {
      const currentCam = cameraRef.current[board];
      setCam({ tx: currentCam.tx + (canvasW - size.w) * currentCam.scale / 2,
        ty: currentCam.ty + (canvasH - size.h) * currentCam.scale / 2 });
    }
    showToast('Canvas updated', 'ok');
  }

  const containerRef = useRef<HTMLDivElement | null>(null);
  const topChromeRef = useRef<HTMLDivElement | null>(null);
  const bottomChromeRef = useRef<HTMLDivElement | null>(null);
  const compactHudHostRef = useRef<HTMLDivElement | null>(null);
  const [chromeFrame, setChromeFrame] = useState<StageFrame | null>(null);
  const measureChromeFrame = () => {
    const stage = containerRef.current;
    return stage ? frameBetweenChrome(stage.getBoundingClientRect(),
      topChromeRef.current?.getBoundingClientRect(), bottomChromeRef.current?.getBoundingClientRect()) : null;
  };
  useLayoutEffect(() => {
    const measure = () => {
      const next = measureChromeFrame();
      setChromeFrame(previous => previous?.x === next?.x && previous?.y === next?.y
        && previous?.width === next?.width && previous?.height === next?.height ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [containerRef.current, topChromeRef.current, bottomChromeRef.current]) {
      if (element) observer.observe(element);
    }
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  const contentBounds = React.useMemo(() => getBoardViewportBounds(items, canvas), [items, canvas]);
  const { visibleTiles, viewport, mediaTileIds, overviewRects, pickTileAt } =
    useVisibleTiles(displayItems, cam, GRID, containerRef, selectedId, effectiveMediaKind, activeMediaId, contentBounds, board);
  const touchPointersRef = useRef(new Map<number, StagePoint>());
  const touchGestureRef = useRef<StageTouch | null>(null);
  const touchMovedRef = useRef(false);
  const mouseGestureRef = useRef<{ pointer: number; kind: 'pan' | 'inspect'; start: StagePoint; camera: BoardCamera } | null>(null);
  const editGestureRef = useRef<StageEdit | null>(null);
  useEffect(() => () => {
    const edit = editGestureRef.current;
    if (edit?.kind === 'resize') cancelResizeFrame(edit);
  }, []);
  const [swapTargetId, setSwapTargetId] = useState<string | null>(null);
  const focusedTileRef = useRef<string | null>(null);
  const modifiersRef = useRef({ space: false, ctrl: false });


  function resetView() {
    const frame = measureChromeFrame();
    if (!frame?.width || !frame.height) return;
    const scale = window.matchMedia('(max-width: 680px), (pointer: coarse)').matches ? 0.42 : 1;
    setCam({ scale, tx: frame.x + frame.width / 2 - canvasW * scale / 2,
      ty: frame.y + frame.height / 2 - canvasH * scale / 2 });
  }


  function zoomAt(factor: number) {
    const stage = containerRef.current;
    if (!stage?.clientWidth || !stage.clientHeight) return;
    const current = cameraRef.current[board];
    setCam(zoomAtScreenPoint(current, { x: stage.clientWidth / 2, y: stage.clientHeight / 2 },
      clamp(current.scale * factor, MIN_CAMERA_SCALE, MAX_CAMERA_SCALE)));
  }

  useLayoutEffect(() => {
    if (!initializedCameraRef.current[board] && chromeFrame?.width && chromeFrame.height) resetView();
  }, [board, chromeFrame]);

  useLayoutEffect(() => {
    if (activeMediaId && !mediaTileIds.has(activeMediaId)) {
      setActiveMediaId(current => current === activeMediaId ? null : current);
    }
    const focusedTile = focusedTileRef.current;
    if (focusedTile && !visibleTiles.some(tile => tile.id === focusedTile)) {
      if (document.activeElement === document.body) containerRef.current?.focus({ preventScroll: true });
      focusedTileRef.current = null;
    }
  }, [activeMediaId, mediaTileIds, visibleTiles]);

  // === toast ===
  type ToastKind = 'ok' | 'err';
  const [toast, setToast] = useState<{text:string; kind:ToastKind} | null>(null);
  const toastTimer = useRef<number | null>(null);
  function showToast(text:string, kind:ToastKind) {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    setToast({ text, kind });
    toastTimer.current = window.setTimeout(() => setToast(null), kind === 'err' ? 4500 : 3200) as any;
  }

  useEffect(() => {
    let active = true;
    void remoteSetupStatus().then(status => {
      if (!active) return;
      if (status?.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
      if (!status?.ready && !sessionStorage.getItem('sb:setup-dismissed')) setSetupGuideOpen(true);
    });
    return () => { active = false; };
  }, []);

  function normalizeRemoteItems(rawItems: any[], targetBoard: BoardKey): SBItem[] {
    return rawItems.map(item => ({ ...item, approved: !!item.approved, board: item.board || targetBoard })) as SBItem[];
  }

  function rememberRemoteBoard(targetBoard: BoardKey, remoteItems: SBItem[], revision: number,
    artboard?: ArtboardDimensions, metadataVersion?: 1) {
    if (revision < boardRevisionRef.current[targetBoard] || revision < boardObservedRevisionRef.current[targetBoard]) return false;
    boardRevisionRef.current[targetBoard] = revision;
    boardObservedRevisionRef.current[targetBoard] = revision;
    boardBaselineRef.current[targetBoard] = remoteItems.map(item => ({ ...item }));
    boardBaselineCanvasRef.current[targetBoard] = canvasFromCloud(targetBoard, artboard);
    if (metadataVersion === 1) cloudMetadataRef.current = metadataVersion;
    if (!boardRemoteReadyRef.current[targetBoard]) {
      boardRemoteReadyRef.current[targetBoard] = true;
      setRemoteReadyVersion(version => version + 1);
    }
    remoteReadyRef.current = true;
    return true;
  }

  function applyBoardSnapshot(targetBoard: BoardKey, nextItems: SBItem[], size?: CanvasSize) {
    if (size) setBoardCanvas(targetBoard, size);
    if (boardRef.current === targetBoard) {
      itemsRef.current = nextItems;
      setItems(nextItems);
      setItemsBoard(targetBoard);
    }
    saveBoard(targetBoard, nextItems);
  }

  function acceptRemoteSnapshot(targetBoard: BoardKey, remoteItems: SBItem[], revision: number,
    artboard?: ArtboardDimensions, metadataVersion?: 1) {
    if (!rememberRemoteBoard(targetBoard, remoteItems, revision, artboard, metadataVersion)) return;
    boardSyncedEditRevisionRef.current[targetBoard] = boardEditRevisionRef.current[targetBoard];
    clearPendingBoard(targetBoard);
    applyBoardSnapshot(targetBoard, remoteItems, canvasFromCloud(targetBoard, artboard));
  }

  function loadRemoteConflictVersion() {
    const conflict = collaborationConflict;
    if (!conflict || conflict.board !== board || !conflict.items) return;
    historyRef.current = [];
    redoRef.current = [];
    acceptRemoteSnapshot(conflict.board, conflict.items, conflict.revision, conflict.artboard, conflict.metadataVersion);
    setCollaborationConflict(null);
    showToast('Loaded the latest cloud board.', 'ok');
  }

  function showSavedConflict(targetBoard: BoardKey, error: RemoteSaveError, fallbackRevision: number) {
    if (error.status !== 409 || boardRef.current !== targetBoard) return false;
    const revision = error.revision ?? fallbackRevision;
    if (revision < boardObservedRevisionRef.current[targetBoard]) return false;
    if (error.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
    boardObservedRevisionRef.current[targetBoard] = revision;
    setCollaborationConflict({ board: targetBoard, revision,
      items: Array.isArray(error.remoteItems) ? normalizeRemoteItems(error.remoteItems, targetBoard) : null,
      artboard: error.remoteArtboard, metadataVersion: error.artboardMetadataVersion,
      message: error.message || 'A collaborator changed this board. Your local edits were preserved.' });
    return true;
  }

  function acceptSaveResult(targetBoard: BoardKey, result: RemoteSavedResult,
    sourceItems: SBItem[], sourceSize: CanvasSize, editRevision: number) {
    const remoteItems = result.items as SBItem[];
    if (!rememberRemoteBoard(targetBoard, remoteItems, result.revision, result.artboard, result.artboardMetadataVersion)) return;
    boardSyncedEditRevisionRef.current[targetBoard] = editRevision;
    const remoteSize = canvasFromCloud(targetBoard, result.artboard);
    if (boardEditRevisionRef.current[targetBoard] === editRevision) {
      clearPendingBoard(targetBoard);
      applyBoardSnapshot(targetBoard, remoteItems, remoteSize ?? sourceSize);
      setCollaborationConflict(current => current?.board === targetBoard && current.revision <= result.revision ? null : current);
      return;
    }
    // A save from an inactive board cannot overwrite newer local data for that board.
    if (boardRef.current !== targetBoard) return;
    const rebased = mergeBoardItems(sourceItems, itemsRef.current, remoteItems, targetBoard === 'moodboard' ? 0 : GUTTER);
    const dimensions = mergeCanvasSizes(sourceSize, canvasByBoardRef.current[targetBoard], remoteSize);
    if (rebased.conflicts.length || dimensions.conflict || !fitsCanvas(dimensions.size, rebased.items)) {
      setCollaborationConflict({ board: targetBoard, items: remoteItems, revision: result.revision,
        artboard: result.artboard, metadataVersion: result.artboardMetadataVersion,
        message: 'Your latest edits overlap changes saved to the cloud. Your local version is preserved.' });
      return;
    }
    applyBoardSnapshot(targetBoard, rebased.items as SBItem[], dimensions.size);
    setCollaborationConflict(current => current?.board === targetBoard && current.revision <= result.revision ? null : current);
  }

  const artboardUpgradeMessage = 'This cloud connection cannot save a board over 20,000 px. The full board is still on this device.';

  function saveOptions(targetBoard: BoardKey, size: CanvasSize, baseArtboard?: ArtboardDimensions): RemoteSaveOptions {
    const baseSize = boardBaselineCanvasRef.current[targetBoard];
    return { artboard: canvasToCloud(size), artboardMetadataVersion: cloudMetadataRef.current,
      baseArtboard: baseArtboard ?? (baseSize ? canvasToCloud(baseSize) : undefined) };
  }

  async function explicitCloudSave(targetBoard: BoardKey, conflict?: NonNullable<typeof collaborationConflict>) {
    if (savingBoard) return;
    const sourceItems = itemsRef.current.map(item => ({ ...item }));
    const currentSize = canvasByBoardRef.current[targetBoard];
    const sourceSize = containingCanvas(targetBoard, currentSize, sourceItems);
    if (!sourceSize) { showToast('These items cannot fit inside the maximum canvas size.', 'err'); return; }
    const password = conflict ? passRef.current || prompt('Database password:') || '' : prompt('Database password:') || '';
    if (!password) return;
    const revision = conflict?.revision ?? boardRevisionRef.current[targetBoard];
    const baseline = conflict ? conflict.items ?? [] : boardBaselineRef.current[targetBoard];
    const editRevision = boardEditRevisionRef.current[targetBoard];
    setSavingBoard(true);
    passRef.current = password;
    sessionStorage.setItem('sb:pass', password);
    boardSaveRequestsRef.current[targetBoard]++;
    try {
      if (!cloudMetadataRef.current) {
        const status = await remoteSetupStatus();
        if (status) cloudMetadataRef.current = status.artboardMetadataVersion;
      }
      const options = saveOptions(targetBoard, sourceSize, conflict?.artboard);
      if (needsModernArtboard(sourceSize) && options.artboardMetadataVersion !== 1) {
        showToast(artboardUpgradeMessage, 'err');
        return;
      }
      const upgraded = await upgradeIdbUrls(sourceItems, targetBoard, password);
      const result = await remoteSaveNow(targetBoard, upgraded, password, revision, baseline,
        { ...options, overwrite: !!conflict });
      acceptSaveResult(targetBoard, result, sourceItems, currentSize, editRevision);
      if (!result.artboard && !sameCanvasSize(currentSize, sourceSize)) {
        showToast('Cloud items saved. Recalc the canvas to retain its expanded size on this device.', 'ok');
      } else {
        showToast(conflict ? 'Your version was saved.' : 'Board synced to the database.', 'ok');
      }
    } catch (error) {
      const problem = error as RemoteSaveError;
      showSavedConflict(targetBoard, problem, revision);
      showToast(problem.code === 'upgrade_required' ? artboardUpgradeMessage : problem.message || 'Database sync failed.', 'err');
    } finally {
      finishBoardRequest(targetBoard);
      setSavingBoard(false);
    }
  }

  async function replaceCloudWithLocalVersion() {
    const conflict = collaborationConflict;
    if (!conflict || conflict.board !== board) return;
    await explicitCloudSave(conflict.board, conflict);
  }

  function exportApprovedDesign() {
    if (board !== 'styleboard') return;
    const markdown = approvedStyleboardMarkdown(board, itemsRef.current);
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'design.md';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Downloaded design.md', 'ok');
  }

  useEffect(() => {
    const requestedBoard = board;
    const loadRevision = ++boardLoadRevisionRef.current;
    const initialEditRevision = boardEditRevisionRef.current[requestedBoard];
    const pendingOnEntry = hasPendingLocalBoard(requestedBoard);
    const baseSize = canvasByBoardRef.current[requestedBoard];
    const localItems = itemsRef.current;
    let active = true;
    let cancelWait: (() => void) | undefined;
    const isCurrent = () => active && loadRevision === boardLoadRevisionRef.current && boardRef.current === requestedBoard;
    const loadAfterWrites = async () => {
      while (isCurrent()) {
        if (boardSaveRequestsRef.current[requestedBoard]) {
          await new Promise<void>(resolve => {
            const waiters = boardSaveSettledRef.current[requestedBoard];
            const done = () => { waiters.delete(done); cancelWait = undefined; resolve(); };
            cancelWait = done;
            waiters.add(done);
          });
          continue;
        }
        const data = await remoteLoad(requestedBoard);
        if (!isCurrent()) return null;
        // A write started while list was in flight; never hydrate its stale response.
        if (!boardSaveRequestsRef.current[requestedBoard]) return data;
      }
      return null;
    };
    void loadAfterWrites().then(data => {
      if (!isCurrent() || !data) return;
      if (data.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
      const loadedItems = normalizeRemoteItems(data.items, requestedBoard);
      if (!rememberRemoteBoard(requestedBoard, loadedItems, data.revision, data.artboard, data.artboardMetadataVersion)) return;
      const remoteSize = canvasFromCloud(requestedBoard, data.artboard);
      const currentSize = canvasByBoardRef.current[requestedBoard];
      if (pendingOnEntry && hasPendingLocalBoard(requestedBoard)) {
        // Pending data may be from another session: there is no trustworthy merge base.
        setCollaborationConflict({ board: requestedBoard, items: loadedItems, revision: data.revision,
          artboard: data.artboard, metadataVersion: data.artboardMetadataVersion,
          message: 'This device has unsaved board changes. Choose which version to keep.' });
        return;
      }
      if (boardEditRevisionRef.current[requestedBoard] !== initialEditRevision) {
        const merged = mergeBoardItems(localItems, itemsRef.current, loadedItems, requestedBoard === 'moodboard' ? 0 : GUTTER);
        const dimensions = mergeCanvasSizes(baseSize, currentSize, remoteSize);
        if (merged.conflicts.length || dimensions.conflict || !fitsCanvas(dimensions.size, merged.items)) {
          setCollaborationConflict({ board: requestedBoard, items: loadedItems, revision: data.revision,
            artboard: data.artboard, metadataVersion: data.artboardMetadataVersion,
            message: 'Local and cloud edits overlap. Your local version is preserved.' });
          return;
        }
        applyBoardSnapshot(requestedBoard, merged.items as SBItem[], dimensions.size);
        return;
      }
      acceptRemoteSnapshot(requestedBoard, loadedItems, data.revision, data.artboard, data.artboardMetadataVersion);
    }).catch(error => {
      console.warn(`[styleboard] ${requestedBoard} remote load failed; using local board`, error);
    });
    return () => { active = false; cancelWait?.(); };
  }, [board]);

  useEffect(() => {
    if (itemsBoard !== board || !boardRemoteReadyRef.current[board]) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (!active || boardRef.current !== board) return;
      try {
        if (boardSaveRequestsRef.current[board]) return;
        const data = await remotePoll(board, boardObservedRevisionRef.current[board]);
        if (!active || !data || boardRef.current !== board || boardSaveRequestsRef.current[board]) return;
        if (data.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
        if ('unchanged' in data || data.revision <= boardObservedRevisionRef.current[board]) return;
        const remoteItems = normalizeRemoteItems(data.items, board);
        if (!hasPendingLocalBoard(board)) {
          acceptRemoteSnapshot(board, remoteItems, data.revision, data.artboard, data.artboardMetadataVersion);
          setCollaborationConflict(current => current?.board === board && current.revision <= data.revision ? null : current);
        } else {
          boardObservedRevisionRef.current[board] = data.revision;
          setCollaborationConflict({ board, items: remoteItems, revision: data.revision, artboard: data.artboard,
            metadataVersion: data.artboardMetadataVersion, message: 'A collaborator updated this board. Your local edits are preserved.' });
        }
      } catch (error) {
        if (active) console.warn(`[styleboard] ${board} remote poll failed`, error);
      } finally {
        if (active) timer = window.setTimeout(poll, 5000);
      }
    };
    timer = window.setTimeout(poll, 5000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [board, itemsBoard, remoteReadyVersion]);

  useEffect(() => {
    if (itemsBoard !== board || boardRef.current !== board) return;
    saveBoard(board, items);
    if (!hasPendingLocalBoard(board) || !remoteReadyRef.current || !boardRemoteReadyRef.current[board]
      || !passRef.current || collaborationConflict?.board === board || savingBoard) return;
    const editRevision = boardEditRevisionRef.current[board];
    if (queuedBoardEditRef.current[board] === editRevision) return;
    if (needsModernArtboard(canvas) && cloudMetadataRef.current !== 1) {
      if (warnedLegacyRef.current[board] !== editRevision) {
        warnedLegacyRef.current[board] = editRevision;
        showToast(artboardUpgradeMessage, 'err');
      }
      return;
    }
    if (!fitsCanvas(canvas, items)) {
      if (warnedLegacyRef.current[board] !== editRevision) {
        warnedLegacyRef.current[board] = editRevision;
        showToast('Some items are outside the saved canvas. Use Save or Recalc to sync.', 'err');
      }
      return;
    }
    const snapshot = items.map(item => ({ ...item }));
    const baseRevision = boardRevisionRef.current[board];
    const baseItems = boardBaselineRef.current[board];
    queuedBoardEditRef.current[board] = editRevision;
    boardSaveRequestsRef.current[board]++;
    remoteSave(board, snapshot, passRef.current, baseRevision, baseItems, saveOptions(board, canvas)).then(result => {
      if (result.status === 'superseded') return;
      acceptSaveResult(board, result, snapshot, canvas, editRevision);
    }).catch(error => {
      if (boardRef.current !== board) return;
      if (showSavedConflict(board, error, baseRevision)) showToast('Board changed elsewhere. Review the conflict banner.', 'err');
      else showToast(error.code === 'upgrade_required' ? artboardUpgradeMessage : 'Cloud save failed. Use Save to retry.', 'err');
    }).finally(() => finishBoardRequest(board));
  }, [board, items, itemsBoard, canvas, collaborationConflict, savingBoard, remoteReadyVersion]);

  // Чистим undo/redo при смене борда
  useEffect(() => {
    historyRef.current = [];
    redoRef.current = [];
  }, [board]);

  // URL-флаг для очистки всего
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const shouldClear = params.get('sb') === 'clear' || params.get('sbclear') === '1';

    if (!shouldClear) return;

    params.delete('sb');
    params.delete('sbclear');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    if (!confirm('Clear both local boards and remove their cached media?')) return;
    for (const target of BOARD_KEYS) {
      markBoardEdit(target);
      boardRemoteReadyRef.current[target] = false;
    }

    // 1) localStorage
    Object.keys(localStorage).forEach(k => {
      if (k.startsWith('styleboard:')) localStorage.removeItem(k);
    });

    // 2) IndexedDB
    idbDrop().then(() => {
      console.info('[styleboard] IDB dropped via ?sb=clear');
    });

    // 2.5) забываем пароль локально
    sessionStorage.removeItem('sb:pass');
    passRef.current = null;

    // 3) локальный стейт
    itemsRef.current = [];
    setItems([]);

    // 4) попытка очистить БД (по возможности)
    (async () => {
      // спросим пароль, если его нет в сессии
      const pwd = passRef.current || sessionStorage.getItem('sb:pass') || (prompt('Password to clear remote DB (optional):') || '');
      if (pwd) {
        try {
          await Promise.all(BOARD_KEYS.map(async target => {
            const editRevision = boardEditRevisionRef.current[target];
            boardSaveRequestsRef.current[target]++;
            try {
              const result = await flushBoardToCloud(target, [], pwd);
              acceptSaveResult(target, result, [], canvasByBoardRef.current[target], editRevision);
            } finally { finishBoardRequest(target); }
          }));
          // вернём пароль в сессию (удобно для следующей записи)
          passRef.current = pwd;
          sessionStorage.setItem('sb:pass', pwd);
          remoteReadyRef.current = true;
          console.info('[styleboard] remote DB cleared');
        } catch (e) {
          console.warn('[styleboard] remote DB clear failed', e);
        }
      } else {
        console.info('[styleboard] remote DB not cleared (no password provided)');
      }
    })();


    console.info('[styleboard] storage cleared via ?sb=clear');
  }, []);

  useEffect(() => {
    if (!LOG.itemsTable) return;
    console.groupCollapsed(`[items] ${board} (count=${items.length})`);
    console.table(items.map(i => ({
      id: i.id.slice(-4),
      kind: i.kind,
      gx: i.gx, gy: i.gy, gw: i.gw, gh: i.gh,
      left: i.gx * GRID, top: i.gy * GRID,
      w: i.gw * GRID, h: i.gh * GRID
    })));
    console.groupEnd();
  }, [items, board]);

  const onBoardKey = useTileHandler((e: KeyboardEvent) => {
    const meta = e.metaKey || e.ctrlKey;
    const target = e.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      || document.querySelector('dialog[open]')) return;

    if (e.key === 'Escape') {
      clearStageGestures();
      setSelectedId(null);
      setActiveMediaId(null);
    }
    if (meta && ((e.shiftKey && e.key.toLowerCase() === 'z') || e.key.toLowerCase() === 'y')) {
      e.preventDefault();
      clearStageGestures();
      redoLast();
      return;
    }
    if (meta && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      clearStageGestures();
      undoLast();
      return;
    }

    if (meta && (e.key === '+' || e.key === '=')) {
      e.preventDefault();
      zoomAt(1.1);
    } else if (meta && e.key === '-') {
      e.preventDefault();
      zoomAt(1 / 1.1);
    } else if (meta && e.key === '0') {
      e.preventDefault();
      resetView();
    }
    const current = itemsRef.current;
    if (!meta && e.key.toLowerCase() === 'a' && current.length) {
      const id = current.find(item => item.id === selectedId)?.id ?? current[current.length - 1].id;
      setItemsUndo(arr => arr.map(item => item.id === id ? { ...item, approved: !item.approved } : item));
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (e.repeat) return;
      const item = current.find(tile => tile.id === selectedId) ?? current[current.length - 1];
      if (item) deleteTile(item.id);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', onBoardKey);
    return () => window.removeEventListener('keydown', onBoardKey);
  }, [onBoardKey]);

  // Combine high-frequency trackpad events into one stage-local camera update per frame.
  useEffect(() => {
    const stage = containerRef.current;
    if (!stage) return;
    let frame = 0;
    let bounds: DOMRect | undefined;
    let events: { point: StagePoint; delta: number }[] = [];
    function flush() {
      frame = 0;
      const batch = events;
      events = [];
      let next = cameraRef.current[board];
      for (const { point, delta } of batch) {
        next = zoomAtScreenPoint(next, point,
          clamp(next.scale * Math.exp(-delta * 0.0015), MIN_CAMERA_SCALE, MAX_CAMERA_SCALE));
      }
      setCam(next);
    }
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      if (editGestureRef.current || touchGestureRef.current || mouseGestureRef.current?.kind === 'pan') return;
      if (!frame || !bounds) bounds = stage.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      events.push({ point: stagePoint(event.clientX, event.clientY, bounds), delta: event.deltaY * unit });
      if (!frame) frame = requestAnimationFrame(flush);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(frame);
    };
  }, [board]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const editing = !!target?.closest('input, textarea, select, button, a, [contenteditable]:not([contenteditable="false"])')
        || !!document.querySelector('dialog[open]');
      const held = event.type === 'keydown';
      if (event.code === 'Space' && (!held || !editing)) {
        modifiersRef.current.space = held;
        setSpaceHeld(held);
        if (held) event.preventDefault();
      }
      modifiersRef.current.ctrl = event.ctrlKey;
      setCtrlHeld(event.ctrlKey);
    };
    const reset = () => {
      modifiersRef.current = { space: false, ctrl: false };
      setSpaceHeld(false);
      setCtrlHeld(false);
    };
    window.addEventListener('keydown', onKey, { passive: false });
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', reset);
    };
  }, []);

  async function addUrl(u: string) {
    const trimmed = u.trim();
    if (!trimmed) return;

    const kind = detectKind(trimmed);

    // перевод в клетки с привязкой к 16px
    let gw:number, gh:number;
    let s: {w:number; h:number} | null = null;
    if (kind === 'site' || kind === 'video') {
      gw = Math.ceil(TILE_IFRAME_W);  // 90
      gh = Math.ceil(TILE_IFRAME_H);  // 68
    } else {
      s = await probeImage(trimmed);
      const capped = capToMaxSide(s.w, s.h);
      ({ gw, gh } = cellsFromPxNoCrop(capped.w, capped.h));
      if (kind === 'image') {
        console.log('[img dims]', { orig: s, capped, ratio: round2((capped.w)/(capped.h)), cells: {gw,gh} });
      }
    }

    setItemsUndo(prev => {
      const curBoard = boardRef.current;
      const curW = WRef.current, curH = HRef.current;
      if (curBoard === 'moodboard') {
        const it: SBItem = {
          id: uid(),
          url: trimmed,
          kind,            // 'image' ИЛИ 'video'
          gx: 0, gy: 0, gw, gh,
          approved: false,
          // ▼ нат. размер — важен для getAspect()
          natW: s?.w, natH: s?.h, natR: (s && s.w > 0 && s.h > 0) ? (s.w/s.h) : undefined,
          board: boardRef.current,
        };
        const laid = reflowMoodboard([...prev, it], curW, curH, moodShuffleIntensity);
        if (!laid) { showToast('Canvas is full. Increase its size before adding more items.', 'err'); return prev; }
        showToast('Added', 'ok');
        // Для изображений из URL добавляем натуральные размеры асинхронно
        if (kind === 'image') {
          fetch(trimmed)
            .then(response => response.blob())
            .then(blob => assignNatSizeToItem(it, blob))
            .catch(() => { /* игнорируем ошибки */ });
        }
        selectAddedItem(it.id);
        return laid;
      }

      // — styleboard: только snake-packed, без site-спец.логики —
      // gw/gh уже посчитаны (для image/video — через cellsFromPxNoCrop)
      console.time('place');
      const pos = placeTile(prev, gw, gh, curW, curH, GUTTER);
      console.timeEnd('place');
      if (!pos) { console.warn('[styleboard] no space'); showToast('Canvas size is limited', 'err'); return prev; }
      const it: SBItem = { id: uid(), url: trimmed, kind, gx: pos.gx, gy: pos.gy, gw, gh, approved: false, board: boardRef.current };
      showToast('Added', 'ok');
      if (LOG.placement) {
        const idx = prev.length + 1;
        console.log(`#${idx} ${kind} ${gw}x${gh} gx=${pos.gx} gy=${pos.gy} px=(${pos.gx*GRID},${pos.gy*GRID})`);
      }
      const next = [...prev, it];
      selectAddedItem(it.id);
      return next;
    });
  }



  function switchBoard(nextBoard: BoardKey) {
    if (nextBoard === board) return;
    clearStageGestures();
    setSelectedId(null);
    setActiveMediaId(null);
    saveBoard(board, itemsRef.current);
    ++boardSelectionEpochRef.current;
    boardRef.current = nextBoard;
    boardRemoteReadyRef.current[nextBoard] = false;
    const localItems = loadBoard(nextBoard);
    itemsRef.current = localItems;
    setItemsBoard(nextBoard);
    setItems(localItems);
    historyRef.current = [];
    redoRef.current = [];
    setBoard(nextBoard);
  }

  async function saveBoardToCloud() {
    const targetBoard = boardRef.current;
    if (!boardRemoteReadyRef.current[targetBoard] && !confirm('The cloud board has not been verified. Replace it with the current local board?')) return;
    await explicitCloudSave(targetBoard);
  }

  const notifyTileAction = useTileHandler(showToast);
  const deleteTile = useTileHandler((id: string) => {
    const target = itemsRef.current.find(item => item.id === id);
    if (!target) return;
    if (target.approved) {
      showToast('Unapprove this item before deleting it.', 'err');
      return;
    }
    if (!window.confirm('Delete this item?')) return;
    onActiveMediaChange(id, false);
    setItemsUndo(items => {
      const next = items.filter(item => item.id !== id);
      return board === 'moodboard' ? reflowMoodboard(next, W, H, moodShuffleIntensity) ?? next : next;
    });
  });
  const swapTiles = useTileHandler((sourceId: string, targetId: string) => {
    setItemsUndo(items => {
      const source = items.find(item => item.id === sourceId);
      const target = items.find(item => item.id === targetId);
      if (!source || !target || source === target) return items;
      return items.map(item => {
        const slot = item === source ? target : item === target ? source : null;
        return slot ? { ...item, gx: slot.gx, gy: slot.gy, gw: slot.gw, gh: slot.gh } : item;
      });
    });
  });
  const updateMediaView = useTileHandler((id: string, mediaView: NonNullable<SBItem['mediaView']>) => {
    setItemsUndo(items => items.map(item => item.id === id ? { ...item, mediaView } : item));
  });
  const approveTile = useTileHandler((id: string) => setItemsUndo(arr =>
    arr.map(item => item.id === id ? { ...item, approved: !item.approved } : item)
  ));
  const beginTileResize = useTileHandler((
    event: React.PointerEvent<HTMLElement>, id: string, horizontal?: 'left' | 'right', vertical?: 'up' | 'down',
  ) => {
    const stage = containerRef.current;
    if (!stage || event.button !== 0 || !event.isPrimary || modifiersRef.current.space
      || modifiersRef.current.ctrl || event.ctrlKey || editGestureRef.current || touchPointersRef.current.size) return;
    event.preventDefault();
    event.stopPropagation();
    const base = itemsRef.current;
    const limits = editableResizeBounds(base, W, H, board);
    if (!limits) {
      showToast('Saved tiles exceed the editable canvas bounds. Recalc the canvas before resizing.', 'err');
      return;
    }
    stage.setPointerCapture(event.pointerId);
    editGestureRef.current = { kind: 'resize', pointer: event.pointerId, id, horizontal, vertical,
      start: stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()),
      unit: GRID * cameraRef.current[board].scale, dx: 0, dy: 0,
      appliedX: 0, appliedY: 0, frame: null, latest: null, board, base, draft: base, ...limits };
  });

  const beginTileSwap = useTileHandler((
    event: React.PointerEvent<HTMLElement>, id: string, fromButton: boolean, onMode: (moving: boolean) => void,
  ) => {
    const stage = containerRef.current;
    if (!stage || event.button !== 0 || !event.isPrimary || modifiersRef.current.space
      || modifiersRef.current.ctrl || event.ctrlKey || editGestureRef.current || touchPointersRef.current.size) return;
    event.preventDefault();
    event.stopPropagation();
    stage.setPointerCapture(event.pointerId);
    setSelectedId(id);
    editGestureRef.current = { kind: 'swap', pointer: event.pointerId, id, fromButton, onMode, dragging: false,
      start: stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()) };
  });

  function selectStageTile(point: StagePoint) {
    setSelectedId(pickTileAt(point)?.id ?? null);
  }

  function onStagePointerDownCapture(event: React.PointerEvent<HTMLDivElement>) {
    if ((event.target as Element).closest('.sb-compact-tile-hud')) return;
    if (mouseGestureRef.current || editGestureRef.current) return;
    if (event.pointerType === 'touch') return;
    const pan = event.button === 1 || (event.button === 0
      && (modifiersRef.current.space || modifiersRef.current.ctrl || event.ctrlKey));
    if (!pan) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = event.currentTarget;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
    mouseGestureRef.current = { pointer: event.pointerId, kind: pan ? 'pan' : 'inspect', camera: cameraRef.current[board],
      start: stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()) };
    if (pan) stage.style.cursor = 'grabbing';
  }

  function onStagePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (target.closest('button, a, input, textarea, select, video, [role="menu"]')
      || editGestureRef.current || mouseGestureRef.current) return;
    const stage = event.currentTarget;
    const point = stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect());
    if (event.pointerType !== 'touch') {
      if (event.button !== 0 || target.closest('.sb-tile')) return;
      stage.focus({ preventScroll: true });
      stage.setPointerCapture(event.pointerId);
      mouseGestureRef.current = { pointer: event.pointerId, kind: 'inspect', start: point,
        camera: cameraRef.current[board] };
      return;
    }
    const points = touchPointersRef.current;
    if (points.size >= 2) return;
    event.preventDefault();
    stage.setPointerCapture(event.pointerId);
    points.set(event.pointerId, point);
    const camera = cameraRef.current[board];
    if (points.size === 1) {
      touchMovedRef.current = false;
      touchGestureRef.current = { kind: 'pan', start: point, camera };
    } else {
      touchMovedRef.current = true;
      const [a, b] = Array.from(points.values());
      const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      touchGestureRef.current = { kind: 'pinch', camera, world: screenToWorld(center, camera),
        distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
    }
  }

  function updateResizeDraft(edit: StageResize, point: StagePoint) {
    const dx = edit.horizontal ? Math.round((point.x - edit.start.x) / edit.unit) : 0;
    const dy = edit.vertical ? Math.round((point.y - edit.start.y) / edit.unit) : 0;
    if (dx === edit.dx && dy === edit.dy) return;
    edit.dx = dx;
    edit.dy = dy;
    const shared = edit.board === 'moodboard';
    const result = computeResizeDraft(edit.base, edit.id, edit.horizontal, edit.vertical, dx, dy,
      edit.columns, edit.rows, shared, shared ? 0 : GUTTER);
    if (edit.appliedX === result.appliedX && edit.appliedY === result.appliedY) return;
    edit.appliedX = result.appliedX;
    edit.appliedY = result.appliedY;
    edit.draft = result.next;
  }

  function cancelResizeFrame(edit: StageResize) {
    if (edit.frame !== null) cancelAnimationFrame(edit.frame);
    edit.frame = null;
    edit.latest = null;
  }

  function queueResizeDraft(edit: StageResize, point: StagePoint) {
    edit.latest = point;
    if (edit.frame !== null) return;
    edit.frame = requestAnimationFrame(() => {
      const current = edit.latest;
      edit.latest = null;
      edit.frame = null;
      if (!current || editGestureRef.current !== edit) return;
      if (edit.board !== boardRef.current || itemsRef.current !== edit.base) {
        clearStageGestures();
        showToast('The board changed during resize. Please try again.', 'err');
        return;
      }
      const previous = edit.draft;
      updateResizeDraft(edit, current);
      if (edit.draft !== previous) setResizeDraft(edit.draft === edit.base ? null
        : { board: edit.board, base: edit.base, items: edit.draft });
    });
  }

  function onStagePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const edit = editGestureRef.current;
    const mouse = mouseGestureRef.current;
    const points = touchPointersRef.current;
    if (edit?.pointer !== event.pointerId && mouse?.pointer !== event.pointerId && !points.has(event.pointerId)) return;
    const point = stagePoint(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
    if (edit?.pointer === event.pointerId) {
      if (edit.kind === 'resize') {
        if (edit.board !== boardRef.current || itemsRef.current !== edit.base) {
          endStagePointer(event, true);
          showToast('The board changed during resize. Please try again.', 'err');
          return;
        }
        queueResizeDraft(edit, point);
      } else {
        if (!edit.dragging && Math.hypot(point.x - edit.start.x, point.y - edit.start.y) < 4) return;
        if (!edit.dragging) { edit.dragging = true; edit.onMode(true); }
        const target = pickTileAt(point);
        setSwapTargetId(target && target.id !== edit.id ? target.id : null);
      }
      return;
    }
    if (mouse?.pointer === event.pointerId) {
      if (mouse.kind === 'pan') setCam({ tx: mouse.camera.tx + point.x - mouse.start.x,
        ty: mouse.camera.ty + point.y - mouse.start.y });
      return;
    }
    event.preventDefault();
    points.set(event.pointerId, point);
    const gesture = touchGestureRef.current;
    if (!gesture) return;
    if (points.size === 2 && gesture.kind === 'pinch') {
      const [a, b] = Array.from(points.values());
      const scale = clamp(gesture.camera.scale * Math.hypot(a.x - b.x, a.y - b.y) / gesture.distance,
        MIN_CAMERA_SCALE, MAX_CAMERA_SCALE);
      setCam({ scale, tx: (a.x + b.x) / 2 - gesture.world.x * scale,
        ty: (a.y + b.y) / 2 - gesture.world.y * scale });
    } else if (points.size === 1 && gesture.kind === 'pan') {
      const dx = point.x - gesture.start.x, dy = point.y - gesture.start.y;
      if (!touchMovedRef.current && Math.hypot(dx, dy) < 5) return;
      touchMovedRef.current = true;
      setCam({ tx: gesture.camera.tx + dx, ty: gesture.camera.ty + dy });
    }
  }

  function endStagePointer(event: React.PointerEvent<HTMLDivElement>, cancelled = false) {
    const edit = editGestureRef.current;
    const mouse = mouseGestureRef.current;
    const points = touchPointersRef.current;
    if (edit?.pointer !== event.pointerId && mouse?.pointer !== event.pointerId && !points.has(event.pointerId)) return;
    const stage = event.currentTarget;
    const point = stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect());
    if (edit?.pointer === event.pointerId) {
      editGestureRef.current = null;
      if (edit.kind === 'resize') {
        cancelResizeFrame(edit);
        setResizeDraft(null);
        if (!cancelled && edit.board === boardRef.current && itemsRef.current === edit.base) {
          updateResizeDraft(edit, point);
          const changed = edit.draft.some((tile, index) => {
            const original = edit.base[index];
            return tile.gx !== original.gx || tile.gy !== original.gy
              || tile.gw !== original.gw || tile.gh !== original.gh;
          });
          if (changed) setItemsUndo(current => current === edit.base ? edit.draft : current);
        } else if (!cancelled) {
          showToast('The board changed during resize. Please try again.', 'err');
        }
      } else {
        setSwapTargetId(null);
        if (!cancelled) {
          const moved = edit.dragging || Math.hypot(point.x - edit.start.x, point.y - edit.start.y) >= 4;
          if (moved) {
            if (!edit.dragging) edit.onMode(true);
            const target = pickTileAt(point);
            if (target && target.id !== edit.id) swapTiles(edit.id, target.id);
          } else if (edit.fromButton) edit.onMode(false);
        }
      }
    } else if (mouse?.pointer === event.pointerId) {
      mouseGestureRef.current = null;
      stage.style.removeProperty('cursor');
      if (!cancelled && mouse.kind === 'inspect' && Math.hypot(point.x - mouse.start.x, point.y - mouse.start.y) < 4) {
        selectStageTile(point);
      }
    } else {
      const gesture = touchGestureRef.current;
      points.delete(event.pointerId);
      if (points.size === 1) {
        const [start] = Array.from(points.values());
        touchGestureRef.current = { kind: 'pan', start, camera: cameraRef.current[board] };
      } else {
        touchGestureRef.current = null;
        if (!cancelled && !touchMovedRef.current && gesture?.kind === 'pan'
          && Math.hypot(point.x - gesture.start.x, point.y - gesture.start.y) < 5) {
          stage.focus({ preventScroll: true });
          selectStageTile(point);
        }
      }
    }
    if (stage.hasPointerCapture(event.pointerId)) stage.releasePointerCapture(event.pointerId);
  }

  function clearStageGestures() {
    const stage = containerRef.current;
    const pointers = Array.from(touchPointersRef.current.keys());
    if (editGestureRef.current) {
      pointers.push(editGestureRef.current.pointer);
      if (editGestureRef.current.kind === 'resize') cancelResizeFrame(editGestureRef.current);
    }
    if (mouseGestureRef.current) pointers.push(mouseGestureRef.current.pointer);
    touchPointersRef.current.clear();
    touchGestureRef.current = null;
    editGestureRef.current = null;
    mouseGestureRef.current = null;
    setResizeDraft(null);
    setSwapTargetId(null);
    stage?.style.removeProperty('cursor');
    for (const id of pointers) {
      if (stage?.hasPointerCapture(id)) stage.releasePointerCapture(id);
    }
  }

  const clipStart = worldToScreen({ x: contentBounds.x, y: contentBounds.y }, cam);
  const clipEnd = worldToScreen({ x: contentBounds.x + contentBounds.width,
    y: contentBounds.y + contentBounds.height }, cam);
  const artboardClip = `inset(${Math.max(0, clipStart.y)}px ${Math.max(0, viewport.width - clipEnd.x)}px ${Math.max(0, viewport.height - clipEnd.y)}px ${Math.max(0, clipStart.x)}px)`;

  return (
    <div className="sb-app bg-black text-neutral-200 select-none" data-theme="dark"
      style={chromeFrame ? { '--sb-frame-top': `${chromeFrame.y}px` } as React.CSSProperties : undefined}>
      <div className="sb-editor-chrome">
        <div className="sb-editor-top" ref={topChromeRef}>
          <Glass variant="clear" className="sb-toolbar-material sb-toolbar-position">
      <Toolbar
        className="sb-toolbar"
        aria-label="Workspace controls"
        items={[
          <SegmentedControl
            className="sb-tabs"
            aria-label="Boards"
            items={[{ value: 'moodboard', label: 'Moodboard' }, { value: 'styleboard', label: 'Styleboard' }]}
            value={board}
            onValueChange={value => switchBoard(value as BoardKey)}
            size="lg"
          />,
          <div className="sb-canvas-size" role="group" aria-label="Canvas size">
            <Input value={formW} aria-label="Canvas width" onValueChange={value => editCanvasDimension('w', value)} trailing="px" inputMode="numeric" className="sb-canvas-size-input" />
            <StyleboardIcon name="x" />
            <Input value={formH} aria-label="Canvas height" onValueChange={value => editCanvasDimension('h', value)} trailing="px" inputMode="numeric" className="sb-canvas-size-input" />
          </div>,
          <Button size="sm" className="sb-recalc-button" tint="#f4cb65" aria-label="Recalc canvas size" onClick={applyCanvasSize}>Recalc</Button>,
          <Glass className="sb-zoom-control" role="group" aria-label="Canvas zoom">
            <button type="button" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.1)}><StyleboardIcon name="zoomOut" /></button>
            <output aria-label="Zoom level">{scale < 0.01 ? Math.round(scale * 10000) / 100 : Math.round(scale * 100)}%</output>
            <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.1)}><StyleboardIcon name="zoomIn" /></button>
          </Glass>,
          [{ label: 'Board storage', icon: <StyleboardIcon name="settings" />, onSelect: () => setSetupGuideOpen(true) }],
        ]}
      />

      </Glass>
        </div>
        <div className="sb-editor-bottom" ref={bottomChromeRef}>
          <Glass variant="clear" className="sb-toolbar-material sb-dock-position">
      <Toolbar
        className="sb-tool-dock"
        aria-label="Board tools"
        items={[
          <div className="sb-add-media-slot">
            <Button className="sb-add-media-button" {...{ popovertarget: 'sb-add-media-options' }} onClick={event => {
              const anchor = event.currentTarget.getBoundingClientRect();
              const dockTop = event.currentTarget.closest('.sb-dock-position')?.getBoundingClientRect().top ?? anchor.top;
              const popover = mediaPopoverRef.current;
              popover?.style.setProperty('--sb-menu-left', `${anchor.left}px`);
              popover?.style.setProperty('--sb-menu-bottom', `${window.innerHeight - dockTop + 4}px`);
              popover?.style.setProperty('--sb-menu-trigger-width', `${anchor.width}px`);
            }}>
              <span className="sb-menu-add-label"><span>Add media</span><StyleboardIcon name="chevronDown" /></span>
            </Button>
            <div ref={mediaPopoverRef} id="sb-add-media-options" {...{ popover: 'auto' }} className="sb-media-popover" role="group" aria-label="Add media options">
              <Glass variant="regular" className="sb-media-popover-surface">
                <button type="button" onClick={() => { mediaPopoverRef.current?.hidePopover(); mediaFileInputRef.current?.click(); }}><StyleboardIcon name="image" /> Upload image or video</button>
                <button type="button" onClick={() => { mediaPopoverRef.current?.hidePopover(); void pasteImageFromClipboard(); }}><StyleboardIcon name="clipboard" /> Paste image from clipboard</button>
              </Glass>
            </div>
            <input ref={mediaFileInputRef} type="file" accept="image/*,video/mp4,video/webm,video/ogg,video/quicktime" hidden onChange={async event => { const input = event.currentTarget; const file = input.files?.[0]; input.value = ''; if (file) await addImageBlob(file); }} />
          </div>,
          [{ label: 'Paste link from clipboard', icon: <StyleboardIcon name="link" />, onSelect: pasteLinkFromClipboard }],
          board === 'styleboard'
            ? [{ label: heavyBusy ? 'Collecting…' : 'Collect', icon: <StyleboardIcon name="combine" />, disabled: heavyBusy || heavyCooldown, onSelect: () => runHeavy('collect', collectFill) }]
            : [{ label: heavyBusy ? 'Shuffling…' : 'Shuffle', icon: <span className="sb-shuffle-button-label"><StyleboardIcon name="shuffle" />{heavyBusy ? 'Shuffling…' : 'Shuffle'}</span>, disabled: heavyBusy || heavyCooldown, onSelect: shuffleFill }],
          board === 'moodboard' && <Glass className="sb-intensity-control" role="group" aria-label="Shuffle intensity">
            <button type="button" aria-label="Decrease shuffle intensity by 10" disabled={moodShuffleIntensity === 0} onClick={() => { setIntensityDraft(null); setMoodShuffleIntensity(value => Math.max(0, value - 10)); }}><StyleboardIcon name="minus" /></button>
            <input type="text" inputMode="numeric" aria-label="Shuffle intensity value" value={intensityDraft ?? String(moodShuffleIntensity)} onChange={event => setIntensityDraft(event.currentTarget.value)} onBlur={event => { if (intensityDraft !== null) commitIntensityDraft(event.currentTarget.value); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
            <button type="button" aria-label="Increase shuffle intensity by 10" disabled={moodShuffleIntensity === 100} onClick={() => { setIntensityDraft(null); setMoodShuffleIntensity(value => Math.min(100, value + 10)); }}><StyleboardIcon name="plus" /></button>
          </Glass>,
          ...(board === 'styleboard' ? [[{ label: 'Export approved Styleboard references', icon: <StyleboardIcon name="download" />, disabled: !items.some(item => item.approved && /^https?:\/\//i.test(item.url)), onSelect: exportApprovedDesign }]] : []),
          <Button size="sm" className="sb-reset-button" onClick={resetView}>Reset view</Button>,
          <Button className="sb-glisse-save" aria-label={savingBoard ? 'Saving board to database' : 'Save board to database'} title={savingBoard ? 'Saving board' : 'Save board to database'} disabled={savingBoard} aria-busy={savingBoard} onClick={saveBoardToCloud} tint="#30d158" loading={savingBoard}>Save</Button>,
        ]}
      />

      </Glass>
        </div>
      </div>

      <div
        ref={containerRef}
        className="sb-canvas-viewport"
        data-glisse-backdrop=""
        data-resize-active={resizeDraft?.board === board && resizeDraft.base === items ? '' : undefined}
        tabIndex={0}
        role="region"
        aria-label="Artboard viewport"
        onFocusCapture={event => {
          focusedTileRef.current = (event.target as HTMLElement).closest<HTMLElement>('[data-tile-id]')?.dataset.tileId ?? null;
        }}
        onBlurCapture={event => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)
            && !compactHudHostRef.current?.contains(event.relatedTarget)) focusedTileRef.current = null;
        }}
        onContextMenu={event => { if (modifiersRef.current.ctrl || event.ctrlKey) event.preventDefault(); }}
        onPointerDownCapture={onStagePointerDownCapture}
        onPointerDown={onStagePointerDown}
        onPointerMove={onStagePointerMove}
        onPointerUp={event => endStagePointer(event)}
        onPointerCancel={event => endStagePointer(event, true)}
        onLostPointerCapture={event => endStagePointer(event, true)}

      >
        <div className="sb-artboard-surface" style={{ clipPath: artboardClip }}>
          <div className="sb-canvas-window" aria-hidden="true"
            style={{
              backgroundImage: GRID * scale < 4 ? 'none' : undefined,
              backgroundSize: `${GRID * scale}px ${GRID * scale}px`,
              backgroundPosition: `${tx}px ${ty}px`,
              '--grid-dot': `${scale}px`,
            } as React.CSSProperties} />
          <ViewportOverview rects={overviewRects} width={viewport.width} height={viewport.height} />
          <div className="sb-canvas absolute left-0 top-0" style={{
            transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
            transformOrigin: '0 0',
            '--tile-px': `${1 / scale}px`, '--tile-inverse-scale': 1 / scale,
            '--sb-hud-inset-screen': TILE_HUD_INSET,
            '--sb-hud-gap': `${TILE_HUD_GAP}px`,
            '--sb-hud-button-size': `${TILE_HUD_BUTTON}px`,
          } as React.CSSProperties}>
            {visibleTiles.map(it => (
              <Tile
                key={it.id}
                item={it}
                spaceHeld={spaceHeld}
                ctrlHeld={ctrlHeld}
                isMoodboard={board === 'moodboard'}
                onDelete={deleteTile}
                onApprove={approveTile}
                onMediaView={updateMediaView}
                selected={selectedId === it.id}
                swapTarget={swapTargetId === it.id}
                compactHud={!tileHudFits(it.gw * GRID * scale, it.gh * GRID * scale, board === 'styleboard' ? scale : 0)}
                canResize={Math.min(it.gw, it.gh) * GRID * scale >= TILE_RESIZE_MIN_SIDE}
                compactHudAnchor={selectedId === it.id && chromeFrame ? placeCompactTileControls({
                  ...worldToScreen(itemWorldRect(it), cam), width: it.gw * GRID * scale, height: it.gh * GRID * scale,
                }, chromeFrame) : undefined}
                compactHudHostRef={compactHudHostRef}
                notify={notifyTileAction}
                mediaAllowed={mediaTileIds.has(it.id)}
                mediaActive={activeMediaId === it.id}
                onActiveMediaChange={onActiveMediaChange}
                onSelect={setSelectedId}
                onStartSwap={beginTileSwap}
                onStartResize={beginTileResize}
              />
            ))}
          </div>
        </div>

        {/* Keep empty-state help centered in the visible viewport, independent of board zoom. */}
        {items.length === 0 && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center">
            <div className="sb-empty">
              <strong className="sb-empty-title">Paste an image or link to add your first item</strong>
              <span><kbd className="sb-kbd">Ctrl/Cmd + V</kbd> Paste an image, image link, or video link</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + Z</kbd> Undo</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + Shift + Z</kbd> or <kbd className="sb-kbd">Ctrl + Y</kbd> Redo</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + +</kbd> Zoom in</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + −</kbd> Zoom out</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + 0</kbd> Reset view</span>
              <span><kbd className="sb-kbd">Space</kbd> or <kbd className="sb-kbd">Ctrl</kbd> + drag to pan</span>
              <span><kbd className="sb-kbd">Ctrl/Cmd + scroll</kbd> Zoom at cursor</span>
              <span><kbd className="sb-kbd">A</kbd> Approve the selected or last item</span>
              <span><kbd className="sb-kbd">Delete</kbd> or <kbd className="sb-kbd">Backspace</kbd> Remove the selected or last item</span>
            </div>
          </div>
        )}
      </div>

      <div className="sb-compact-hud-layer" ref={compactHudHostRef} />

      {collaborationConflict?.board === board && (
        <Glass variant="regular" className="sb-conflict-banner" role="alert">
          <div><strong>Cloud changes need review</strong><p>{collaborationConflict.message}</p></div>
          <div className="sb-conflict-actions">
            {collaborationConflict.items && <Button size="sm" onClick={loadRemoteConflictVersion}>Use cloud version</Button>}
            <Button size="sm" variant="filled" disabled={savingBoard} loading={savingBoard} onClick={replaceCloudWithLocalVersion}>Replace cloud with mine</Button>
          </div>
        </Glass>
      )}

      <BoardStorageDialog open={setupGuideOpen} onClose={() => {
        sessionStorage.setItem('sb:setup-dismissed', '1');
        setSetupGuideOpen(false);
      }} />

      {(heavyBusy || toast) && (
        <div className="sb-feedback-layer">
          {heavyBusy && (
          <Glass variant="regular" className="sb-progress-card" role="status">
            <span className="sb-progress-label">{heavyAction === 'collect' ? 'Collecting your board' : 'Shuffling your board'}</span>
            <Progress aria-label={heavyAction === 'collect' ? 'Collecting board' : 'Shuffling board'} />
          </Glass>
          )}
      {toast && (
        <Glass variant="regular" className={`sb-toast ${toast.kind === 'ok' ? 'sb-toast-success' : 'sb-toast-error'}`} role={toast.kind === 'err' ? 'alert' : 'status'} aria-live={toast.kind === 'err' ? 'assertive' : 'polite'} aria-atomic="true">
          {toast.text}
        </Glass>
      )}
        </div>
      )}
    </div>
  );
}


const Tile = React.memo(function Tile({
  item, onDelete, onApprove, onMediaView, spaceHeld, ctrlHeld, isMoodboard,
  selected, swapTarget, compactHud, canResize, compactHudAnchor, compactHudHostRef, notify,
  mediaAllowed, mediaActive, onActiveMediaChange, onSelect, onStartResize, onStartSwap
}: {
  item: SBItem;
  onDelete: (id:string)=>void;
  onApprove: (id:string)=>void;
  onMediaView: (id: string, view: NonNullable<SBItem['mediaView']>) => void;
  spaceHeld: boolean;
  ctrlHeld: boolean;
  isMoodboard: boolean;
  selected: boolean;
  swapTarget: boolean;
  compactHud: boolean;
  canResize: boolean;
  compactHudAnchor?: StageFrame;
  compactHudHostRef: React.RefObject<HTMLDivElement | null>;
  notify: (text: string, kind: 'ok' | 'err') => void;
  mediaAllowed: boolean;
  mediaActive: boolean;
  onActiveMediaChange: (id: string, active: boolean) => void;
  onSelect: (id: string) => void;
  onStartResize: (event: React.PointerEvent<HTMLElement>, id: string, horizontal?: 'left' | 'right', vertical?: 'up' | 'down') => void;
  onStartSwap: (event: React.PointerEvent<HTMLElement>, id: string, fromButton: boolean, onMode: (moving: boolean) => void) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [mediaDraft, setMediaDraft] = useState<SBItem['mediaView']>();
  const mediaDrag = useRef<{ pointer: number; x: number; y: number; view: NonNullable<SBItem['mediaView']>; next?: NonNullable<SBItem['mediaView']> } | null>(null);
  const view = mediaDraft ?? item.mediaView ?? { zoom: 100, x: 0, y: 0 };
  const mediaZoom = view.zoom;
  const setMediaZoom = (change: (zoom: number) => number) => onMediaView(item.id, { ...view, zoom: change(mediaZoom) });
  const [videoFailed, setVideoFailed] = useState(false);
  const kind = effectiveMediaKind(item);
  const mediaTransform = { transform: `translate(${view.x}%, ${view.y}%) scale(${mediaZoom / 100})` };
  const [hovered, setHovered] = useState(false);
  const iframeActive = kind === 'site' && mediaActive;
  const [idbSource, setIdbSource] = useState<{ url: string; src: string | null } | null>(null);
  const localImage = kind === 'image' && isIdbUrl(item.url);
  const resolvedSrc = localImage ? (idbSource?.url === item.url ? idbSource.src : null) : item.url;
  const imageUnavailable = localImage && idbSource?.url === item.url && idbSource.src === null;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeScrollCleanupRef = useRef<(() => void) | null>(null);

  const [dragMode, setDragMode] = useState<'move' | 'pan' | null>(null);
  const moveMode = selected && dragMode === 'move';
  const panMode = selected && dragMode === 'pan';
  useEffect(() => { if (!selected) setDragMode(null); }, [selected]);

  function startTileSwap(event: React.PointerEvent<HTMLElement>, fromButton: boolean) {
    onStartSwap(event, item.id, fromButton, moving => {
      setDragMode(mode => moving ? 'move' : mode === 'move' ? null : 'move');
    });
  }

  const pendingLinkCopy = useRef<string | null>(null);
  const compactControlsRef = useRef<HTMLDivElement | null>(null);
  async function copyMedia() {
    const url = item.url;
    if (pendingLinkCopy.current === url) {
      pendingLinkCopy.current = null;
      const result = await copyTileLink(url);
      if (result === 'url') notify('Link copied', 'ok');
      else notify('Could not copy the link.', 'err');
      return;
    }
    const result = await copyTileMedia({
      kind, url, resolveLocalBlob: isIdbUrl(url) ? () => idbGetBlob(idFromIdbUrl(url)) : undefined,
    });
    if (result === 'media') notify('Media copied', 'ok');
    else if (result === 'url') notify('Link copied', 'ok');
    else if (result === 'url-retry') {
      pendingLinkCopy.current = url;
      notify('Could not copy the media. Use Copy again to copy its link.', 'err');
    } else notify('Could not copy this media.', 'err');
  }

  const scrollKey = `sb:iframeScroll:${item.url}`;

  useLayoutEffect(() => {
    setLoaded(false);
    setVideoFailed(false);
  }, [item.url, kind, mediaAllowed]);

  useEffect(() => {
    setIdbSource(null);
    if (!mediaAllowed || !localImage) return;
    let canceled = false;
    let created: string | null = null;
    void idbGetBlob(idFromIdbUrl(item.url)).then(blob => {
      if (canceled) return;
      created = blob ? URL.createObjectURL(blob) : null;
      setIdbSource({ url: item.url, src: created });
    }).catch(() => {
      if (!canceled) setIdbSource({ url: item.url, src: null });
    });
    return () => {
      canceled = true;
      if (created) URL.revokeObjectURL(created);
    };
  }, [item.url, localImage, mediaAllowed]);

  function tryAttachScrollHandlers() {
    const frame = iframeRef.current;
    if (!frame) return () => {};

    let win: Window | null = null;
    let onScroll: ((e: Event) => void) | null = null;

    // 1) Проверяем same-origin простым пробным доступом к document
    try {
      win = frame.contentWindow!;
      // если к document доступа нет — бросит, уйдем в catch
      void win.document;
    } catch {
      // cross-origin — ничего не вешаем, чтобы не падать потом на cleanup
      return () => {};
    }

    // 2) Вешаем слушатель и сохраняем позицию
    onScroll = () => {
      try {
        const pos = { x: win!.pageXOffset || 0, y: win!.pageYOffset || 0 };
        localStorage.setItem(scrollKey, JSON.stringify(pos));
      } catch {
        /* игнор */
      }
    };

    try {
      win.addEventListener("scroll", onScroll, { passive: true });
      // восстановление скролла
      const raw = localStorage.getItem(scrollKey);
      if (raw) {
        const { x = 0, y = 0 } = JSON.parse(raw);
        win.scrollTo(x, y);
      }
    } catch {
      /* если addEventListener внезапно упал — просто молча уходим */
    }

    // 3) Безопасный detach — внутри try/catch
    return () => {
      try {
        if (win && onScroll) win.removeEventListener("scroll", onScroll);
      } catch {
        /* игнор — на случай, если origin сменился */
      }
    };
  }

  useEffect(() => () => {
    iframeScrollCleanupRef.current?.();
    iframeScrollCleanupRef.current = null;
  }, [item.url, mediaAllowed]);

  // деактивация при клике вне и по Esc
  useEffect(() => {
    if (!iframeActive) return;
    const offClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) onActiveMediaChange(item.id, false);
    };
    const offEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") onActiveMediaChange(item.id, false);
    };
    window.addEventListener("mousedown", offClick, true);
    window.addEventListener("keydown", offEsc);
    return () => {
      window.removeEventListener("mousedown", offClick, true);
      window.removeEventListener("keydown", offEsc);
    };
  }, [iframeActive, item.id, onActiveMediaChange]);

  const left = item.gx * GRID;
  const top = item.gy * GRID;
  const width  = item.gw * GRID;
  const height = item.gh * GRID;

  useEffect(() => {
    if (!LOG.tileRender) return;
    console.log('[Tile]', {
      id: item.id.slice(-4), kind: item.kind,
      gx: item.gx, gy: item.gy, gw: item.gw, gh: item.gh,
      left, top, width, height
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mediaPanHandlers: React.HTMLAttributes<HTMLElement> = {
    onPointerDown(event) {
      if (!selected || event.button !== 0 || spaceHeld || ctrlHeld || mediaDrag.current) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      mediaDrag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, view };
    },
    onPointerMove(event) {
      const session = mediaDrag.current;
      if (!session || event.pointerId !== session.pointer) return;
      const bounds = rootRef.current!.getBoundingClientRect();
      const clamp = (n: number) => Math.max(-100, Math.min(100, n));
      session.next = {
        ...session.view,
        x: clamp(session.view.x + 100 * (event.clientX - session.x) / bounds.width),
        y: clamp(session.view.y + 100 * (event.clientY - session.y) / bounds.height),
      };
      setMediaDraft(session.next);
    },
    onLostPointerCapture(event) {
      const session = mediaDrag.current;
      if (!session || event.pointerId !== session.pointer) return;
      mediaDrag.current = null;
      setMediaDraft(undefined);
      if (session.next && (session.next.x !== session.view.x || session.next.y !== session.view.y)) onMediaView(item.id, session.next);
    },
    onPointerCancel() {
      mediaDrag.current = null;
      setMediaDraft(undefined);
    },
  };

  function resizeHandle(horizontal?: 'left' | 'right', vertical?: 'up' | 'down') {
    const placement = [horizontal, vertical].filter(Boolean).join(' ');
    return <div key={placement} className="sb-resize-handle" data-edge={placement}
      onPointerDown={event => onStartResize(event, item.id, horizontal, vertical)}
    />;
  }

  const hudControls = ( <>
        <div className="sb-tile-hud sb-tile-hud-top-left" role="group" aria-label="Media zoom"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top left' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomOut" />} aria-label="Zoom out media" title="Zoom out media" disabled={mediaZoom === 50} onClick={() => setMediaZoom(value => Math.max(50, value - 10))} />
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomIn" />} aria-label="Zoom in media" title="Zoom in media" disabled={mediaZoom === 300} onClick={() => setMediaZoom(value => Math.min(300, value + 10))} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-top-right" role="group" aria-label="Media reset"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top right' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="reset" />} aria-label="Reset media view" title="Reset media view" disabled={view.zoom === 100 && view.x === 0 && view.y === 0} onClick={() => onMediaView(item.id, { zoom: 100, x: 0, y: 0 })} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-bottom-left" role="group" aria-label="Media movement"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'bottom left' }}>
          <Button className="sb-tile-hud-button sb-tile-drag-toggle" size="md" icon={<Hand size={16} strokeWidth={1} absoluteStrokeWidth className="sb-control-icon" aria-hidden="true" />} aria-label="Pan media" aria-pressed={panMode} title="Move content inside tile" onClick={() => { onSelect(item.id); setDragMode(panMode ? null : 'pan'); }} />
          <Button className="sb-tile-hud-button sb-tile-drag-toggle" size="md" icon={<StyleboardIcon name="move" />} aria-label="Move tile" aria-pressed={moveMode} title="Swap tile positions" onPointerDown={event => startTileSwap(event, true)} onClick={event => {
            if (event.detail !== 0) return;
            onSelect(item.id);
            setDragMode(moveMode ? null : 'move');
          }} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-bottom-right" role="group" aria-label="Media actions"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'bottom right' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="copy" />} aria-label="Copy media or link" title="Copy media or link" onClick={() => void copyMedia()} />
          <Button className="sb-tile-hud-button sb-tile-approve" tint="#30d158" size="md" icon={<StyleboardIcon name="check" />} aria-label={item.approved ? 'Unapprove item' : 'Approve item'} aria-pressed={item.approved} title={item.approved ? 'Unapprove' : 'Approve'} onClick={() => onApprove(item.id)} />
          <Button className="sb-tile-hud-button sb-tile-delete" size="md" icon={<StyleboardIcon name="trash" />} tint="#ff453a" disabled={item.approved} aria-label="Delete item" title={item.approved ? 'Unapprove before deleting' : 'Delete'} onClick={() => onDelete(item.id)} />
        </div>
      </> );

  return (
    <div 
      ref={rootRef}
      onPointerEnter={event => setHovered(event.pointerType !== 'touch')}
      onPointerLeave={() => setHovered(false)}
      data-selected={selected}
      data-tile-id={item.id}
      data-swap-target={swapTarget ? '' : undefined}
      data-compact-hud={compactHud ? 'true' : undefined}
      tabIndex={0}
      aria-label={`${kind} tile`}
      onFocus={() => onSelect(item.id)}
      onPointerDownCapture={event => { if (event.pointerType !== 'touch' && event.button === 0 && !spaceHeld && !ctrlHeld) onSelect(item.id); }}
      onDoubleClick={event => { if (!moveMode && !panMode && kind === "site" && !(event.target as Element).closest('.sb-tile-hud')) onActiveMediaChange(item.id, !iframeActive); }}
      onKeyDown={event => {
        if (event.key === 'Tab' && !event.shiftKey && event.target === event.currentTarget && compactHud && selected) {
          const first = compactControlsRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
          if (first) { event.preventDefault(); first.focus({ preventScroll: true }); }
        }
        if (event.key === 'Enter' && event.target === event.currentTarget && kind === 'site' && !moveMode && !panMode) {
          event.preventDefault();
          onActiveMediaChange(item.id, !iframeActive);
        }
      }}
      style={{ left, top, width, height }}
      className={
        "group absolute overflow-hidden " +
        (isMoodboard
          ? "sb-tile sb-tile-moodboard bg-black"
          : "sb-tile rounded-xl border border-neutral-800 bg-neutral-900 shadow-lg " +
            (item.approved ? "ring-4 ring-emerald-500" : ""))
      }
    >
      {compactHud
        ? selected && compactHudAnchor && compactHudHostRef.current && createPortal(
          <div className="sb-compact-tile-hud" ref={compactControlsRef}
            style={{ left: compactHudAnchor.x, top: compactHudAnchor.y, width: compactHudAnchor.width,
              maxHeight: compactHudAnchor.height }}
            role="group" aria-label="Selected tile controls" data-tile-id={item.id}
            onKeyDown={event => {
              const buttons = event.currentTarget.querySelectorAll('button:not(:disabled)');
              if (event.key === 'Tab' && event.shiftKey && event.target === buttons[0]) {
                event.preventDefault();
                rootRef.current?.focus({ preventScroll: true });
              } else if (event.key === 'Tab' && !event.shiftKey && event.target === buttons[buttons.length - 1]) {
                const next = rootRef.current?.nextElementSibling;
                if (next instanceof HTMLElement && next.matches('[data-tile-id]')) {
                  event.preventDefault();
                  next.focus({ preventScroll: true });
                }
              }
              if (event.key === 'Escape') rootRef.current?.focus({ preventScroll: true });
            }}>
            {hudControls}
          </div>, compactHudHostRef.current, item.id)
        : (selected || hovered) && hudControls }

      {!isMoodboard && item.approved && (
        <div className="pointer-events-none absolute -right-8 top-4 rotate-45 bg-emerald-500 text-emerald-950 text-[10px] font-bold px-8 py-1 shadow z-20">APPROVED</div>
      )}

      {/* Внутренняя зелёная обводка для moodboard */}
      {isMoodboard && item.approved && (
        <div className="absolute inset-0 pointer-events-none z-[5]"
             style={{ boxShadow: 'inset 0 0 0 4px rgba(16,185,129,1)' }} />
      )}

      <div className="w-full h-full relative">
        {!mediaAllowed ? (
          <div className="sb-media-placeholder h-full w-full grid place-items-center overflow-hidden bg-neutral-900 px-2 text-center text-sm text-neutral-300">
            {kind === 'site' ? 'Double-click or press Enter to open' : kind === 'video' ? 'Select to load video' : 'Select to load image'}
          </div>
        ) : <>
        {!loaded && kind !== 'video' && !imageUnavailable && <Skeleton />}
        <div className={`sb-tile-media ${loaded || kind === 'video' || imageUnavailable ? "opacity-100" : "opacity-0"} transition-opacity duration-300 w-full h-full`}>
          {kind === "image" ? (
            imageUnavailable ? (
              <div className="sb-media-placeholder h-full w-full grid place-items-center bg-neutral-900 text-neutral-300">Image unavailable</div>
            ) : resolvedSrc && <img
              key={resolvedSrc}
              src={resolvedSrc}
              alt=""
              className="w-full h-full object-cover bg-black"
              style={mediaTransform}
              draggable={false}
              decoding="async"
              loading="lazy"
              onLoad={()=>setLoaded(true)}
              onError={()=>setLoaded(true)}
            />
          ) : kind === "video" ? (
            <div className="relative h-full w-full bg-black">
              {!videoFailed && <video key={item.url} src={item.url} controls autoPlay={false} playsInline preload="none" className="h-full w-full object-contain" style={mediaTransform}
                onPlay={() => onActiveMediaChange(item.id, true)}
                onPause={() => onActiveMediaChange(item.id, false)}
                onEnded={() => onActiveMediaChange(item.id, false)}
                onError={() => { setVideoFailed(true); onActiveMediaChange(item.id, false); }}
              />}
              <a href={item.url} target="_blank" rel="noreferrer" className="absolute top-1 left-1/2 -translate-x-1/2 z-10 rounded bg-black/70 px-2 py-1 text-sm underline">Open video link ↗</a>
            </div>
          ) : (
            <div className="absolute inset-x-0 top-[4px] bottom-[4px]">
              <iframe
                key={item.url}
                ref={iframeRef}
                src={siteFrameUrl(item.url)}
                title={item.url}
                referrerPolicy="strict-origin-when-cross-origin"
                loading="lazy"
                className="w-full h-full bg-black"
                style={{
                  ...mediaTransform,
                  pointerEvents: (iframeActive && !moveMode && !panMode && !spaceHeld && !ctrlHeld && !matchMedia('(pointer: coarse)').matches) ? 'auto' : 'none'
                }}
                onLoad={() => {
                  setLoaded(true);
                  iframeScrollCleanupRef.current?.();
                  iframeScrollCleanupRef.current = tryAttachScrollHandlers();
                }}
              />
              <a className={isHostedVideoPage(item.url) ? "sb-hosted-site-open" : "sb-mobile-site-open"} href={item.url} target="_blank" rel="noreferrer" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>Open site ↗</a>
              {/* Подсказка поверх, когда iframe неактивен или заблокирован панорамой/зумом */}
              {(!iframeActive || moveMode || panMode || spaceHeld || ctrlHeld) && (
                <div className="absolute bottom-1 left-1 pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity">
                  <div className="sb-iframe-hint px-3 py-1.5 text-xs rounded-md bg-neutral-950/70 border border-neutral-800 text-neutral-200">
                    Double-click to activate this embedded site
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
        </>}
      </div>

      {panMode && !spaceHeld && !ctrlHeld && (
        <div className="sb-tile-swap-overlay" aria-hidden="true" {...mediaPanHandlers} />
      )}
      {moveMode && !spaceHeld && !ctrlHeld && (
        <div className="sb-tile-swap-overlay" aria-hidden="true" onPointerDown={event => startTileSwap(event, false)} />
      )}
      {selected && canResize && !moveMode && !panMode && <>
        {resizeHandle('left')}{resizeHandle('right')}
        {resizeHandle(undefined, 'up')}{resizeHandle(undefined, 'down')}
        {resizeHandle('left', 'up')}{resizeHandle('right', 'up')}
        {resizeHandle('left', 'down')}{resizeHandle('right', 'down')}
      </>}
    </div>
  );
});

function Skeleton() {
  return (
    <div className="sb-skeleton absolute inset-0 grid place-items-center">
      <Spinner size="lg" aria-label="Loading item" />
    </div>
  );
}

function detectChrome(): boolean {
  const ua = navigator.userAgent;
  return /Chrome/.test(ua) && !/Edg|OPR|Opera/.test(ua);
}

function showSystemNotification(message: string) {
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification('Styleboard', { body: message, icon: '/favicon.ico' });
  } else if ('Notification' in window && Notification.permission !== 'denied') {
    Notification.requestPermission().then(permission => {
      if (permission === 'granted') {
        new Notification('Styleboard', { body: message, icon: '/favicon.ico' });
      }
    });
  }
}

export default function App() {
  useEffect(() => {
    if (!detectChrome()) {
      showSystemNotification('This app is tested in Chrome. Other browsers may behave differently.');
    }
  }, []);
  return <AppInner />;
}