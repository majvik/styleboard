import { placeStyleboardTile, placeTile } from './placement';
import { PROJECT_CATALOG_KEY, PROJECT_TOMBSTONE_PREFIX, SHARED_PROJECT, WORKSPACE_VIEW_KEY, hasOpenWorkspace, loadProjectCatalog, loadWorkspaceView, newProjectId, newWorkspaceId, projectStorageKey,
  recordProjectAction, saveProjectValue, type ProjectAction, type ProjectCatalog, type WorkspaceView } from './projects';
import { ProjectPanel, type ProjectCommand } from './ProjectPanel';
import { ProjectShareDialog } from './ProjectShareDialog';
import { ProjectShareViewer } from './ProjectShareViewer';
import { ProjectShareError, type ProjectShareRecord, prepareProjectShare, readProjectShareRoute, publishProjectShare,
  getProjectShareRecord, saveProjectShareRecord, revokeProjectShare, removeProjectShareRecord } from './project-share';
import { useEditorDialog } from './EditorDialog';
import { EditorTooltips } from './EditorTooltips';
import { OpenRouterSettings } from './OpenRouterSettings';
import { ReactiveDots } from './ReactiveDots';
import { CANVAS_RATIO, MAX_ARTBOARD_SIDE, canvasFromCloud, canvasToCloud, containingCanvas, fitsCanvas,
  mergeCanvasSizes, needsModernArtboard, proportionalSize, sameCanvasSize, validCanvasSize, type CanvasSize } from './editor-artboard';
import { createPortal } from 'react-dom';
import { artboardStartCamera, frameBetweenChrome, placeCompactTileControls, type StageFrame } from './editor-overlays';
import { copyTileLink, copyTileMedia } from './media-clipboard';
import { shuffleMoodboardToFill } from './shuffle';
import { LARGE_MOODBOARD_THRESHOLD, layoutLargeMoodboard, partitionMoodboardShuffleSlots } from './mood-layout';
import { useVisibleTiles } from './useVisibleTiles';
import { ViewportOverview } from './ViewportOverview';
import { screenToWorld, worldToScreen, zoomAtScreenPoint } from './viewport-engine';
import { computeResizeDraft, type Dir } from './resize';
import { isStageControl, wantsStagePan } from './stage-pointer';
import React, { useEffect, useRef, useState, useLayoutEffect } from "react";
import { remoteLoad, remotePoll, remoteSave, remoteSaveNow, remoteSetupStatus, uploadBlobToS3,
  type ArtboardDimensions, type RemoteSaveError, type RemoteSavedResult, type RemoteSaveOptions } from './remote';
import { BoardStorageDialog } from './BoardStorageDialog';
import { mergeBoardItems } from './collaboration';
import { collectStyleboardExport, hasApprovedStyleboardReferences, requestStyleboardZipDownload, styleboardArchiveEntries } from './design-export';
import { designAiRequest, designAuthDestination, designButtonMode, prepareDesignPreviews, type DesignStatus } from './styleboard-ai';
import { makeExportZip } from './export-zip';
import { Check, ChevronDown, ClipboardPaste, Combine, Copy, Download, Folder, Hand, ImagePlus, Link2, Minus, Move, Plus, RotateCcw, Settings2, Shuffle, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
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
const TILE_IFRAME_W = 90; // 1440/16
const TILE_IFRAME_H = 68; // ~1088/16 ~ 68 (render exact 1080px)


// ——— Moodboard aspect bounds ———
const R_MIN = 9 / 16;  // 0.5625   (не уже чем 9:16)
const R_MAX = 16 / 9;  // 1.7777…  (не шире чем 16:9)


const MIN_ARTBOARD_SIDE = 1_000;
type BoardSnapshot = { items: SBItem[]; canvas: CanvasSize };

function loadCanvasSize(board: BoardKey, fallback: CanvasSize, projectId: string): CanvasSize {
  try {
    const saved = JSON.parse(localStorage.getItem(projectStorageKey(projectId, 'sb:canvas:' + board)) || 'null');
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
async function validateUrl(u: string): Promise<boolean> {
  if (!/^https?:\/\//i.test(u)) return false;
  const kind = detectKind(u);
  // Video URLs are references only: do not probe or embed their media payload.
  if (kind === 'video') return true;
  if (kind === 'image') return validateImageUrl(u);
  return true; // сайт: проверим формат, доступность до загрузки не проверяем
}

function round2(n:number){ return Math.round(n*100)/100 }

function loadBoard(key: BoardKey, projectId: string): SBItem[] {
  try {
    const raw = localStorage.getItem(projectStorageKey(projectId, `styleboard:${key}`));
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}
function saveBoard(key: BoardKey, items: SBItem[], projectId: string) {
  return saveProjectValue(localStorage, projectId, `styleboard:${key}`, JSON.stringify(items));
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


// --- utils ---
function clamp(v:number, lo:number, hi:number){ return Math.max(lo, Math.min(hi, v)); }


// === IndexedDB for media blobs ===
const IDB_NAME = 'styleboard';
const IDB_STORE = 'media';
// было: 1
const IDB_VERSION = 2; // ← чтобы не «даунгрейдить» существующую БД
type SBMediaRow = { id: string; blob: Blob; mime: string; createdAt: number };

// helper для полного удаления БД (используем при ?sb=clear)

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
  if (!Number.isFinite(intensity) || intensity <= 0 || !prev.length) return prev;
  if (!validCanvasSize('moodboard', canvas)) return null;
  const columns = Math.floor(canvas.w / GRID);
  const rows = Math.floor(canvas.h / GRID);
  return shuffleMoodboardToFill(prev, columns, rows, intensity, partitionMoodboardShuffleSlots);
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


// A tile's handlers must see the latest board even when a camera move skips its render.
function useTileHandler<A extends unknown[], R>(handler: (...args: A) => R) {
  const ref = useRef(handler);
  useLayoutEffect(() => { ref.current = handler; }, [handler]);
  return React.useCallback((...args: A) => ref.current(...args), []);
}

type WorkspaceProps = {
  catalog: ProjectCatalog; projectId: string; projectsOpen: boolean;
  onProjectsOpen: (open: boolean) => void; onProjectAction: (action: ProjectAction) => boolean;
};
function AppInner({ catalog, projectId, projectsOpen, onProjectsOpen, onProjectAction }: WorkspaceProps) {
  const cloudEnabled = projectId === SHARED_PROJECT;
  const { ask: askEditor, element: editorDialog } = useEditorDialog();
  const projectsButtonRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projectEditor, setProjectEditor] = useState<{ id: string; name: string } | null>(null);
  const editingProject = projectEditor && catalog.projects.find(project => project.id === projectEditor.id);
  const [sharing, setSharing] = useState<{ projectId: string; name: string; current: ProjectShareRecord | null;
    draft: (ReturnType<typeof prepareProjectShare> & { ids: string[]; includesShared: boolean }) | null } | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const workspaceLive = useRef(true);
  useEffect(() => { workspaceLive.current = true; return () => { workspaceLive.current = false; }; }, []);
  const [savedView] = useState(() => loadWorkspaceView(localStorage, projectId));
  const [board, setBoard] = useState<BoardKey>(() => new URLSearchParams(location.search).has('styleboardAi') ? 'styleboard' : savedView.board);
  const [items, setItems] = useState<SBItem[]>(() => loadBoard(board, projectId));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null);
  const onActiveMediaChange = React.useCallback((id: string, active: boolean) => {
    setActiveMediaId(current => active ? id : current === id ? null : current);
  }, []);
  const [itemsBoard, setItemsBoard] = useState<BoardKey>(board);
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
    const importBoard = boardRef.current;
    const importEpoch = boardSelectionEpochRef.current;
    const stillCurrent = () => workspaceLive.current && boardRef.current === importBoard
      && boardSelectionEpochRef.current === importEpoch;
    const mediaKind: ItemKind = blob.type.startsWith('image/') ? 'image' : blob.type.startsWith('video/') ? 'video' : 'site';
    if (mediaKind === 'site') { showToast('Choose an image or video file', 'err'); return; }
    const objectUrl = URL.createObjectURL(blob);
    const dim = mediaKind === 'image' ? await probeImageFromBlob(blob) : await probeVideo(objectUrl);
    URL.revokeObjectURL(objectUrl);
    if (!stillCurrent()) return;
    const { gw, gh } = cellsFromPxNoCrop(dim.w, dim.h);
    
    let url: string;
    const id = uid(); // используем ваш ID элемента
    if (mediaKind === 'video' && (!remoteReadyRef.current || !passRef.current)) {
      showToast('Video uploads require configured cloud sync', 'err');
      return;
    }
    
    if (cloudEnabled && remoteReadyRef.current && passRef.current) {
      const { publicUrl } = await uploadBlobToS3(importBoard, id, blob, passRef.current);
      url = publicUrl;
    } else {
      const idbId = await idbPutBlob(blob);
      url = IDB_URL_PREFIX + idbId;
    }

    if (!stillCurrent()) return;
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
      const pos = placeStyleboardTile(prev, gw, gh, curW, curH, GUTTER);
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
      else showToast(prev.length ? 'No safe layout change was found.' : 'Add a card to shuffle.', 'ok');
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
    moodboard: savedView.cameras.moodboard ?? { scale: 1, tx: 0, ty: 0 },
    styleboard: savedView.cameras.styleboard ?? { scale: 1, tx: 0, ty: 0 },
  }));
  const cameraRef = useRef(cameraByBoard);
  const initializedCameraRef = useRef<Record<BoardKey, boolean>>({
    moodboard: Boolean(savedView.cameras.moodboard), styleboard: Boolean(savedView.cameras.styleboard),
  });
  const initialStyleboardEmptyRef = useRef(false);
  const lastSavedViewRef = useRef(JSON.stringify(savedView));
  const saveWorkspaceView = React.useCallback(() => {
    const cameras: WorkspaceView['cameras'] = {};
    if (initializedCameraRef.current.moodboard) cameras.moodboard = cameraRef.current.moodboard;
    // Do not preserve the temporary framing that waits for the first real Styleboard content.
    if (initializedCameraRef.current.styleboard && !initialStyleboardEmptyRef.current) cameras.styleboard = cameraRef.current.styleboard;
    const value = JSON.stringify({ board, cameras });
    if (value !== lastSavedViewRef.current && saveProjectValue(localStorage, projectId, WORKSPACE_VIEW_KEY, value)) {
      lastSavedViewRef.current = value;
    }
  }, [board, projectId]);
  useEffect(() => {
    const timer = window.setTimeout(saveWorkspaceView, 300);
    return () => window.clearTimeout(timer);
  }, [saveWorkspaceView, cameraByBoard]);
  useEffect(() => {
    window.addEventListener('pagehide', saveWorkspaceView);
    return () => window.removeEventListener('pagehide', saveWorkspaceView);
  }, [saveWorkspaceView]);
  const cam = cameraByBoard[board];
  const { scale, tx, ty } = cam;

  function setCam(patch: Partial<BoardCamera>) {
    initializedCameraRef.current[board] = true;
    if (board === 'styleboard') initialStyleboardEmptyRef.current = false;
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
  const passRef = useRef<string | null>(cloudEnabled ? sessionStorage.getItem('sb:pass') : null);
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
  const [exportingBoard, setExportingBoard] = useState(false);
  const [designStatus, setDesignStatus] = useState<DesignStatus>({ state: 'unavailable' });
  const exportTaskRef = useRef({ epoch: 0, busy: false });
  const designMode = items.some(item => item.approved && effectiveMediaKind(item) !== 'site')
    ? designButtonMode(designStatus) : 'archive';
  useEffect(() => {
    const url = new URL(location.href);
    const returned = url.searchParams.get('styleboardAi');
    if (!returned) return;
    setSettingsOpen(true);
    url.searchParams.delete('styleboardAi');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    showToast(returned === 'connected'
      ? 'OpenRouter connected. Click design.md to review sending previews.'
      : 'OpenRouter was not connected. You can still export a ZIP.', returned === 'connected' ? 'ok' : 'err');
  }, []);
  useEffect(() => {
    if (board !== 'styleboard' && !settingsOpen) return;
    let active = true;
    const refresh = () => {
      if (exportTaskRef.current.busy) return;
      void designAiRequest('status').then(status => {
        if (active && !exportTaskRef.current.busy) setDesignStatus(status);
      }).catch(() => { if (active && !exportTaskRef.current.busy) setDesignStatus({ state: 'unavailable' }); });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [board, settingsOpen]);
  useEffect(() => {
    if (board !== 'styleboard' || !designStatus.retryAt) return;
    const timer = window.setTimeout(() => {
      void designAiRequest('status').then(setDesignStatus).catch(() => setDesignStatus({ state: 'unavailable' }));
    }, Math.max(1000, designStatus.retryAt - Date.now() + 200));
    return () => window.clearTimeout(timer);
  }, [board, designStatus.retryAt]);
  const exportFileRef = useRef<{ items: SBItem[]; size: CanvasSize; href: string; missing: number; retry: boolean; expires: number } | null>(null);
  useEffect(() => () => {
    exportTaskRef.current.epoch++;
    if (exportFileRef.current) {
      window.clearTimeout(exportFileRef.current.expires);
      URL.revokeObjectURL(exportFileRef.current.href);
    }
    exportFileRef.current = null;
  }, []);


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
    if (!workspaceLive.current) return;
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
    moodboard: loadCanvasSize('moodboard', { w: 3840, h: 2160 }, projectId),
    styleboard: loadCanvasSize('styleboard', { w: 3840, h: 3840 }, projectId),
  }));

  const canvasByBoardRef = useRef(canvasByBoard);

  function setBoardCanvas(targetBoard: BoardKey, size: CanvasSize) {
    if (sameCanvasSize(canvasByBoardRef.current[targetBoard], size)) return;
    const next = { ...canvasByBoardRef.current, [targetBoard]: size };
    canvasByBoardRef.current = next;
    setCanvasByBoard(next);
    saveProjectValue(localStorage, projectId, 'sb:canvas:' + targetBoard, JSON.stringify({ version: 2, ...size }));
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
    onProjectAction({ kind: 'edit', id: projectId, at: Date.now() });
    if (!cloudEnabled) return;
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
      setCam({ tx: board === 'styleboard' && !current.length ? currentCam.tx
        : currentCam.tx + (canvasW - size.w) * currentCam.scale / 2,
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
  const displayEdge = React.useMemo(() => board === 'moodboard'
    ? { gridWidth: W, gridHeight: H, pixelWidth: canvasW, pixelHeight: canvasH } : undefined,
    [board, W, H, canvasW, canvasH]);
  const { visibleTiles, viewport, mediaTileIds, overviewRects, pickTileAt, getTileDisplayExtent } =
    useVisibleTiles(displayItems, cam, GRID, containerRef, selectedId, effectiveMediaKind, activeMediaId, contentBounds, board, displayEdge, true);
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
    const initialStyleboard = board === 'styleboard'
      && (!initializedCameraRef.current.styleboard || initialStyleboardEmptyRef.current);
    const first = board === 'styleboard' ? items[0] : undefined;
    const leftAligned = board === 'styleboard' && (!first || first.gx === 0);
    setCam(artboardStartCamera(frame, { width: canvasW, height: canvasH }, scale, leftAligned));
    if (board === 'styleboard') initialStyleboardEmptyRef.current = initialStyleboard && !first;
  }


  function zoomAt(factor: number) {
    const stage = containerRef.current;
    if (!stage?.clientWidth || !stage.clientHeight) return;
    const current = cameraRef.current[board];
    setCam(zoomAtScreenPoint(current, { x: stage.clientWidth / 2, y: stage.clientHeight / 2 },
      clamp(current.scale * factor, MIN_CAMERA_SCALE, MAX_CAMERA_SCALE)));
  }

  useLayoutEffect(() => {
    if (itemsBoard !== board || !chromeFrame?.width || !chromeFrame.height) return;
    if (!initializedCameraRef.current[board]) resetView();
    // A verified cloud layout may arrive after an initially empty local board.
    // Reframe once, but never override a camera the user has already moved.
    else if (board === 'styleboard' && initialStyleboardEmptyRef.current && items.length) resetView();
  }, [board, itemsBoard, chromeFrame, items.length]);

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
    if (!detectChrome()) showToast('This editor is tested in Chrome. Other browsers may behave differently.', 'ok');
    if (!cloudEnabled) return;
    let active = true;
    void remoteSetupStatus().then(status => {
      if (!active) return;
      if (status?.artboardMetadataVersion === 1) cloudMetadataRef.current = 1;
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
    saveBoard(targetBoard, nextItems, projectId);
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
    if (!cloudEnabled || savingBoard) return;
    const sourceItems = itemsRef.current.map(item => ({ ...item }));
    const currentSize = canvasByBoardRef.current[targetBoard];
    const sourceSize = containingCanvas(targetBoard, currentSize, sourceItems);
    if (!sourceSize) { showToast('These items cannot fit inside the maximum canvas size.', 'err'); return; }
    const baseItemsAtPrompt = itemsRef.current;
    const password = (conflict ? passRef.current : null) || await askEditor({
      title: 'Save to cloud', detail: 'Enter the editing password for the shared workspace. The entire current board will be saved.',
      accept: 'Save board', field: { name: 'Database password', password: true },
    });
    if (!password || !workspaceLive.current) return;
    if (boardRef.current !== targetBoard || itemsRef.current !== baseItemsAtPrompt || canvasByBoardRef.current[targetBoard] !== currentSize) {
      showToast('The board changed before saving. Choose Save again.', 'err');
      return;
    }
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
      if (!workspaceLive.current) return;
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

  async function changeOpenRouterConnection(connect: boolean) {
    if (settingsBusy) return;
    setSettingsBusy(true);
    try {
      if (connect) {
        const response = await designAiRequest('start');
        const auth = designAuthDestination(response.authorizing);
        if (!auth) throw Error();
        window.location.assign(auth);
      } else {
        const state = await designAiRequest('disconnect');
        if (state.state !== 'connect') throw Error();
        setDesignStatus(await designAiRequest('status'));
        showToast('OpenRouter disconnected on this browser.', 'ok');
      }
    } catch { showToast(connect ? 'Could not open OpenRouter sign-in.' : 'Could not disconnect OpenRouter.', 'err'); }
    finally { setSettingsBusy(false); }
  }

  async function exportApprovedDesign() {
    const target = boardRef.current;
    const task = exportTaskRef.current;
    const items = itemsRef.current;
    if (task.busy || !hasApprovedStyleboardReferences(target, items)) return;
    const size = canvasByBoardRef.current.styleboard;
    const previous = exportFileRef.current;
    if (designMode === 'archive' && previous?.items === items && previous.size === size && !previous.retry) {
      previous.retry = true;
      try { requestStyleboardZipDownload(previous.href); }
      catch { showToast('The browser blocked the ZIP download.', 'err'); }
      return;
    }
    task.busy = true;
    const epoch = ++task.epoch;
    setExportingBoard(true);
    try {
      let consent = false;
      if (designMode === 'design') {
        const status = await designAiRequest('status').catch(() => ({ state: 'unavailable' } as const));
        if (epoch !== task.epoch) return;
        setDesignStatus(status);
        if (status.state === 'connect') {
          setSettingsOpen(true);
          showToast('Connect your personal OpenRouter account in Settings.', 'ok');
          return;
        }
        if (status.state === 'ready') {
          consent = (await askEditor({ title: 'Send approved previews?', accept: 'Generate design.md', cancel: 'ZIP only',
            detail: 'OpenRouter and ' + (status.provider ?? 'the configured model provider')
              + ' receive up to 24 small previews. Continue only if they are public, non-confidential and contain no personal data. Originals and site links are not sent.' })) !== null;
          if (!workspaceLive.current || epoch !== task.epoch) return;
        }
      }
      showToast(consent ? 'Preparing approved previews…' : 'Preparing Styleboard ZIP…', 'ok');
      const prepared = await collectStyleboardExport(target, items, {
        getKind: effectiveMediaKind, resolveLocalBlob: url => idbGetBlob(idFromIdbUrl(url)),
      });
      if (!prepared || epoch !== task.epoch) return;
      if (!prepared.entries.length) { showToast('No approved media or public links were available to archive.', 'err'); return; }
      let markdown: string | undefined;
      let notice = '';
      if (consent) {
        const { previews, available } = await prepareDesignPreviews(prepared.entries);
        if (epoch !== task.epoch) return;
        if (!previews.length) notice = 'No usable media previews. ';
        else {
          const result: DesignStatus = await designAiRequest('generate', { previews })
            .catch(() => ({ state: 'unavailable' } as const));
          if (epoch !== task.epoch) return;
          if (result.state === 'generated' && result.markdown) {
            markdown = result.markdown;
            setDesignStatus({ state: 'daily', retryAt: result.retryAt });
            if (previews.length < available) notice = `Design used ${previews.length} of ${available} available previews. `;
          } else {
            setDesignStatus({ ...result, retryAt: result.retryAt ?? Date.now() + 60_000 });
            notice = result.state === 'daily' ? 'Daily design already used. '
              : result.state === 'rate' ? 'OpenRouter free quota or rate limit reached. '
              : result.state === 'busy' ? 'A design generation is already running. '
              : 'AI generation temporarily unavailable. ';
          }
        }
      }
      const zip = await makeExportZip(styleboardArchiveEntries(prepared.entries, markdown));
      if (epoch !== task.epoch) return;
      const href = URL.createObjectURL(zip);
      if (previous) {
        window.clearTimeout(previous.expires);
        URL.revokeObjectURL(previous.href);
        exportFileRef.current = null;
      }
      const expires = window.setTimeout(() => {
        URL.revokeObjectURL(href);
        if (exportFileRef.current?.href === href) exportFileRef.current = null;
      }, 60_000);
      // The completed daily design is never reachable from a later .zip click.
      if (!markdown) exportFileRef.current = { items, size, href, missing: prepared.missing, retry: false, expires };
      const missing = prepared.missing ? ` ${prepared.missing} approved references were unavailable.` : '';
      try {
        requestStyleboardZipDownload(href);
        showToast(notice + (markdown ? 'Design ZIP ready.' : 'Media and links ZIP ready.') + missing,
          notice || prepared.missing ? 'err' : 'ok');
      } catch {
        showToast(markdown ? 'The browser blocked the design ZIP download.' : 'ZIP ready. Click .zip again to save it.', 'err');
      }
    } catch {
      if (epoch === task.epoch) showToast('Could not prepare the Styleboard ZIP.', 'err');
    } finally {
      if (epoch === task.epoch) { task.busy = false; setExportingBoard(false); }
    }
  }

  useEffect(() => {
    if (!cloudEnabled) return;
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
    if (!cloudEnabled || itemsBoard !== board || !boardRemoteReadyRef.current[board]) return;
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
    if (!saveBoard(board, items, projectId)) return;
    if (!cloudEnabled) return;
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
      if (!workspaceLive.current || result.status === 'superseded') return;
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

  // The legacy explicit clear URL is scoped to the current workspace.
  useEffect(() => {
    let active = true;
    const run = async () => {
      const url = new URL(window.location.href);
      if (url.searchParams.get('sb') !== 'clear' && url.searchParams.get('sbclear') !== '1') return;
      url.searchParams.delete('sb');
      url.searchParams.delete('sbclear');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      if (!await askEditor({ title: 'Clear both local boards?', detail: 'Only this workspace’s local tab contents are removed. Original cached media and other projects remain untouched.',
        accept: 'Clear local boards', danger: true }) || !active) return;
      for (const target of BOARD_KEYS) {
        boardRemoteReadyRef.current[target] = false;
        if (!saveBoard(target, [], projectId)) {
          showToast('Could not clear this local board.', 'err'); return;
        }
      }
      onProjectAction({ kind: 'edit', id: projectId, at: Date.now() });
      itemsRef.current = [];
      setItems([]);
      if (!cloudEnabled) return;
      sessionStorage.removeItem('sb:pass');
      passRef.current = null;
      const pwd = await askEditor({ title: 'Also clear the shared cloud boards?', detail: 'This replaces both shared database tabs with empty boards. Cancel keeps the cloud copy.',
        accept: 'Clear cloud boards', danger: true, field: { name: 'Database password', password: true } });
      if (!pwd || !active) return;
      try {
        await Promise.all(BOARD_KEYS.map(async target => {
          const editRevision = boardEditRevisionRef.current[target];
          boardSaveRequestsRef.current[target]++;
          try {
            const result = await flushBoardToCloud(target, [], pwd);
            if (active) acceptSaveResult(target, result, [], canvasByBoardRef.current[target], editRevision);
          } finally { finishBoardRequest(target); }
        }));
        if (active) {
          passRef.current = pwd;
          sessionStorage.setItem('sb:pass', pwd);
          remoteReadyRef.current = true;
          showToast('Both shared cloud boards were cleared.', 'ok');
        }
      } catch {
        if (active) showToast('Could not clear the shared cloud boards.', 'err');
      }
    };
    const timer = window.setTimeout(() => { void run(); }, 0);
    return () => { active = false; window.clearTimeout(timer); };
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
    if (target?.closest('.sb-project-panel, .sb-project-action-popup, .sb-shell-corner, input, textarea, select, [contenteditable]:not([contenteditable="false"])')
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
      const editing = isStageControl(event.target) || !!document.querySelector('dialog[open]');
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
    const resetHidden = () => { if (document.visibilityState !== 'visible') reset(); };
    window.addEventListener('keydown', onKey, { capture: true, passive: false });
    window.addEventListener('keyup', onKey, true);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', resetHidden);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', resetHidden);
    };
  }, []);

  async function addUrl(u: string) {
    const importBoard = boardRef.current, importEpoch = boardSelectionEpochRef.current;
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

    if (!workspaceLive.current || boardRef.current !== importBoard || boardSelectionEpochRef.current !== importEpoch) return;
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
      const pos = placeStyleboardTile(prev, gw, gh, curW, curH, GUTTER);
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


  function prepareShareDialog(id: string) {
    const latest = loadProjectCatalog(localStorage);
    const folder = latest.projects.find(project => project.id === id);
    if (!folder) return;
    const current = getProjectShareRecord(localStorage, id);
    if (current) { setSharing({ projectId: id, name: folder.name, current, draft: null }); return; }
    const members = latest.workspaces.filter(w => w.projectId === id && !w.archived);
    if (!members.length) { showToast('Add a workspace before sharing this project.', 'err'); return; }
    const workspaces = members.map(workspace => {
      const boardData = (key: BoardKey) => {
        const fallback = key === 'moodboard' ? { w: 3840, h: 2160 } : { w: 3840, h: 3840 };
        const dimensions = workspace.id === projectId ? canvasByBoardRef.current[key] : loadCanvasSize(key, fallback, workspace.id);
        const source = workspace.id === projectId && boardRef.current === key ? itemsRef.current : loadBoard(key, workspace.id);
        return { width: dimensions.w, height: dimensions.h, items: source.map(item => ({
          ...item, kind: effectiveMediaKind(item),
        })) };
      };
      return { name: workspace.name, boards: { moodboard: boardData('moodboard'), styleboard: boardData('styleboard') } };
    });
    try {
      const prepared = prepareProjectShare(folder.name, workspaces, GRID);
      setSharing({ projectId: id, name: folder.name, current: null,
        draft: { ...prepared, ids: members.map(w => w.id).sort(), includesShared: members.some(w => w.id === SHARED_PROJECT) } });
    } catch (error) {
      showToast(error instanceof ProjectShareError && error.code === 'limit'
        ? 'This project is too large to share as one snapshot.' : 'The project’s board data cannot be shared.', 'err');
    }
  }

  async function projectCommand(command: ProjectCommand) {
    const current = loadProjectCatalog(localStorage);
    const id = 'id' in command ? command.id : '';
    const workspace = current.workspaces.find(w => w.id === id);
    const project = current.projects.find(p => p.id === id);
    if (command.kind === 'share-project') {
      if (project) prepareShareDialog(project.id);
      return;
    }
    const affectedByArchive = command.kind === 'archive-project-workspaces' && project
      && current.workspaces.some(w => w.id === projectId && w.projectId === project.id && w.id !== SHARED_PROJECT);
    const activeChange = command.kind === 'open' || command.kind === 'new-workspace' || affectedByArchive
      || ((command.kind === 'archive-workspace' || command.kind === 'delete-workspace') && id === projectId);
    if (activeChange && (savingBoard || exportTaskRef.current.busy || heavyBusy)) {
      showToast('Wait for the current board action before switching workspaces.', 'err');
      return;
    }
    const switchSnapshot = () => {
      if (saveBoard(boardRef.current, itemsRef.current, projectId)
        && saveProjectValue(localStorage, projectId, 'sb:canvas:' + boardRef.current,
          JSON.stringify({ version: 2, ...canvasByBoardRef.current[boardRef.current] }))) {
        saveWorkspaceView();
        return true;
      }
      showToast('Could not save your edits on this device. The workspace is still open.', 'err');
      return false;
    };
    const update = (action: ProjectAction) => {
      if (!onProjectAction(action)) showToast('Could not update the workspace list on this device.', 'err');
    };
    if (command.kind === 'new-project' || command.kind === 'new-workspace') {
      const isProject = command.kind === 'new-project';
      const label = isProject ? 'project' : 'workspace';
      const name = await askEditor({ title: 'New ' + label, accept: 'Create', field: { name: isProject ? 'Project name' : 'Workspace name' } });
      if (!name?.trim() || !workspaceLive.current) return;
      if (command.kind === 'new-project') update({ kind: 'new-project', id: newProjectId(), name });
      else if (switchSnapshot()) update({ kind: 'new-workspace', id: newWorkspaceId(), projectId: command.projectId, name, at: Date.now() });
      return;
    }
    if (!workspaceLive.current) return;
    if (command.kind === 'rename-project') {
      if (project) setProjectEditor({ id: project.id, name: project.name });
      return;
    }
    if (command.kind === 'rename-workspace') {
      if (!workspace) return;
      const name = await askEditor({ title: 'Rename workspace', accept: 'Rename',
        field: { name: 'Workspace name', initial: workspace.name } });
      if (name?.trim() && workspaceLive.current) update({ kind: command.kind, id, name });
      return;
    }
    if (command.kind === 'remove-project' || command.kind === 'archive-project-workspaces') {
      if (!project) return;
      const remove = command.kind === 'remove-project';
      if (remove && getProjectShareRecord(localStorage, id)) {
        showToast('Revoke the project link before removing this folder.', 'err'); return;
      }
      const accepted = await askEditor({ title: remove ? 'Remove project?' : 'Archive workspaces?',
        detail: remove ? 'The folder will be removed. Its workspaces stay under Workspaces.' : 'Workspaces in this project move to Archive and can be restored.',
        accept: remove ? 'Remove project' : 'Archive workspaces' });
      if (accepted === null || !workspaceLive.current) return;
      const latest = loadProjectCatalog(localStorage);
      if (!remove && latest.workspaces.some(w => w.id === projectId && w.projectId === project.id && w.id !== SHARED_PROJECT)
        && !switchSnapshot()) return;
      update({ kind: command.kind, id });
      return;
    }
    if (command.kind === 'pin-project') {
      if (project) update({ kind: command.kind, id });
      return;
    }
    if (!workspace) return;
    if (command.kind === 'open') {
      if (!workspace.archived && id !== projectId && switchSnapshot()) update({ kind: 'select', id, at: Date.now() });
    } else if (command.kind === 'delete-workspace') {
      if (id === SHARED_PROJECT) return;
      const answer = await askEditor({ title: 'Permanently delete workspace?', danger: true, accept: 'Delete workspace',
        detail: 'This removes the workspace’s local boards and their settings, not cloud data or shared cached media. Type ' + workspace.name + ' to confirm.',
        field: { name: 'Workspace name' } });
      if (answer === null || !workspaceLive.current) return;
      if (answer.trim() !== workspace.name || loadProjectCatalog(localStorage).workspaces.find(w => w.id === id)?.name !== workspace.name) {
        showToast('Workspace name did not match. Nothing was deleted.', 'err'); return;
      }
      update({ kind: command.kind, id });
    } else if (command.kind === 'move-workspace') {
      update({ kind: command.kind, id, projectId: command.projectId });
    } else if (command.kind !== 'archive-workspace' || id !== projectId || switchSnapshot()) {
      update({ kind: command.kind, id });
    }
  }

  function saveProjectEditor() {
    if (!editingProject || !projectEditor?.name.trim()) return;
    if (onProjectAction({ kind: 'rename-project', id: editingProject.id, name: projectEditor.name })) setProjectEditor(null);
    else showToast('Could not update the project on this device.', 'err');
  }

  function switchBoard(nextBoard: BoardKey) {
    if (nextBoard === board) return;
    clearStageGestures();
    setSelectedId(null);
    setActiveMediaId(null);
    if (!saveBoard(board, itemsRef.current, projectId)) {
      showToast('Could not save this board on this device. Your changes are still open.', 'err');
      return;
    }
    ++boardSelectionEpochRef.current;
    boardRef.current = nextBoard;
    boardRemoteReadyRef.current[nextBoard] = false;
    const localItems = loadBoard(nextBoard, projectId);
    itemsRef.current = localItems;
    setItemsBoard(nextBoard);
    setItems(localItems);
    historyRef.current = [];
    redoRef.current = [];
    setBoard(nextBoard);
  }

  async function saveBoardToCloud() {
    const targetBoard = boardRef.current;
    if (!cloudEnabled) {
      const ok = saveBoard(targetBoard, itemsRef.current, projectId);
      showToast(ok ? 'Saved on this device.' : 'Could not save this board on this device.', ok ? 'ok' : 'err');
      return;
    }
    const before = itemsRef.current;
    if (!boardRemoteReadyRef.current[targetBoard] && !await askEditor({
      title: 'Replace the shared cloud board?', detail: 'The current cloud version could not be verified. Saving will replace it with this local board.',
      accept: 'Continue to save', danger: true,
    })) return;
    if (workspaceLive.current && boardRef.current === targetBoard && itemsRef.current === before) await explicitCloudSave(targetBoard);
  }

  const notifyTileAction = useTileHandler(showToast);
  const deleteTile = useTileHandler(async (id: string) => {
    const targetBoard = boardRef.current;
    const target = itemsRef.current.find(item => item.id === id);
    if (!target) return;
    if (target.approved) {
      showToast('Unapprove this item before deleting it.', 'err');
      return;
    }
    if (!await askEditor({ title: 'Delete this item?', detail: 'This will remove the item from the current board. You can Undo it.',
      accept: 'Delete item', danger: true })) return;
    if (!workspaceLive.current || boardRef.current !== targetBoard || itemsRef.current.find(item => item.id === id) !== target) return;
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
      || event.ctrlKey || editGestureRef.current || touchPointersRef.current.size) return;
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
    if (!stage || event.button !== 0 || !event.isPrimary
      || (!fromButton && (modifiersRef.current.space || event.ctrlKey)) || editGestureRef.current || touchPointersRef.current.size) return;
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
    if (mouseGestureRef.current || editGestureRef.current || !wantsStagePan(event, modifiersRef.current.space)) return;
    event.preventDefault();
    event.stopPropagation();
    const stage = event.currentTarget;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
    mouseGestureRef.current = { pointer: event.pointerId, kind: 'pan', camera: cameraRef.current[board],
      start: stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()) };
    stage.style.cursor = 'grabbing';
  }

  function onStagePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    if (isStageControl(event.target) || editGestureRef.current || mouseGestureRef.current) return;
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

  // Glisse generates tool buttons from its item arrays and hardcodes native titles.
  // Transfer only those titles to the editor tooltip delegate without replacing the buttons.
  const dockTooltipRef = React.useCallback((dock: HTMLDivElement | null) => {
    dock?.querySelectorAll<HTMLButtonElement>('.lg-toolbar-item[title]').forEach(button => {
      button.dataset.tooltip = button.title;
      button.removeAttribute('title');
    });
  }, [board, heavyBusy]);

  const clipStart = worldToScreen({ x: contentBounds.x, y: contentBounds.y }, cam);
  const clipEnd = worldToScreen({ x: contentBounds.x + contentBounds.width,
    y: contentBounds.y + contentBounds.height }, cam);
  const artboardClip = `inset(${Math.max(0, clipStart.y)}px ${Math.max(0, viewport.width - clipEnd.x)}px ${Math.max(0, viewport.height - clipEnd.y)}px ${Math.max(0, clipStart.x)}px)`;

  return (
    <div className="sb-app bg-black text-neutral-200 select-none" data-theme="dark"
      style={chromeFrame ? { '--sb-frame-top': `${chromeFrame.y}px` } as React.CSSProperties : undefined}>
      <div className="sb-editor-chrome">
        <Glass className="sb-toolbar-material sb-shell-corner sb-shell-corner-left" variant="clear">
          <Button ref={projectsButtonRef} icon={<Folder size={17} strokeWidth={1.5} aria-hidden="true" />}
            aria-label="Projects" aria-controls="sb-projects-panel" aria-expanded={projectsOpen}
            data-tooltip="Projects" onClick={() => onProjectsOpen(!projectsOpen)} />
        </Glass>
        {projectsOpen && <ProjectPanel catalog={catalog} onCommand={command => void projectCommand(command)}
          onClose={() => { onProjectsOpen(false); projectsButtonRef.current?.focus(); }} />}
        <Glass className="sb-toolbar-material sb-shell-corner sb-shell-corner-right" variant="clear">
          <Button icon={<StyleboardIcon name="settings" />} aria-label="Settings" aria-haspopup="dialog" aria-expanded={settingsOpen}
            data-tooltip="Settings" onClick={() => setSettingsOpen(true)} />
        </Glass>
        <div className="sb-editor-top" ref={topChromeRef}>
          <Glass variant="clear" className="sb-toolbar-material sb-toolbar-position">
      <Toolbar
        className="sb-toolbar"
        aria-label="Workspace controls"
        items={[
          <SegmentedControl
            className="sb-tabs"
            aria-label="Boards"
            data-tooltip="Switch between Moodboard and Styleboard"
            items={[{ value: 'moodboard', label: 'Moodboard' }, { value: 'styleboard', label: 'Styleboard' }]}
            value={board}
            onValueChange={value => switchBoard(value as BoardKey)}
            size="lg"
          />,
          <div className="sb-canvas-size" role="group" aria-label="Canvas size">
            <Input value={formW} aria-label="Canvas width" data-tooltip="Canvas width" onValueChange={value => editCanvasDimension('w', value)} trailing="px" inputMode="numeric" className="sb-canvas-size-input" />
            <StyleboardIcon name="x" />
            <Input value={formH} aria-label="Canvas height" data-tooltip="Canvas height" onValueChange={value => editCanvasDimension('h', value)} trailing="px" inputMode="numeric" className="sb-canvas-size-input" />
          </div>,
          <Button size="sm" className="sb-recalc-button" tint="#f4cb65" aria-label="Recalc canvas size" data-tooltip="Apply the artboard dimensions" onClick={applyCanvasSize}>Recalc</Button>,
          <Glass className="sb-zoom-control" role="group" aria-label="Canvas zoom">
            <button type="button" aria-label="Zoom out" data-tooltip="Zoom out" onClick={() => zoomAt(1 / 1.1)}><StyleboardIcon name="zoomOut" /></button>
            <output aria-label="Zoom level">{scale < 0.01 ? Math.round(scale * 10000) / 100 : Math.round(scale * 100)}%</output>
            <button type="button" aria-label="Zoom in" data-tooltip="Zoom in" onClick={() => zoomAt(1.1)}><StyleboardIcon name="zoomIn" /></button>
          </Glass>,
        ]}
      />

      </Glass>
        </div>
        <div className="sb-editor-bottom" ref={bottomChromeRef}>
          <Glass variant="clear" className="sb-toolbar-material sb-dock-position">
      <Toolbar
        className="sb-tool-dock"
        aria-label="Board tools"
        ref={dockTooltipRef}
        items={[
          <div className="sb-add-media-slot">
            <Button className="sb-add-media-button" data-tooltip="Add media" {...{ popovertarget: 'sb-add-media-options' }} onClick={event => {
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
                <button type="button" data-tooltip="Upload image or video" onClick={() => { mediaPopoverRef.current?.hidePopover(); mediaFileInputRef.current?.click(); }}><StyleboardIcon name="image" /> Upload image or video</button>
                <button type="button" data-tooltip="Paste image from clipboard" onClick={() => { mediaPopoverRef.current?.hidePopover(); void pasteImageFromClipboard(); }}><StyleboardIcon name="clipboard" /> Paste image from clipboard</button>
              </Glass>
            </div>
            <input ref={mediaFileInputRef} type="file" accept="image/*,video/mp4,video/webm,video/ogg,video/quicktime" hidden onChange={async event => { const input = event.currentTarget; const file = input.files?.[0]; input.value = ''; if (file) await addImageBlob(file); }} />
          </div>,
          [{ label: 'Paste link from clipboard', icon: <StyleboardIcon name="link" />, onSelect: pasteLinkFromClipboard }],
          board === 'styleboard'
            ? [{ label: heavyBusy ? 'Collecting…' : 'Collect', icon: <StyleboardIcon name="combine" />, disabled: heavyBusy || heavyCooldown, onSelect: () => runHeavy('collect', collectFill) }]
            : [{ label: heavyBusy ? 'Shuffling…' : 'Shuffle', icon: <span className="sb-shuffle-button-label"><StyleboardIcon name="shuffle" />{heavyBusy ? 'Shuffling…' : 'Shuffle'}</span>, disabled: heavyBusy || heavyCooldown, onSelect: shuffleFill }],
          board === 'moodboard' && <Glass className="sb-intensity-control" role="group" aria-label="Shuffle intensity">
            <button type="button" aria-label="Decrease shuffle intensity by 10" data-tooltip="Decrease shuffle intensity by 10" disabled={moodShuffleIntensity === 0} onClick={() => { setIntensityDraft(null); setMoodShuffleIntensity(value => Math.max(0, value - 10)); }}><StyleboardIcon name="minus" /></button>
            <input type="text" inputMode="numeric" aria-label="Shuffle intensity value" data-tooltip="Set shuffle intensity from 0 to 100" value={intensityDraft ?? String(moodShuffleIntensity)} onChange={event => setIntensityDraft(event.currentTarget.value)} onBlur={event => { if (intensityDraft !== null) commitIntensityDraft(event.currentTarget.value); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }} />
            <button type="button" aria-label="Increase shuffle intensity by 10" data-tooltip="Increase shuffle intensity by 10" disabled={moodShuffleIntensity === 100} onClick={() => { setIntensityDraft(null); setMoodShuffleIntensity(value => Math.min(100, value + 10)); }}><StyleboardIcon name="plus" /></button>
          </Glass>,
          board === 'styleboard' && <Button size="sm" icon={<StyleboardIcon name="download" />}
            data-design-mode={designMode} data-glisse-refraction={designMode === 'design' ? 'off' : undefined}
            tint={designMode === 'archive' ? '#f4cb65' : undefined}
            className={designMode === 'archive' ? 'sb-recalc-button sb-design-export' : 'sb-design-export'}
            disabled={exportingBoard || !hasApprovedStyleboardReferences(board, items)}
            aria-busy={exportingBoard} aria-label={designMode === 'design' ? 'Generate design.md from approved media' : 'Download ZIP of approved media and links'}
            data-tooltip={exportingBoard ? 'Preparing export' : designMode === 'design' ? 'Generate design.md from approved media'
              : designStatus.state === 'daily' ? 'Download ZIP. Design generation resets at midnight UTC.' : 'Download ZIP of approved media and links'}
            onClick={exportApprovedDesign}>{designMode === 'design' ? 'design.md' : '.zip'}</Button>,
          <Button size="sm" className="sb-reset-button" data-tooltip="Reset the artboard view" onClick={resetView}>Reset view</Button>,
          <Button className="sb-glisse-save" aria-label={savingBoard ? 'Saving board to database' : cloudEnabled ? 'Save board to database' : 'Save board on this device'} data-tooltip={savingBoard ? 'Saving board' : cloudEnabled ? 'Save board to database' : 'Save board on this device'} disabled={savingBoard} aria-busy={savingBoard} onClick={saveBoardToCloud} tint="#30d158" loading={savingBoard}>Save</Button>,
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
        onContextMenu={event => { if (event.ctrlKey && !isStageControl(event.target)) event.preventDefault(); }}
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
            } as React.CSSProperties}>
            <ReactiveDots viewportRef={containerRef} spacing={GRID * scale} radius={scale} tx={tx} ty={ty} />
          </div>
          <ViewportOverview rects={overviewRects} width={viewport.width} height={viewport.height} />
          <div className="sb-canvas absolute left-0 top-0" style={{
            transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
            transformOrigin: '0 0',
            '--tile-px': `${1 / scale}px`, '--tile-inverse-scale': 1 / scale,
            '--sb-hud-inset-screen': TILE_HUD_INSET,
            '--sb-hud-gap': `${TILE_HUD_GAP}px`,
            '--sb-hud-button-size': `${TILE_HUD_BUTTON}px`,
          } as React.CSSProperties}>
            {visibleTiles.map(it => {
              const { width, height } = getTileDisplayExtent(it);
              return <Tile
                key={it.id}
                item={it}
                displayWidth={width}
                displayHeight={height}
                spaceHeld={spaceHeld}
                ctrlHeld={ctrlHeld}
                isMoodboard={board === 'moodboard'}
                onDelete={deleteTile}
                onApprove={approveTile}
                onMediaView={updateMediaView}
                selected={selectedId === it.id}
                swapTarget={swapTargetId === it.id}
                compactHud={!tileHudFits(width * scale, height * scale, board === 'styleboard' ? scale : 0)}
                canResize={Math.min(width, height) * scale >= TILE_RESIZE_MIN_SIDE}
                compactHudAnchor={selectedId === it.id && chromeFrame ? placeCompactTileControls({
                  ...worldToScreen(itemWorldRect(it), cam), width: width * scale, height: height * scale,
                }, chromeFrame) : undefined}
                compactHudHostRef={compactHudHostRef}
                notify={notifyTileAction}
                mediaAllowed={mediaTileIds.has(it.id)}
                mediaActive={activeMediaId === it.id}
                onActiveMediaChange={onActiveMediaChange}
                onSelect={setSelectedId}
                onStartSwap={beginTileSwap}
                onStartResize={beginTileResize}
              />;
            })}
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

      {projectEditor && editingProject && <Modal open onOpenChange={visible => { if (!visible) setProjectEditor(null); }}
        title="Edit project" size="md" className="sb-site-dialog" data-glisse-refraction="off"
        footer={<><Button onClick={() => setProjectEditor(null)}>Cancel</Button>
          <Button tint="#85c5ff" disabled={!projectEditor.name.trim()} onClick={saveProjectEditor}>Save</Button></>}>
        <form className="sb-dialog-form" onSubmit={event => { event.preventDefault(); saveProjectEditor(); }}>
          <label>Project name<Input autoFocus value={projectEditor.name} aria-label="Project name" maxLength={80}
            onValueChange={name => setProjectEditor({ id: editingProject.id, name })} /></label>
        </form>
        <div className="sb-project-editor-actions">
          <Button disabled={!catalog.workspaces.some(w => w.projectId === editingProject.id && !w.archived && w.id !== SHARED_PROJECT)}
            onClick={() => { setProjectEditor(null); void projectCommand({ kind: 'archive-project-workspaces', id: editingProject.id }); }}>
            Archive workspaces
          </Button>
          <Button onClick={() => { setProjectEditor(null); void projectCommand({ kind: 'remove-project', id: editingProject.id }); }}>
            Remove project
          </Button>
        </div>
      </Modal>}
      {sharing && <ProjectShareDialog key={sharing.projectId} projectName={sharing.name}
        draft={sharing.draft && { snapshot: sharing.draft.snapshot, workspaces: sharing.draft.ids.length, total: sharing.draft.total,
          unavailable: sharing.draft.unavailable, includesShared: sharing.draft.includesShared }}
        current={sharing.current} onClose={() => setSharing(null)}
        onPublish={async () => {
          const { projectId: folderId, draft } = sharing;
          if (!draft) throw new ProjectShareError('invalid');
          const publish = async () => {
            const latest = loadProjectCatalog(localStorage);
            const ids = latest.workspaces.filter(w => w.projectId === folderId && !w.archived).map(w => w.id).sort();
            if (!latest.projects.some(project => project.id === folderId) || JSON.stringify(ids) !== JSON.stringify(draft.ids)
              || getProjectShareRecord(localStorage, folderId)) throw new ProjectShareError('invalid');
            const record = await publishProjectShare(draft.snapshot);
            if (getProjectShareRecord(localStorage, folderId)) {
              await revokeProjectShare(record.revokeKey);
              throw new ProjectShareError('invalid');
            }
            const remembered = saveProjectShareRecord(localStorage, folderId, record);
            setSharing(previous => previous?.projectId === folderId ? { ...previous, current: record, draft: null } : previous);
            return { record, remembered };
          };
          return typeof navigator.locks?.request === 'function'
            ? navigator.locks.request('styleboard-project-share:' + folderId, publish) : publish();
        }} onRevoke={async record => {
          const folderId = sharing.projectId;
          await revokeProjectShare(record.revokeKey);
          if (getProjectShareRecord(localStorage, folderId, 0)?.revokeKey === record.revokeKey) removeProjectShareRecord(localStorage, folderId);
          setSharing(previous => previous?.current?.revokeKey === record.revokeKey ? { ...previous, current: null } : previous);
        }} />}
      {editorDialog}
      {settingsOpen && <Modal open onOpenChange={visible => { if (!visible) setSettingsOpen(false); }}
        title="Settings" size="md" className="sb-site-dialog sb-settings-window" data-glisse-refraction="off"
        footer={<Button onClick={() => setSettingsOpen(false)}>Done</Button>}>
        <OpenRouterSettings status={designStatus} busy={settingsBusy}
          onConnect={() => void changeOpenRouterConnection(true)} onDisconnect={() => void changeOpenRouterConnection(false)} />
        <section className="sb-settings-storage" aria-label="Board storage">
          <h3>Board storage</h3>
          <p>{cloudEnabled ? 'Cloud sync is enabled for this workspace.' : 'Stored on this device only.'}</p>
          {cloudEnabled && <Button onClick={() => { setSettingsOpen(false); setSetupGuideOpen(true); }}>Board storage details</Button>}
        </section>
      </Modal>}
      <BoardStorageDialog open={setupGuideOpen} onClose={() => setSetupGuideOpen(false)} />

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
  item, displayWidth, displayHeight, onDelete, onApprove, onMediaView, spaceHeld, ctrlHeld, isMoodboard,
  selected, swapTarget, compactHud, canResize, compactHudAnchor, compactHudHostRef, notify,
  mediaAllowed, mediaActive, onActiveMediaChange, onSelect, onStartResize, onStartSwap
}: {
  item: SBItem;
  displayWidth: number;
  displayHeight: number;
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
  const width = displayWidth;
  const height = displayHeight;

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
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomOut" />} aria-label="Zoom out media" data-tooltip="Zoom out media" disabled={mediaZoom === 50} onClick={() => setMediaZoom(value => Math.max(50, value - 10))} />
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomIn" />} aria-label="Zoom in media" data-tooltip="Zoom in media" disabled={mediaZoom === 300} onClick={() => setMediaZoom(value => Math.min(300, value + 10))} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-top-right" role="group" aria-label="Media reset"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top right' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="reset" />} aria-label="Reset media view" data-tooltip="Reset media view" disabled={view.zoom === 100 && view.x === 0 && view.y === 0} onClick={() => onMediaView(item.id, { zoom: 100, x: 0, y: 0 })} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-bottom-left" role="group" aria-label="Media movement"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'bottom left' }}>
          <Button className="sb-tile-hud-button sb-tile-drag-toggle" size="md" icon={<Hand size={16} strokeWidth={1} absoluteStrokeWidth className="sb-control-icon" aria-hidden="true" />} aria-label="Pan media" aria-pressed={panMode} data-tooltip="Move content inside tile" onClick={() => { onSelect(item.id); setDragMode(panMode ? null : 'pan'); }} />
          <Button className="sb-tile-hud-button sb-tile-drag-toggle" size="md" icon={<StyleboardIcon name="move" />} aria-label="Move tile" aria-pressed={moveMode} data-tooltip="Swap tile positions" onPointerDown={event => startTileSwap(event, true)} onClick={event => {
            if (event.detail !== 0) return;
            onSelect(item.id);
            setDragMode(moveMode ? null : 'move');
          }} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-bottom-right" role="group" aria-label="Media actions"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'bottom right' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="copy" />} aria-label="Copy media or link" data-tooltip="Copy media or link" onClick={() => void copyMedia()} />
          <Button className="sb-tile-hud-button sb-tile-approve" tint="#30d158" size="md" icon={<StyleboardIcon name="check" />} aria-label={item.approved ? 'Unapprove item' : 'Approve item'} aria-pressed={item.approved} data-tooltip={item.approved ? 'Unapprove' : 'Approve'} onClick={() => onApprove(item.id)} />
          <Button className="sb-tile-hud-button sb-tile-delete" size="md" icon={<StyleboardIcon name="trash" />} tint="#ff453a" disabled={item.approved} aria-label="Delete item" data-tooltip={item.approved ? 'Unapprove before deleting' : 'Delete'} onClick={() => onDelete(item.id)} />
        </div>
      </> );

  return (
    <div
      ref={rootRef}
      onPointerEnter={event => setHovered(event.pointerType !== 'touch')}
      onPointerLeave={() => setHovered(false)}
      data-selected={selected}
      data-tile-id={item.id}
      data-approved={item.approved ? "true" : undefined}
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
          : "sb-tile rounded-xl border border-neutral-800 bg-neutral-900 shadow-lg")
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

function AuthoringApp() {
  const [catalog, setCatalog] = useState(() => loadProjectCatalog(localStorage));
  const [projectsOpen, setProjectsOpen] = useState(false);
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== PROJECT_CATALOG_KEY && event.key !== null && !event.key.startsWith(PROJECT_TOMBSTONE_PREFIX)) return;
      const latest = loadProjectCatalog(localStorage);
      setCatalog(current => ({ ...latest, active: hasOpenWorkspace(latest, current.active)
        ? current.active : latest.active }));
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, []);

  const onProjectAction = (action: ProjectAction) => {
    try {
      const { catalog: latest } = recordProjectAction(localStorage, action);
      setCatalog(current => {
        const shouldOpen = (action.kind === 'select' || action.kind === 'new-workspace') && hasOpenWorkspace(latest, action.id);
        const active = shouldOpen ? action.id : hasOpenWorkspace(latest, current.active) ? current.active : latest.active;
        return { ...latest, active };
      });
      if (action.kind === 'new-workspace') return hasOpenWorkspace(latest, action.id);
      if (action.kind === 'new-project') return latest.projects.some(p => p.id === action.id);
      return true;
    } catch { return false; }
  };
  return <>
    <AppInner key={catalog.active} projectId={catalog.active} catalog={catalog}
      projectsOpen={projectsOpen} onProjectsOpen={setProjectsOpen} onProjectAction={onProjectAction} />
    <EditorTooltips key={catalog.active} />
  </>;
}

export default function App() {
  const [shareKey, setShareKey] = useState(() => readProjectShareRoute(location.hash));
  useEffect(() => {
    const handleHash = () => setShareKey(readProjectShareRoute(location.hash));
    window.addEventListener('hashchange', handleHash);
    return () => window.removeEventListener('hashchange', handleHash);
  }, []);
  // The fragment stays reloadable; it is not part of HTTP URLs or referrers.
  // Never mount editing, storage hydration or cloud requests on a share route.
  return shareKey !== undefined ? <ProjectShareViewer readKey={shareKey} /> : <AuthoringApp />;
}
