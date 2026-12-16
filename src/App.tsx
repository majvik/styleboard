import { PlaybackButtons, useTilePlayback } from './MediaPlaybackControls';
import { createPlaybackSession, type PlaybackSession } from './playback-session';
import { playbackFields, putPlaybackBlob, type PlaybackState } from './media-playback';
import { attachSiteScroll, siteFrameUrl } from './site-resume';
import { useMoodboardComments } from './MoodboardComments';
import { localCardComments } from './comment-anchors';
import { WorkspaceComments } from './WorkspaceComments';
import { localWorkspaceComments } from './workspace-comments';
import { HostedAccess } from './HostedAccess';
import { HostedReviewGate } from './HostedReviewGate';
import { HOSTED_BOARDS,UNAVAILABLE_PROJECT_MEDIA,authorizedHostedSelection,buildHostedSave,checkHostedWorkspace,hostedBackupReferences,hostedSaveAcknowledged,hostedRequest,hostedUpload,HostedRequestError,localAuthoringHost,makeHostedDraft,makeHostedReviewUrl,readHostedReviewRoute,scopedStorage,type HostedCatalogAction,type HostedCatalogReply,type HostedEditorState,type HostedOwnerState,type HostedReviewRecord,type HostedWorkspace,type VolatileHostedRecovery,type WorkspaceStorage } from './hosted-workspace';
import {blankEditorPanelHit,listenForOutsidePanelTap} from './outside-panel-dismiss';
import {WorkspaceSettingsContent,focusSettingsTitle,workspaceSettingsRole,workspaceSettingsAllowsAi} from './WorkspaceSettingsContent';
import { expandStyleboard, insertStyleboard, scrollStyleboardDetail, styleboardDetailCamera, styleboardMasonry } from './styleboard-masonry';
import { useStyleboardTags } from './StyleboardTags';
import { boardDropPoint, INTERNAL_BOARD_DRAG, isBoardTransfer, readBoardDrop } from './artboard-drop';
import { PROJECT_CATALOG_KEY, PROJECT_TOMBSTONE_PREFIX, SHARED_PROJECT, WORKSPACE_VIEW_KEY, hasOpenWorkspace, loadProjectCatalog, loadWorkspaceView, newProjectId, newWorkspaceId, projectStorageKey,
  recordProjectAction, saveProjectValue, withProjectCatalogLock, type ProjectAction, type ProjectCatalog, type WorkspaceView } from './projects';
import { ProjectPanel, type ProjectCommand, type WorkspaceSharing } from './ProjectPanel';
import { ProjectShareDialog } from './ProjectShareDialog';
import { ProjectShareViewer } from './ProjectShareViewer';
import { ProjectShareError, type ProjectShareRecord, prepareProjectShare, readProjectShareRoute, publishProjectShare,
  getProjectShareRecord, saveProjectShareRecord, revokeProjectShare, removeProjectShareRecord } from './project-share';
import { useEditorDialog } from './EditorDialog';
import { EditorTooltips } from './EditorTooltips';
import { ReactiveDots } from './ReactiveDots';
import { CANVAS_RATIO, MAX_ARTBOARD_SIDE, canvasFromCloud, canvasToCloud, containingCanvas, fitsCanvas,
  needsModernArtboard, proportionalSize, sameCanvasSize, validCanvasSize, type CanvasSize } from './editor-artboard';
import { createPortal } from 'react-dom';
import { artboardStartCamera, frameBetweenChrome, placeCompactTileControls, videoHudGeometry, type StageFrame } from './editor-overlays';
import { copyTileLink, copyTileMedia } from './media-clipboard';
import { idleImagePreviewCost, makeLocalMediaPreviewPool, type LocalMediaPreviewPool, type MediaPreviewLease } from './local-media-preview';
import { shuffleMoodboardToFill } from './shuffle';
import { LARGE_MOODBOARD_THRESHOLD, layoutLargeMoodboard, partitionMoodboardShuffleSlots } from './mood-layout';
import { useVisibleTiles } from './useVisibleTiles';
import { ViewportOverview } from './ViewportOverview';
import { screenToWorld, worldToScreen, zoomAtScreenPoint } from './viewport-engine';
import { computeResizeDraft } from './resize';
import { isStageControl, isStageVideo, isStageComment, wantsStagePan } from './stage-pointer';
import { compactEditorMatches, placeCompactApproval, subscribeCompactEditor, subscribeTabletEditor, tabletEditorMatches } from './compact-editor';
import { CompactBoardControls, CompactButton } from './CompactBoardControls';
import { BOARD_CARD_LIMIT, MAX_LOCAL_MEDIA_BYTES, boardExternalUrl, boardPasteTarget, localMediaKind,
  makeBoardAddLimiter, makeWorkspaceWriteGuard, parseSavedBackupBoard, type AddLease, type LocalWriteResult } from './board-beta';
import React, { useEffect, useRef, useState, useLayoutEffect } from "react";
import { remoteLoad, remoteSaveNow, remoteSetupStatus, verifyRemoteSetup, type RemoteBoard, type RemoteSaveError } from './remote';
import { createProjectBackup, readProjectBackup, restoreProjectBackup, ProjectBackupError, type BackupProjectInput } from './project-backup';
import { stageProjectBackupMedia } from './project-backup-media';
import { BoardStorageDialog } from './BoardStorageDialog';
import { isDesignPreviewEligible, collectStyleboardExport, hasApprovedStyleboardReferences, requestStyleboardZipDownload, styleboardArchiveEntries } from './design-export';
import { designAiRequest, designAuthDestination, designButtonMode, prepareDesignPreviews, type DesignStatus } from './styleboard-ai';
import { makeExportZip } from './export-zip';
import { makeHostedOriginalResolver } from './hosted-export-originals';
import { Check, ChevronDown, ClipboardPaste, Combine, Copy, Download, Folder, Hand, ImagePlus, Link2, Minus, Move, Plus, RotateCcw, Settings2, Shuffle, Trash2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Checkbox, Glass, Input, Modal, Progress, SegmentedControl, Spinner, Toolbar } from 'glisse';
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
  playback?: PlaybackState;
  mediaView?: { zoom: number; x: number; y: number };
  natW?: number;       // пиксельная ширина исходного изображения
  natH?: number;       // пиксельная высота исходного изображения
  natR?: number;       // нат. аспект = natW / natH (кэш)
  board?: BoardKey;    // опционально для дебага и будущих миграций
  version?: string; mediaKey?:string; // Hosted content identity; never inferred from signed URLs.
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

function loadCanvasSize(board: BoardKey, fallback: CanvasSize, projectId: string, disk?: ReturnType<typeof makeWorkspaceWriteGuard>, store:WorkspaceStorage=localStorage): CanvasSize {
  try {
    const key = 'sb:canvas:' + board;
    const raw = disk ? disk.read(key, value => !!JSON.parse(value) && typeof JSON.parse(value) === 'object')
      : store.getItem(projectStorageKey(projectId, key));
    const saved = JSON.parse(raw || 'null');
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

function probeLocalDimensions(url: string, kind: 'image' | 'video'): Promise<{w:number;h:number} | null> {
  return new Promise(resolve => {
    const media = kind === 'image' ? new Image() : document.createElement('video');
    let done = false;
    const finish = (w: number, h: number) => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      media.onload = media.onerror = null;
      if (media instanceof HTMLVideoElement) media.onloadedmetadata = null;
      media.removeAttribute('src');
      resolve(w > 0 && h > 0 ? {w,h} : null);
    };
    const timer = window.setTimeout(() => finish(0,0), 6500);
    media.onerror = () => finish(0,0);
    if (media instanceof HTMLImageElement) {
      media.referrerPolicy = 'no-referrer';
      media.onload = () => finish(media.naturalWidth, media.naturalHeight);
    } else {
      media.preload = 'metadata';
      media.onloadedmetadata = () => finish(media.videoWidth, media.videoHeight);
    }
    media.src = url;
  });
}

// Минимальные логи
const LOG = {
  placement: false,     // одна строка на добавление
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
function loadBoard(key: BoardKey, projectId: string, disk?: ReturnType<typeof makeWorkspaceWriteGuard>, store:WorkspaceStorage=localStorage): SBItem[] {
  try {
    const storageKey = 'styleboard:' + key;
    const raw = disk ? disk.read(storageKey, value => { parseSavedBackupBoard(value);return true; })
      : store.getItem(projectStorageKey(projectId, storageKey));
    return parseSavedBackupBoard(raw) as SBItem[];
  } catch { return []; }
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

function tileHudFits(width: number, height: number, border: number, site: boolean) {
  // The site HUD adds a still picker to the existing five-button maximum row. A 1px world border
  // is scaled with the tile, while the HUD and its insets stay in screen pixels.
  const rowWidth = (site ? 6 : 5) * TILE_HUD_BUTTON + (site ? 4 : 3) * TILE_HUD_GAP;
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


// --- utils ---
function clamp(v:number, lo:number, hi:number){ return Math.max(lo, Math.min(hi, v)); }


// === IndexedDB for media blobs ===
const IDB_NAME = 'styleboard';
const IDB_STORE = 'media';
// было: 1
const IDB_VERSION = 2; // ← чтобы не «даунгрейдить» существующую БД
type SBMediaRow = { id: string; blob: Blob; mime: string; createdAt: number };

// helper для полного удаления БД (используем при ?sb=clear)

function idbOpen(mediaScope?:string): Promise<IDBDatabase> {
  const database=mediaScope ? IDB_NAME+":"+mediaScope : IDB_NAME;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(database, IDB_VERSION);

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
        const req2 = indexedDB.open(database); // откроет текущую (старшую) версию БД
        req2.onsuccess = () => resolve(req2.result);
        req2.onerror = () => reject(req2.error);
        return;
      }
      reject(err);
    };
  });
}

async function idbPutBlob(blob: Blob, id = crypto.randomUUID(), mediaScope?:string): Promise<string> {
  const db = await idbOpen(mediaScope);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
      const row: SBMediaRow = { id, blob, mime: blob.type || 'application/octet-stream', createdAt: Date.now() };
      tx.objectStore(IDB_STORE).add(row);
    });
    return id;
  } finally { db.close(); }
}

async function idbRemoveStagedMedia(ids: readonly string[], mediaScope?:string) {
  if (!ids.length) return;
  const db = await idbOpen(mediaScope);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () => reject(tx.error);
      const store = tx.objectStore(IDB_STORE);
      for (const id of ids) store.delete(id);
    });
  } finally { db.close(); }
}

async function idbGetBlob(id: string, mediaScope?:string): Promise<Blob | null> {
  const db = await idbOpen(mediaScope);
  try {
    return await new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      tx.onerror = tx.onabort = () => reject(tx.error);
      const req = tx.objectStore(IDB_STORE).get(id);
      req.onsuccess = () => resolve(req.result ? (req.result as SBMediaRow).blob : null);
      req.onerror = () => reject(req.error);
    });
  } finally { db.close(); }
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

// A tile's handlers must see the latest board even when a camera move skips its render.
function useTileHandler<A extends unknown[], R>(handler: (...args: A) => R) {
  const ref = useRef(handler);
  useLayoutEffect(() => { ref.current = handler; }, [handler]);
  return React.useCallback((...args: A) => ref.current(...args), []);
}

type WorkspaceProps = {
  catalog: ProjectCatalog; projectId: string; projectsOpen: boolean;
  onProjectsOpen: (open: boolean) => void; onProjectAction: (action: ProjectAction) => boolean|Promise<boolean>;
  onBackupRestored: (catalog: ProjectCatalog) => void;
  storage:WorkspaceStorage; mediaScope?:string; demo?:boolean; hosted?:HostedEditorState; hostedDraft?:ReturnType<typeof makeHostedDraft>;
  hostedCatalog?:HostedCatalogReply;
  onHostedOpen?:(id:string,beforeLeave:()=>boolean)=>Promise<void>;
  onHostedAction?:(command:HostedCatalogAction,beforeLeave:()=>boolean)=>Promise<void>;
  onHostedRefresh?:()=>Promise<void>;
  onHostedLock?:()=>void;
  onHostedShareChanged?:(id:string,expiresAt:number|null)=>void;
};
function AppInner({ catalog, projectId, projectsOpen, onProjectsOpen, onProjectAction, onBackupRestored,
  storage:localStorage,mediaScope,demo,hosted,hostedDraft,hostedCatalog,onHostedOpen,onHostedAction,onHostedRefresh,onHostedShareChanged,onHostedLock }: WorkspaceProps) {
  const localPreviewPool = React.useMemo(() => makeLocalMediaPreviewPool(id => idbGetBlob(id, mediaScope)), [mediaScope]);
  useEffect(() => () => localPreviewPool.clear(), [localPreviewPool]);
  const legacyWorkspace = projectId === SHARED_PROJECT && !demo && !hosted;
  const [cloudPass,setCloudPass] = useState<string|null>(null);
  const cloudPassRef = useRef<string|null>(null);
  const cloudEnabled = legacyWorkspace && cloudPass !== null;
  const [cloudBusy,setCloudBusy] = useState(false);
  const cloudOperation = useRef(false);
  const [cloudReview,setCloudReview] = useState<(RemoteBoard & { board:BoardKey; backupOffered:boolean }) | null>(null);
  const { ask: askEditor, element: editorDialog } = useEditorDialog();
  const projectsButtonRef = useRef<HTMLButtonElement>(null);
  const [workspaceSharePrompt,setWorkspaceSharePrompt]=useState<{id:string;name:string;revision:number}|null>(null);
  const [workspaceReviewUrl,setWorkspaceReviewUrl]=useState('');
  const [hostedSharePrivate,setHostedSharePrivate]=useState(false);
  const [hostedBusy,setHostedBusy]=useState(false);
  const hostedOperation=useRef(false);
  const uploadCache=useRef(new Map<string,string>());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [projectEditor, setProjectEditor] = useState<{ id: string; name: string } | null>(null);
  const editingProject = projectEditor && catalog.projects.find(project => project.id === projectEditor.id);
  const [sharing, setSharing] = useState<{ projectId: string; name: string; current: ProjectShareRecord | null;
    draft: (ReturnType<typeof prepareProjectShare> & { ids: string[]; includesShared: boolean }) | null } | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [backupBusy,setBackupBusy] = useState(false);
  const backupOperation = useRef(false);
  const backupPicker = useRef<HTMLInputElement>(null);
  const backupHref = useRef<string|null>(null);
  const [readyBackup,setReadyBackup] = useState<{ href:string; filename:string; onDownload?:()=>void }|null>(null);
  useEffect(() => () => { if (backupHref.current) URL.revokeObjectURL(backupHref.current); }, []);
  const workspaceLive = useRef(true);
  const mountedWorkspace=useRef(catalog.workspaces.find(workspace=>workspace.id===(hosted?.workspace.workspaceId??projectId)));
  useEffect(() => { workspaceLive.current = true; return () => { workspaceLive.current = false; }; }, []);
  const [savedView] = useState(() => loadWorkspaceView(localStorage, projectId));
  const [board, setBoard] = useState<BoardKey>(() => new URLSearchParams(location.search).has('styleboardAi') ? 'styleboard' : savedView.board);
  const commentsAllowed=!demo && (hosted ? !hosted.readKey : localAuthoringHost(location.hostname));
  const moodComments=useMoodboardComments({enabled:commentsAllowed&&board==='moodboard', mode:hosted?'owner':'local',
    onPointerStart:()=>containerRef.current?.focus({preventScroll:true}),
    request:(scope,draft)=>hosted ? hostedRequest('comments',draft,undefined,hosted.workspace.workspaceId,draft?undefined:scope)
      : localCardComments(localStorage,projectId,scope,draft,navigator.locks)});
  const confirmedBoard=board==='moodboard'&&moodComments.on ? hostedDraft?.latest().boards.moodboard : undefined;
  const confirmedCards=React.useMemo(()=>new Map(confirmedBoard?.items.map(card=>[card.id,card])),[confirmedBoard]);
  const [workspaceDisk] = useState(() => makeWorkspaceWriteGuard(
    key => localStorage.getItem(projectStorageKey(projectId,key)),
    (key,value) => saveProjectValue(localStorage,projectId,key,value)));
  const [saveProblems,setSaveProblems] = useState<Partial<Record<string,Exclude<LocalWriteResult,'saved'>>>>({});
  function markLocalSave(key: string, status: LocalWriteResult) {
    setSaveProblems(previous => {
      const problem=status==='saved' ? undefined : status;
      return previous[key]===problem ? previous : {...previous,[key]:problem};
    });
  }
  function saveWorkspaceData(key:string,value:string) {
    const status=hostedDraft&&!hostedDraft.isCurrent()?'conflict':workspaceDisk.write(key,value);
    if(status!=='saved')hostedDraft?.rememberVolatileDraft(key,value);
    markLocalSave(key,status);
    return status==='saved';
  }
  function saveBoard(key: BoardKey, items: SBItem[], owner: string) {
    return owner===projectId && saveWorkspaceData('styleboard:'+key, JSON.stringify(items));
  }
  const [items, setItems] = useState<SBItem[]>(() => loadBoard(board, projectId, workspaceDisk));
  const currentSaveProblem=saveProblems['styleboard:'+board] || saveProblems['sb:canvas:'+board];
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      for (const key of ['styleboard:'+board, 'sb:canvas:'+board]) {
        const changedHostedDraft=hostedDraft&&hostedDraft.isRelatedStorageEvent(event.key)&&!hostedDraft.isCurrent();
        const changedLocalDraft=!hostedDraft&&(event.key===null || event.key===(mediaScope?'sb:hosted-v1:'+mediaScope+':':'')+projectStorageKey(projectId,key))&&workspaceDisk.stale(key);
        if(changedHostedDraft||changedLocalDraft)markLocalSave(key,'conflict');
      }
    };
    window.addEventListener('storage',onStorage);
    return () => window.removeEventListener('storage',onStorage);
  },[board,projectId,workspaceDisk,mediaScope,hostedDraft]);
  const compactEditor = React.useSyncExternalStore(subscribeCompactEditor, compactEditorMatches, () => false);
  const tablet = React.useSyncExternalStore(subscribeTabletEditor, tabletEditorMatches, () => false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [activeMediaId, setActiveMediaId] = useState<string | null>(null);
  const onActiveMediaChange = React.useCallback((id: string, active: boolean) => {
    setActiveMediaId(current => active ? id : current === id ? null : current);
  }, []);
  const [itemsBoard, setItemsBoard] = useState<BoardKey>(board);
  const [setupGuideOpen, setSetupGuideOpen] = useState(false);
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

  const reserveBoardAdd = useRef(makeBoardAddLimiter<BoardKey>());

  function beginBoardAdd() {
    const target = boardRef.current, epoch = boardSelectionEpochRef.current;
    const lease = reserveBoardAdd.current(target, () => itemsRef.current.length,
      () => workspaceLive.current && boardRef.current === target && boardSelectionEpochRef.current === epoch);
    if (!lease) showToast('This board has reached its 100-card limit. Delete a card before adding another.', 'err');
    return lease;
  }

  async function pasteLinkFromClipboard() {
    const lease = beginBoardAdd();
    if (!lease) return;
    try {
      const text = await navigator.clipboard.readText();
      if (lease.current()) await addUrl(text, lease);
    } catch {
      if (lease.current()) showToast('Clipboard access is unavailable. Focus the board and use Paste.', 'err');
    } finally { lease.release(); }
  }

  async function pasteImageFromClipboard() {
    const lease = beginBoardAdd();
    if (!lease) return;
    try {
      const clipboard = await navigator.clipboard.read();
      for (const entry of clipboard) {
        const type = entry.types.find(type => localMediaKind(type) === 'image');
        if (!type) continue;
        const blob = await entry.getType(type);
        if (lease.current()) await addMediaBlob(blob, lease);
        return;
      }
      if (lease.current()) showToast('No supported image in the clipboard.', 'err');
    } catch {
      if (lease.current()) showToast('Clipboard access is unavailable. Focus the board and use Paste.', 'err');
    } finally { lease.release(); }
  }

  function planBoardAdd(base: SBItem[], candidate: SBItem, drop?: StagePoint): SBItem[] | null {
    if (base.length >= BOARD_CARD_LIMIT) return null;
    const w = WRef.current, h = HRef.current;
    if (candidate.board === 'moodboard') return reflowMoodboard([...base, candidate], w, h, moodShuffleIntensity);
    return insertStyleboard(base, candidate, w, h, GUTTER, drop);
  }

  function commitBoardAdd(lease: AddLease, candidate: SBItem, drop?: StagePoint, prepared?: {base: SBItem[]; next: SBItem[]; w: number; h: number}) {
    if (!lease.canWrite()) return false;
    const base = itemsRef.current;
    const next = prepared?.base === base && prepared.w === WRef.current && prepared.h === HRef.current
      ? prepared.next : planBoardAdd(base, candidate, drop);
    if (!next) { showToast('This card cannot fit on the canvas.', 'err'); return false; }
    setItemsUndo(current => current === base && lease.canWrite() ? next : current);
    if (itemsRef.current !== next) return false;
    if (candidate.board === 'styleboard') {
      setStyleDetail(null);
      styleReveal.current = candidate.id;
    }
    setSelectedId(candidate.id);
    showToast('Added', 'ok');
    return true;
  }

  async function addMediaBlob(blob: Blob, supplied?: AddLease, drop?: StagePoint) {
    const lease = supplied ?? beginBoardAdd();
    if (!lease) return;
    let staged: string | null = null;
    try {
      if (!lease.canWrite()) return;
      const mediaKind = localMediaKind(blob.type);
      if (!mediaKind) { showToast('Choose a supported image or video file.', 'err'); return; }
      if (!blob.size || blob.size > MAX_LOCAL_MEDIA_BYTES) { showToast('Media must be between 1 byte and 96 MiB.', 'err'); return; }
      const objectUrl = URL.createObjectURL(blob);
      let dim: {w:number;h:number} | null;
      try { dim = await probeLocalDimensions(objectUrl, mediaKind); }
      finally { URL.revokeObjectURL(objectUrl); }
      if (!lease.current()) return;
      if (!dim) { showToast('This browser could not decode the file; nothing was saved.', 'err'); return; }
      if (!lease.canWrite()) { showToast('This board has reached its 100-card limit.', 'err'); return; }
      const idbId = crypto.randomUUID();
      const candidate: SBItem = { id: uid(), url: IDB_URL_PREFIX + idbId, kind: mediaKind, gx:0, gy:0,
        ...cellsFromPxNoCrop(dim.w, dim.h), natW: dim.w, natH: dim.h, natR: dim.w / dim.h,
        approved:false, board:boardRef.current };
      const base = itemsRef.current, w = WRef.current, h = HRef.current;
      const next = planBoardAdd(base, candidate, drop);
      if (!next) { showToast('This card cannot fit on the canvas.', 'err'); return; }
      if (!lease.canWrite()) return;
      staged = await idbPutBlob(blob, idbId, mediaScope);
      if (commitBoardAdd(lease, candidate, drop, {base,next,w,h})) staged = null;
    } catch {
      if (lease.current()) showToast('Could not store the file on this device. Nothing was added.', 'err');
    } finally {
      lease.release();
      if (staged) await idbRemoveStagedMedia([staged], mediaScope).catch(() => undefined);
    }
  }

  async function addBoardEntries(entries: readonly (File | string)[], drop?: StagePoint) {
    const target = boardRef.current, generation = boardSelectionEpochRef.current;
    for (const entry of entries) {
      if (!workspaceLive.current || boardRef.current !== target || boardSelectionEpochRef.current !== generation) return;
      const lease = beginBoardAdd();
      if (!lease) return;
      if (typeof entry === 'string') await addUrl(entry, lease, drop);
      else await addMediaBlob(entry, lease, drop);
    }
  }

  function shuffleFill() {
    const strength = intensityDraft === null ? moodShuffleIntensity
      : readShuffleIntensity(intensityDraft) ?? moodShuffleIntensity;
    if (strength === 0) return;
    void runShuffle(() => setItemsUndo(prev => {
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

  function handleBoardDrop(event: React.DragEvent<HTMLDivElement>) {
    const stage = event.currentTarget;
    if (event.type === 'drop') stage.removeAttribute('data-drop-active');
    if (event.defaultPrevented || !stage.contains(event.target as Node) || !isBoardTransfer(event.dataTransfer.types)) return;
    // Block the browser opening a file or navigating away, but only on the editor viewport.
    event.preventDefault();
    const available = workspaceLive.current && itemsBoard === board && boardRef.current === board &&
      !editGestureRef.current && !mouseGestureRef.current && !touchGestureRef.current &&
      !hostedBusy && !savingBoard && !heavyBusy && !document.querySelector('dialog[open]');
    const point = available ? boardDropPoint(stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()),
      cameraRef.current[board], canvasByBoardRef.current[board], GRID) : null;
    if (event.type !== 'drop') {
      event.dataTransfer.dropEffect = point ? 'copy' : 'none';
      stage.toggleAttribute('data-drop-active', Boolean(point));
      return;
    }
    if (!point) return;
    const entries = readBoardDrop(event.dataTransfer);
    if (!entries.length) { showToast('Drop a supported image, video or HTTP(S) link.', 'err'); return; }
    void addBoardEntries(entries, tagMatches || styleDetail ? undefined : point);
  }

  const handleBoardPaste = useTileHandler((event: ClipboardEvent) => {
    const clipboard = event.clipboardData;
    if (!clipboard || event.defaultPrevented || !boardPasteTarget(event.target, document.activeElement, containerRef.current,
      !!document.querySelector('dialog[open]'))) return;
    const files = Array.from(clipboard.items ?? []).filter(entry => entry.kind === 'file' && localMediaKind(entry.type))
      .map(entry => entry.getAsFile()).filter((file): file is File => file !== null);
    if (files.length) { event.preventDefault(); void addBoardEntries(files); return; }
    const url = boardExternalUrl(clipboard.getData('text/plain') || '');
    if (url) { event.preventDefault(); void addUrl(url); }
  });

  useEffect(() => {
    window.addEventListener('paste', handleBoardPaste);
    return () => window.removeEventListener('paste', handleBoardPaste);
  }, [handleBoardPaste]);

  const [cameraByBoard, setCameraByBoard] = useState<Record<BoardKey, BoardCamera>>(() => ({
    moodboard: savedView.cameras.moodboard ?? { scale: 1, tx: 0, ty: 0 },
    styleboard: savedView.cameras.styleboard ?? { scale: 1, tx: 0, ty: 0 },
  }));
  const cameraRef = useRef(cameraByBoard);
  const initializedCameraRef = useRef<Record<BoardKey, boolean>>({
    moodboard: Boolean(savedView.cameras.moodboard), styleboard: Boolean(savedView.cameras.styleboard),
  });
  const initialStyleboardEmptyRef = useRef(false);
  const [styleDetail, setStyleDetail] = useState<string | null>(null);
  const styleDetailView = useRef<{left:number;right:number;posterAspect?:number}>();
  const styleReveal = useRef<string | null>(null);
  const transientCamera = useRef<{
    saved: BoardCamera; overview: BoardCamera; filter: string | null; detail: string | null; frame: string;
  } | null>(null);
  const storedStyleCamera = () => transientCamera.current?.saved ?? cameraRef.current.styleboard;
  const lastSavedViewRef = useRef(JSON.stringify(savedView));
  const saveWorkspaceView = React.useCallback(() => {
    const cameras: WorkspaceView['cameras'] = {};
    if (initializedCameraRef.current.moodboard) cameras.moodboard = cameraRef.current.moodboard;
    // Do not preserve the temporary framing that waits for the first real Styleboard content.
    if (initializedCameraRef.current.styleboard && !initialStyleboardEmptyRef.current) cameras.styleboard = storedStyleCamera();
    const value = JSON.stringify({ board, cameras });
    if (value !== lastSavedViewRef.current && saveProjectValue(localStorage, projectId, WORKSPACE_VIEW_KEY, value)) {
      lastSavedViewRef.current = value;
    }
  }, [board, projectId,localStorage]);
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

  const [savingBoard, setSavingBoard] = useState(false);
  const [exportingBoard, setExportingBoard] = useState(false);
  const settingsRole=workspaceSettingsRole(demo,hosted);
  const designAllowed=workspaceSettingsAllowsAi(settingsRole);
  const [designChecking,setDesignChecking]=useState(false);
  const [designStatus, setDesignStatus] = useState<DesignStatus>({ state: 'unavailable' });
  const exportTaskRef = useRef({ epoch: 0, busy: false });
  const designMode = designAllowed && items.some(item => item.approved && effectiveMediaKind(item) !== 'site'
    && isDesignPreviewEligible(item,!!hosted))
    ? designButtonMode(designStatus) : 'archive';
  useEffect(() => {
    const url = new URL(location.href);
    const returned = url.searchParams.get('styleboardAi');
    if (!returned || !designAllowed) return;
    setSettingsOpen(true);
    url.searchParams.delete('styleboardAi');
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    showToast(returned === 'connected'
      ? 'OpenRouter connected. Click design.md to review sending previews.'
      : 'OpenRouter was not connected. You can still export a ZIP.', returned === 'connected' ? 'ok' : 'err');
  }, [designAllowed]);
  useEffect(() => {
    if (!designAllowed || board !== 'styleboard' && !settingsOpen) return;
    let active = true;
    const refresh = () => {
      if (exportTaskRef.current.busy) return;
      setDesignChecking(true);
      void designAiRequest('status').then(status => {
        if (active && !exportTaskRef.current.busy) setDesignStatus(status);
      }).catch(() => { if (active && !exportTaskRef.current.busy) setDesignStatus({ state: 'unavailable' }); })
        .finally(()=>{if(active)setDesignChecking(false);});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); };
  }, [board, settingsOpen,designAllowed]);
  useEffect(() => {
    if (!designAllowed || board !== 'styleboard' || !designStatus.retryAt) return;
    const timer = window.setTimeout(() => {
      void designAiRequest('status').then(setDesignStatus).catch(() => setDesignStatus({ state: 'unavailable' }));
    }, Math.max(1000, designStatus.retryAt - Date.now() + 200));
    return () => window.clearTimeout(timer);
  }, [board, designStatus.retryAt,designAllowed]);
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
  const editingItems = resizeDraft?.board === board && resizeDraft.base === items ? resizeDraft.items : items;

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
    markBoardEdit();
    pushHistory(prev);
    itemsRef.current = next;
    setItems(next);
  }

  // Captured frames follow the media, not edits to a card's geometry.
  function restorePlayback(snapshot:SBItem[]) {
    const live = new Map(itemsRef.current.map(item => [item.id,item]));
    return snapshot.map(item => {
      const current = live.get(item.id);
      return current && item.url === current.url && item.mediaKey === current.mediaKey && item.version === current.version
        ? {...item,playback:current.playback} : {...item,playback:playbackFields(item.playback)};
    });
  }

  function undoLast() {
    const snap = historyRef.current.pop();
    if (!snap) return;
    markBoardEdit();
    redoRef.current.push(cloneSnap(itemsRef.current));
    setBoardCanvas(boardRef.current, snap.canvas);
    itemsRef.current = restorePlayback(snap.items);
    setItems(itemsRef.current);
  }

  function redoLast() {
    const snap = redoRef.current.pop();
    if (!snap) return;
    markBoardEdit();
    historyRef.current.push(cloneSnap(itemsRef.current));
    setBoardCanvas(boardRef.current, snap.canvas);
    itemsRef.current = restorePlayback(snap.items);
    setItems(itemsRef.current);
  }

  // canvas size per board
  const [canvasByBoard, setCanvasByBoard] = useState<{[K in BoardKey]: {w:number; h:number}}>(() => ({
    moodboard: loadCanvasSize('moodboard', { w: 3840, h: 2160 }, projectId, workspaceDisk),
    styleboard: loadCanvasSize('styleboard', { w: 3840, h: 3840 }, projectId, workspaceDisk),
  }));

  const canvasByBoardRef = useRef(canvasByBoard);
  useLayoutEffect(()=>{
    if(!hostedDraft)return;
    return ()=>{
      const target=boardRef.current;
      hostedDraft.rememberVolatileDraft('styleboard:'+target,JSON.stringify(itemsRef.current));
      hostedDraft.rememberVolatileDraft('sb:canvas:'+target,JSON.stringify({version:2,...canvasByBoardRef.current[target]}));
    };
  },[hostedDraft]);

  function setBoardCanvas(targetBoard: BoardKey, size: CanvasSize) {
    if (sameCanvasSize(canvasByBoardRef.current[targetBoard], size)) return;
    const next = { ...canvasByBoardRef.current, [targetBoard]: size };
    canvasByBoardRef.current = next;
    setCanvasByBoard(next);
    saveWorkspaceData('sb:canvas:' + targetBoard, JSON.stringify({ version: 2, ...size }));
  }

  function markBoardEdit() {
    void onProjectAction({ kind: 'edit', id: projectId, at: Date.now() });
  }

  const canvas = canvasByBoard[board];
  const canvasW = canvas.w;
  const canvasH = canvas.h;

  // форма ввода привязана к активному табу
  const [formW, setFormW] = useState(canvasW.toString());
  const [formH, setFormH] = useState(canvasH.toString());


  // Состояние для тяжелых действий
  const [heavyBusy, setHeavyBusy] = useState(false);
  const [heavyCooldown, setHeavyCooldown] = useState(false);
  const heavyPendingRef = useRef(false);
  const boardSelectionEpochRef = useRef(0);

  async function runShuffle(job: () => void) {
    if (heavyPendingRef.current) return;
    const target = 'moodboard';
    if (boardRef.current !== target) return;
    const epoch = boardSelectionEpochRef.current;
    heavyPendingRef.current = true;
    setHeavyBusy(true);
    try {
      // Let the progress card paint, without depending on an animation frame
      // (which may be suspended) to release the Shuffle operation.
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
    const sizeChanged = !sameCanvasSize(size, { w: canvasW, h: canvasH });
    if (!sizeChanged && board !== 'styleboard') return;
    const cols = Math.floor(size.w / GRID);
    const rows = Math.floor(size.h / GRID);
    const current = itemsRef.current;
    let layout: SBItem[] | null = current;
    if (board === 'styleboard') {
      layout = styleboardMasonry(current, cols, rows, GUTTER);
    } else if (!fitsCanvas(size, current)) {
      layout = reflowMoodboard(current, cols, rows, moodShuffleIntensity);
    }
    if (!layout) {
      showToast('These items need a larger canvas.', 'err');
      return;
    }
    if (!sizeChanged && layout === current) return;
    pushHistory(current);
    markBoardEdit();
    if (layout !== current) {
      itemsRef.current = layout;
      setItems(layout);
    }
    setBoardCanvas(board, size);
    if (board === 'styleboard') {
      setStyleDetail(null);
      styleReveal.current = layout[0]?.id ?? null;
    } else if (!current.length || layout !== current) {
      const currentCam = cameraRef.current[board];
      setCam({ tx: currentCam.tx + (canvasW - size.w) * currentCam.scale / 2,
        ty: currentCam.ty + (canvasH - size.h) * currentCam.scale / 2 });
    }
    showToast(sizeChanged ? 'Canvas updated' : 'Layout updated', 'ok');
  }

  const containerRef = useRef<HTMLDivElement | null>(null);
  const topChromeRef = useRef<HTMLDivElement | null>(null);
  const bottomChromeRef = useRef<HTMLDivElement | null>(null);
  const mobileTopChromeRef = useRef<HTMLDivElement | null>(null);
  const mobileBottomChromeRef = useRef<HTMLDivElement | null>(null);
  const compactHudHostRef = useRef<HTMLDivElement | null>(null);
  const { matches: tagMatches, toolbar: tagToolbar } = useStyleboardTags({
    enabled: board === 'styleboard' && itemsBoard === board, workspaceId: projectId, canGenerate: designAllowed, hosted: !!hosted,
    scope: JSON.stringify([mediaScope, hosted?.workspace.workspaceId ?? projectId]), items, selectedId,
    getKind: effectiveMediaKind, resolveLocalBlob: url => idbGetBlob(idFromIdbUrl(url), mediaScope),
    ask: askEditor, settings: () => setSettingsOpen(true), notify: showToast,
  });
  const [baseFrame, setChromeFrame] = useState<(StageFrame & { dockStart: number }) | null>(null);
  const tagsInset = tagToolbar && baseFrame && baseFrame.height > 100 ? 44 : 0;
  const chromeFrame = baseFrame && { ...baseFrame, y: baseFrame.y + tagsInset, height: baseFrame.height - tagsInset };
  const measureChromeFrame = () => {
    const stage = containerRef.current;
    const mobileTop = mobileTopChromeRef.current;
    const mobileBottom = mobileBottomChromeRef.current;
    // On desktop the top wrapper still holds the Comments launcher, not the toolbar.
    const topPanel = mobileBottom?.getClientRects().length && mobileTop?.getClientRects().length ? mobileTop : topChromeRef.current;
    const bottomPanel = mobileBottom?.getClientRects().length ? mobileBottom : bottomChromeRef.current;
    if (!stage) return null;
    const stageRect = stage.getBoundingClientRect();
    const bottomRect = bottomPanel?.getBoundingClientRect();
    return {
      ...frameBetweenChrome(stageRect, topPanel?.getBoundingClientRect(), bottomRect),
      dockStart: bottomRect ? bottomRect.left - stageRect.left : 0,
    };
  };
  useLayoutEffect(() => {
    const measure = () => {
      const next = measureChromeFrame();
      setChromeFrame(previous => previous?.x === next?.x && previous?.y === next?.y
        && previous?.width === next?.width && previous?.height === next?.height
        && previous?.dockStart === next?.dockStart ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [containerRef.current, topChromeRef.current, bottomChromeRef.current,
      mobileTopChromeRef.current, mobileBottomChromeRef.current]) {
      if (element) observer.observe(element);
    }
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  // The R-tree, hit tests and media budgets consume this exact projection.
  // Never send a filtered, enlarged or temporarily displaced card to storage.
  const filteredItems = React.useMemo(() => {
    if (!tagMatches) return editingItems;
    const matches = editingItems.filter(card => tagMatches.has(card.id));
    return styleboardMasonry(matches, W, H, GUTTER) ?? matches;
  }, [editingItems, tagMatches, W, H]);
  const filterKey = tagMatches ? JSON.stringify([...tagMatches].sort()) : null;
  const detailId = board === 'styleboard' && styleDetail && filteredItems.some(card => card.id === styleDetail)
    ? styleDetail : null;
  const displayItems = React.useMemo(() => {
    const card = detailId && filteredItems.find(item => item.id === detailId);
    return card ? expandStyleboard(filteredItems, detailId, W, GUTTER, styleDetailView.current, effectiveMediaKind(card))
      : filteredItems;
  }, [filteredItems, detailId, W]);
  const detail = detailId ? displayItems.find(card => card.id === detailId) : undefined;
  const detailRect = detail && itemWorldRect(detail);
  const contentBounds = React.useMemo(() => getBoardViewportBounds(displayItems, canvas), [displayItems, canvas]);
  useLayoutEffect(() => {
    if (board !== 'styleboard') return;
    if (styleDetail && !detailId) setStyleDetail(null);
    if (tagMatches) {
      if (selectedId && !tagMatches.has(selectedId)) setSelectedId(null);
      if (activeMediaId && !tagMatches.has(activeMediaId)) setActiveMediaId(null);
    }
  }, [board, styleDetail, detailId, tagMatches, selectedId, activeMediaId]);
  const displayEdge = React.useMemo(() => board === 'moodboard'
    ? { gridWidth: W, gridHeight: H, pixelWidth: canvasW, pixelHeight: canvasH } : undefined,
    [board, W, H, canvasW, canvasH]);
  const { visibleTiles, viewport, mediaTileIds, autoplayTileIds, autoplayPolicy, overviewRects, pickTileAt, getTileDisplayExtent } =
    useVisibleTiles(displayItems, cam, GRID, containerRef, selectedId, effectiveMediaKind, activeMediaId, contentBounds, board, displayEdge, true);
  // Reserve the warning's row for card controls only. Never move or reframe the board.
  const showAutoplayNotice = autoplayPolicy.showNotice && settingsRole !== 'review';
  const noticeBesideDock = (chromeFrame?.dockStart ?? 0) >= 280;
  const stripSpace = showAutoplayNotice && chromeFrame && !noticeBesideDock
    ? Math.min(30, Math.max(0, chromeFrame.height - 60)) : 0;
  const controlFrame = chromeFrame && stripSpace
    ? {...chromeFrame, height: chromeFrame.height - stripSpace}
    : chromeFrame;
  const panelBlankHit=useTileHandler((event:Pick<MouseEvent,'target'|'clientX'|'clientY'>)=>
    blankEditorPanelHit(event,containerRef.current,point=>pickTileAt(point)));
  useEffect(()=>{
    if(!projectsOpen&&!settingsOpen)return;
    return listenForOutsidePanelTap(document,panelBlankHit,()=>{
      if(projectsOpen)onProjectsOpen(false);
      if(settingsOpen)setSettingsOpen(false);
    });
  },[projectsOpen,settingsOpen,onProjectsOpen,panelBlankHit]);
  const touchPointersRef = useRef(new Map<number, StagePoint>());
  const touchGestureRef = useRef<StageTouch | null>(null);
  const touchMovedRef = useRef(false);
  const mouseGestureRef = useRef<{ pointer: number; kind: 'pan' | 'inspect'; start: StagePoint; camera: BoardCamera } | null>(null);
  const editGestureRef = useRef<StageEdit | null>(null);
  const playbackScope = JSON.stringify([mediaScope, hosted?.workspace.workspaceId ?? projectId, board]);
  const playbackSession = React.useMemo(() => createPlaybackSession(playbackScope, {
    current:id => workspaceLive.current && boardRef.current === board
      ? itemsRef.current.find(card => card.id === id) : undefined,
    writeBlob:(_cardId,id,blob) => putPlaybackBlob(() => idbOpen(mediaScope),IDB_STORE,id,blob),
    notify:() => showToast('Could not save this preview. The previous frame is kept.', 'err'),
    apply:(card,playback,deliberate) => {
      const previous = itemsRef.current;
      const merge = (rows:SBItem[]) => rows.map(row => row.id === card.id ? {...row,playback} : row);
      const next = merge(previous);
      // A periodic snapshot must not interrupt a pointer drag or become an Undo step.
      const edit = editGestureRef.current;
      if (edit?.kind === 'resize' && edit.base === previous) {
        edit.base = next;
        edit.draft = edit.draft === previous ? next : merge(edit.draft);
        setResizeDraft(edit.draft === next ? null : {board,base:next,items:edit.draft});
      }
      itemsRef.current = next;
      setItems(next);
      if (deliberate) markBoardEdit();
    },
  }), [playbackScope]);
  useLayoutEffect(() => {
    playbackSession.activate();
    return () => playbackSession.retire();
  },[playbackSession]);
  async function syncPlayback() {
    try {
      return await playbackSession.flush() && workspaceLive.current && boardRef.current === board;
    } catch {
      showToast('Could not finish saving the preview. Try Save again.', 'err');
      return false;
    }
  }
  useLayoutEffect(() => {
    if (compactEditor && editGestureRef.current) clearStageGestures();
  }, [compactEditor]);
  useEffect(() => () => {
    const edit = editGestureRef.current;
    if (edit?.kind === 'resize') cancelResizeFrame(edit);
  }, []);
  const [swapTargetId, setSwapTargetId] = useState<string | null>(null);
  const focusedTileRef = useRef<string | null>(null);
  const modifiersRef = useRef({ space: false, commentSpace: false, ctrl: false });


  function resetView() {
    const frame = measureChromeFrame();
    if (!frame?.width || !frame.height) return;
    const scale = window.matchMedia('(max-width: 680px), (pointer: coarse)').matches ? 0.42 : 1;
    const initialStyleboard = board === 'styleboard'
      && (!initializedCameraRef.current.styleboard || initialStyleboardEmptyRef.current);
    const first = board === 'styleboard' ? items[0] : undefined;
    const leftAligned = board === 'styleboard' && (!first || first.gx === 0);
    const start = artboardStartCamera(frame, { width: canvasW, height: canvasH }, scale, leftAligned);
    if (first?.gx === 0 && first.gy === 0) start.ty = frame.y + tagsInset;
    // Left-aligned Styleboard starts flush on phones. Do not change the
    // framing gutter (used for controls) or a camera the user has placed.
    setCam(leftAligned && window.matchMedia('(max-width: 600px)').matches ? { ...start, tx: 0 } : start);
    if (board === 'styleboard') initialStyleboardEmptyRef.current = initialStyleboard && !first;
  }


  // Only transient views change the inspection camera. Backups and workspace
  // preferences keep the user's real camera. Restore it after closing or clearing.
  useLayoutEffect(() => {
    if (board !== 'styleboard' || !chromeFrame?.width || !chromeFrame.height) return;
    const frame = chromeFrame;
    const live = cameraRef.current.styleboard;
    const previous = transientCamera.current;
    const saved = previous?.saved ?? live;
    if (!filterKey && !detailId) {
      transientCamera.current = null;
      if (previous) setCam(saved);
      const pending = styleReveal.current;
      styleReveal.current = null;
      const card = pending && items.find(item => item.id === pending);
      if (!card) return;
      const x = card.gx * GRID * saved.scale + saved.tx;
      const y = card.gy * GRID * saved.scale + saved.ty;
      const w = Math.min(frame.width, card.gw * GRID * saved.scale);
      const h = Math.min(frame.height, card.gh * GRID * saved.scale);
      setCam({tx: saved.tx + clamp(x, frame.x, frame.x + frame.width - w) - x,
        ty: saved.ty + clamp(y, frame.y, frame.y + frame.height - h) - y});
      return;
    }
    const key = [frame.width, frame.height, frame.y, W, H].join(':');
    if (previous?.filter === filterKey && previous.detail === detailId && previous.frame === key) return;
    const overview = previous?.filter !== filterKey
      ? (filterKey ? { scale: saved.scale, tx: frame.x, ty: frame.y } : saved)
      : previous.detail ? previous.overview : live;
    transientCamera.current = { saved, overview, filter: filterKey, detail: detailId, frame: key };
    const anchor = detailId && filteredItems.find(card => card.id === detailId);
    if (!detailRect || !anchor) { setCam(overview); return; }
    setCam(styleboardDetailCamera(detailRect, itemWorldRect(anchor), frame, live, MAX_CAMERA_SCALE));
  }, [board, filterKey, detailId, W, H, items.length, chromeFrame?.width, chromeFrame?.height, chromeFrame?.y, items]);

  const detailScrollY = useTileHandler((camera: BoardCamera, distance: number) =>
    chromeFrame && detailRect ? scrollStyleboardDetail(detailRect, chromeFrame, camera, distance) : undefined);
  const detailScrollable = !!(detailRect && chromeFrame
    && scrollStyleboardDetail(detailRect, chromeFrame, cam, 0) !== undefined);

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

  function offerBackupDownload(blob: Blob, filename: string, onDownload?:()=>void) {
    if (backupHref.current) URL.revokeObjectURL(backupHref.current);
    const href=URL.createObjectURL(blob);
    backupHref.current=href;
    setReadyBackup({href,filename,onDownload});
  }

  function buildLocalBackup(recovery = false): BackupProjectInput | null {
    const latest=hosted?catalog:loadProjectCatalog(localStorage);
    const active=latest.workspaces.find(w=>w.id===(hosted?.workspace.workspaceId??projectId))
      ?? (hosted&&recovery?mountedWorkspace.current:undefined);
    if (!active) return null;
    const partial=hostedDraft?.hasIncompleteBase()===true;
    if(partial&&!recovery)throw new ProjectBackupError('changed','This older draft has missing parts. Use the partial recovery ZIP before leaving this tab.');
    const folder=hosted?undefined:latest.projects.find(p=>p.id===active.projectId);
    const members=!recovery && folder ? latest.workspaces.filter(w=>w.projectId===folder.id) : [active];
    const suffix=partial?' partial recovery':' recovery';
    const name=recovery ? active.name.slice(0,80-suffix.length)+suffix : folder?.name ?? active.name;
    return {name,pinned:recovery ? false : folder?.pinned ?? false,workspaces:members.map(workspace=>{
      const localId=hosted?SHARED_PROJECT:workspace.id;
      const isCurrent=localId===projectId;
      const backupItems=(items:SBItem[])=>hosted?hostedBackupReferences(items):items;
      const boardData=(key:BoardKey)=>{
        const fallback=key==='moodboard'?{w:3840,h:2160}:{w:3840,h:3840};
        const currentBoard=isCurrent && boardRef.current===key;
        if (recovery && !hosted) return currentBoard ? {canvas:canvasByBoardRef.current[key],items:backupItems(itemsRef.current)} : {canvas:fallback,items:[]};
        // A hosted conflict can affect edits on both boards. The inactive
        // board comes from the current tab's draft, never the other tab.
        if (recovery && currentBoard) return {canvas:canvasByBoardRef.current[key],items:backupItems(itemsRef.current)};
        try {
          const source=localStorage.getItem(projectStorageKey(localId,'styleboard:'+key));
          const stored=parseSavedBackupBoard(source) as SBItem[];
          const savedCanvas=localStorage.getItem(projectStorageKey(localId,'sb:canvas:'+key));
          if (savedCanvas!==null) {
            const size=JSON.parse(savedCanvas);
            if(!size || ![size.w,size.h].every(value=>Number.isSafeInteger(value) && value>0 && value<=MAX_ARTBOARD_SIDE)) throw Error();
          }
          const items=backupItems(currentBoard ? itemsRef.current : stored);
          if(partial&&hostedDraft&&!hostedDraft.isFieldKnown('sb:canvas:'+key as `sb:canvas:${BoardKey}`)){
            const canvas=containingCanvas(key,fallback,items);
            if(!canvas)throw new ProjectBackupError('invalid','The known parts of this older draft do not fit a valid recovery canvas.');
            return {canvas,items};
          }
          return {canvas:isCurrent ? canvasByBoardRef.current[key] : loadCanvasSize(key,fallback,localId,undefined,localStorage),items};
        } catch {
          throw new ProjectBackupError('invalid', 'A saved board could not be read. No full backup was created. Open the board and prepare a recovery backup for work you can see.');
        }
      };
      const view=loadWorkspaceView(localStorage,localId);
      if (isCurrent) {
        view.board=boardRef.current;
        for(const key of BOARD_KEYS) {
          if(initializedCameraRef.current[key] && !(key==='styleboard' && initialStyleboardEmptyRef.current))
            view.cameras[key]=key==='styleboard'?storedStyleCamera():cameraRef.current[key];
        }
      }
      return {id:localId,name:workspace.name,pinned:workspace.pinned,archived:workspace.archived,
        editedAt:workspace.editedAt,openedAt:workspace.openedAt,view,
        boards:{moodboard:boardData('moodboard'),styleboard:boardData('styleboard')}};
    })};
  }

  async function prepareLocalBackup(recovery = false) {
    if (backupOperation.current) return;
    backupOperation.current=true;setBackupBusy(true);
    try {
      const source=buildLocalBackup(recovery);
      if (!source) { showToast('Project not available for backup.', 'err');return; }
      const result=await createProjectBackup(source,async url=>{
        if(isIdbUrl(url)) return idbGetBlob(idFromIdbUrl(url),mediaScope);
        if(!/^(?:data:(?:image|video)\/|blob:)/i.test(url)) return null;
        const response=await fetch(url);
        return response.ok ? response.blob() : null;
      });
      if (!workspaceLive.current) return;
      const base=source.name.replace(/[^\p{L}\p{N}._-]+/gu,'-').slice(0,64) || 'project';
      offerBackupDownload(result.blob,base+'.styleboard.zip');
      const missing=result.unavailableMedia? ` ${result.unavailableMedia} private-media cards were kept without their original files.`:'';
      showToast((recovery ? (hostedDraft?.hasIncompleteBase()
        ? 'Partial recovery ZIP ready. Missing parts were not copied from newer cloud boards.'
        : hosted?'Recovery ZIP prepared for both boards in this tab.':'Recovery ZIP prepared for the current board only.')
        : 'Backup prepared. Download ZIP keeps local originals and external references.')+missing, 'ok');
    } catch(error) {
      showToast(error instanceof ProjectBackupError ? error.message : 'Could not prepare a complete backup.', 'err');
    } finally { backupOperation.current=false;setBackupBusy(false); }
  }

  async function importLocalBackup(file:File) {
    if(backupOperation.current)return;
    backupOperation.current=true;setBackupBusy(true);setSettingsOpen(false);
    try {
      const parsed=await readProjectBackup(file);
      if(!workspaceLive.current)return;
      const confirmed=await askEditor({title:'Restore a new project?',
        detail:'Restore '+parsed.project.name+' as a separate local project, with '+parsed.localAssets+' local originals and '+parsed.externalReferences+' external references.'+(parsed.unavailableMedia?' '+parsed.unavailableMedia+' cards are missing their original files.':'')+' Existing boards stay untouched.',
        accept:'Restore a copy'});
      if(!confirmed || !workspaceLive.current)return;
      const transfer=()=>restoreProjectBackup(parsed,{
        storage:localStorage,
        stageMedia:assets=>stageProjectBackupMedia(()=>idbOpen(mediaScope),IDB_STORE,assets),
        commitCatalog:(prior,next)=>{
          if(!workspaceLive.current || localStorage.getItem(PROJECT_CATALOG_KEY)!==prior)return false;
          const encoded=JSON.stringify(next);
          localStorage.setItem(PROJECT_CATALOG_KEY,encoded);
          return localStorage.getItem(PROJECT_CATALOG_KEY)===encoded;
        },
      });
      const next=await withProjectCatalogLock(demo?'demo':'local',transfer,navigator.locks);
      if(workspaceLive.current){onBackupRestored(next);showToast('Restored as a new project on this device.', 'ok');}
    } catch(error) {
      showToast(error instanceof ProjectBackupError ? error.message : 'Could not restore the project backup.', 'err');
    } finally { backupOperation.current=false;setBackupBusy(false); }
  }

  async function connectLegacyCloud() {
    if (!legacyWorkspace || cloudOperation.current) return;
    setSettingsOpen(false);
    const password = await askEditor({ title:'Connect legacy cloud', detail:'For the shared demo board only. The password stays in this tab. Local boards remain unchanged.',
      accept:'Check connection',field:{name:'Legacy cloud password',password:true} });
    if (!password || !workspaceLive.current || cloudOperation.current) return;
    cloudOperation.current=true;setCloudBusy(true);
    try {
      const setup=await remoteSetupStatus(password);
      const active=setup?.ready ? await verifyRemoteSetup(password) : null;
      if (!workspaceLive.current) return;
      if (!active?.d1Reachable) { showToast('Legacy cloud is unavailable or the password was not accepted. Nothing changed.', 'err'); return; }
      // Clear only this app's obsolete session key after explicit cloud connection.
      try { sessionStorage.removeItem('sb:pass'); } catch { /* Storage can be disabled. */ }
      cloudPassRef.current=password;setCloudPass(password);setCloudReview(null);
      showToast('Legacy cloud connected for this tab. Nothing was loaded or published.', 'ok');
      setSettingsOpen(true);
    } finally { cloudOperation.current=false;setCloudBusy(false); }
  }

  function disconnectLegacyCloud() {
    try { sessionStorage.removeItem('sb:pass'); } catch { /* No persistent state is required. */ }
    cloudPassRef.current=null;setCloudPass(null);setCloudReview(null);setSetupGuideOpen(false);
  }

  async function reviewLegacyCloud() {
    const password=cloudPassRef.current;
    if (!password || !legacyWorkspace || cloudOperation.current) return;
    const target=boardRef.current, epoch=boardSelectionEpochRef.current;
    cloudOperation.current=true;setCloudBusy(true);
    try {
      const remote=await remoteLoad(target,password);
      if (!workspaceLive.current || cloudPassRef.current!==password || boardRef.current!==target || boardSelectionEpochRef.current!==epoch) return;
      if (!remote) { showToast('Could not review the cloud board. Nothing changed.', 'err'); return; }
      setCloudReview({...remote, board:target, backupOffered:false});
      setSettingsOpen(false);
    } finally { cloudOperation.current=false;setCloudBusy(false); }
  }

  async function downloadPreviousCloud() {
    const review=cloudReview;
    if (!review || review.board!==boardRef.current || cloudOperation.current) return;
    cloudOperation.current=true;setCloudBusy(true);
    try {
      const canvas=canvasFromCloud(review.board,review.artboard) ?? canvasByBoardRef.current[review.board];
      const source:BackupProjectInput = { name:'Previous legacy cloud board', pinned:false, workspaces:[{
        id:newWorkspaceId(),name:review.board==='moodboard'?'Moodboard':'Styleboard',pinned:false,archived:false,editedAt:null,
        view:{board:review.board,cameras:{}},boards:{
          moodboard:review.board==='moodboard'?{canvas,items:review.items}:{canvas:{w:3840,h:2160},items:[]},
          styleboard:review.board==='styleboard'?{canvas,items:review.items}:{canvas:{w:3840,h:3840},items:[]},
        },
      }] };
      const result=await createProjectBackup(source,async()=>null);
      if (!workspaceLive.current || boardRef.current!==review.board) return;
      offerBackupDownload(result.blob, 'legacy-cloud-previous.styleboard.zip',
        () => setCloudReview(current=>current===review ? {...review,backupOffered:true}:current));
      showToast('Previous cloud backup prepared. Download and verify it before replacing cloud data.', 'ok');
    } catch (error) {
      showToast(error instanceof ProjectBackupError ? error.message : 'Could not prepare a backup. No cloud data was changed.', 'err');
    } finally { cloudOperation.current=false;setCloudBusy(false); }
  }

  async function explicitCloudSave(targetBoard: BoardKey) {
    const review=cloudReview, password=cloudPassRef.current;
    if (!password || !review || review.board!==targetBoard || !review.backupOffered || cloudOperation.current) return;
    const sourceItems = itemsRef.current.map(({playback: _localOnly, ...item}) => item);
    const before=itemsRef.current, canvas=canvasByBoardRef.current[targetBoard];
    const sourceSize=containingCanvas(targetBoard,canvas,sourceItems);
    if (!sourceSize) { showToast('These cards cannot fit on the largest canvas. Local data was kept.', 'err'); return; }
    if (sourceItems.some(item=>!boardExternalUrl(item.url))) {
      showToast('The legacy demo cloud cannot upload local media. Your files stay on this device; export a full backup.', 'err');return;
    }
    if (needsModernArtboard(sourceSize) && review.artboardMetadataVersion!==1) {
      showToast('This cloud cannot save the larger canvas. Your board stays on this device.', 'err');return;
    }
    const answer=await askEditor({title:'Replace the legacy cloud board?',detail:'Verify that you saved and can open the previous-board backup. This replaces the entire shared demo board. Type REPLACE to confirm.',
      accept:'Replace cloud board',danger:true,field:{name:'REPLACE'}});
    if (answer!=='REPLACE' || !workspaceLive.current || cloudPassRef.current!==password || cloudOperation.current
      || boardRef.current!==targetBoard || itemsRef.current!==before || canvasByBoardRef.current[targetBoard]!==canvas) return;
    cloudOperation.current=true;setSavingBoard(true);
    try {
      await remoteSaveNow(targetBoard,sourceItems,password,review.revision,review.items,{
        overwrite:true,artboard:canvasToCloud(sourceSize),artboardMetadataVersion:review.artboardMetadataVersion,baseArtboard:review.artboard,
      });
      if (workspaceLive.current) { setCloudReview(null);showToast('Cloud demo board replaced. Local data was not changed.', 'ok'); }
    } catch (reason) {
      const error=reason as RemoteSaveError;
      setCloudReview(null);
      showToast(error.code==='board_card_limit' ? 'The cloud card limit was reached. No cloud changes were made.'
        : error.status===409 ? 'The cloud changed. Review it again; your local board is preserved.'
        : 'Could not replace the cloud board. Your local version is preserved.', 'err');
    } finally { cloudOperation.current=false;setSavingBoard(false); }
  }

  async function changeOpenRouterConnection(connect: boolean) {
    if (!designAllowed || settingsBusy) return;
    setSettingsBusy(true);
    try {
      if (connect) {
        const response = await designAiRequest('start');
        const auth = designAuthDestination(response.authorizing);
        if (!auth) throw Error();
        window.location.assign(auth);
      } else {
        const state = await designAiRequest('disconnect');
        if (state.connected===true) throw Error();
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
    if (designMode === 'archive' && previous?.items === items && previous.size === size && !previous.retry && previous.missing===0) {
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
              + ' receive up to 24 small previews. Continue only if they are public, non-confidential and contain no personal data. Hosted private media, originals and site links are not sent.' })) !== null;
          if (!workspaceLive.current || epoch !== task.epoch) return;
        }
      }
      showToast(consent ? 'Preparing approved previews…' : 'Preparing Styleboard ZIP…', 'ok');
      const prepared = await collectStyleboardExport(target, items, {
        getKind: effectiveMediaKind, hostedEditor:!!hosted, resolveLocalBlob: url => idbGetBlob(idFromIdbUrl(url),mediaScope),
        resolveHostedOriginal:hosted && !hosted.readKey ? makeHostedOriginalResolver(hosted.workspace.workspaceId,items) : undefined,
      });
      if (!prepared || epoch !== task.epoch) return;
      if (!prepared.entries.length) {
        showToast(prepared.missingHosted
          ? 'Approved hosted originals could not be downloaded. Save any approval changes and try again.'
          : 'No approved media or public links were available to archive.', 'err');
        return;
      }
      let markdown: string | undefined;
      let notice = '';
      if (consent) {
        const { previews, available } = await prepareDesignPreviews(prepared.previewEntries);
        if (epoch !== task.epoch) return;
        if (!previews.length) notice = 'No usable media previews. ';
        else {
          const result: DesignStatus = await designAiRequest('generate', { previews })
            .catch(() => ({ state: 'unavailable' } as const));
          if (epoch !== task.epoch) return;
          if (result.state === 'generated' && result.markdown) {
            markdown = result.markdown;
            setDesignStatus(previous=>({...previous,state:'daily',retryAt:result.retryAt,connected:result.connected??true}));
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
      const missing = (prepared.missing ? ` ${prepared.missing} approved references were unavailable.` : '')
        + (prepared.missingHosted ? ' Some hosted originals could not be downloaded. Save any approval changes before retrying.' : '');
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
    if (itemsBoard === board && boardRef.current === board) saveBoard(board, items, projectId);
  }, [board, items, itemsBoard, projectId]);

  // Чистим undo/redo при смене борда
  useEffect(() => {
    historyRef.current = [];
    redoRef.current = [];
  }, [board]);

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
    if ((moodComments.on && target?.closest('.sb-card-comments')) || target?.closest('.sb-project-panel, .sb-project-action-popup, .sb-shell-corner, input, textarea, select, [contenteditable]:not([contenteditable="false"])')
      || document.querySelector('dialog[open]')) return;

    if (e.key === 'Escape') {
      clearStageGestures();
      setStyleDetail(null);
      setSelectedId(null);
      setActiveMediaId(null);
    }
    if (!meta && !e.altKey && detailId && chromeFrame
      && (target === containerRef.current || target?.matches('.sb-tile[data-expanded]'))) {
      const step = chromeFrame.height * .8;
      const distance = e.key === 'ArrowDown' ? 48 : e.key === 'ArrowUp' ? -48
        : e.key === 'PageDown' ? step : e.key === 'PageUp' ? -step
        : e.key === 'End' ? Infinity : e.key === 'Home' ? -Infinity : 0;
      const ty = distance ? detailScrollY(cameraRef.current.styleboard, distance) : undefined;
      if (ty !== undefined) { e.preventDefault(); setCam({ty}); return; }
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
    const current = tagMatches ? itemsRef.current.filter(item => tagMatches.has(item.id)) : itemsRef.current;
    if (!meta && e.key.toLowerCase() === 'a' && current.length) {
      const id = current.find(item => item.id === selectedId)?.id ?? current[current.length - 1].id;
      setItemsUndo(arr => arr.map(item => item.id === id ? { ...item, approved: !item.approved } : item));
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      if (compactEditor || e.repeat) return;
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
    let events: { point: StagePoint; delta: number; zoom: boolean }[] = [];
    function flush() {
      frame = 0;
      const batch = events;
      events = [];
      let next = cameraRef.current[board];
      for (const { point, delta, zoom } of batch) {
        if (zoom) next = zoomAtScreenPoint(next, point,
          clamp(next.scale * Math.exp(-delta * 0.0015), MIN_CAMERA_SCALE, MAX_CAMERA_SCALE));
        else {
          const ty = detailScrollY(next, delta);
          if (ty !== undefined) next = {...next, ty};
        }
      }
      setCam(next);
    }
    const onWheel = (event: WheelEvent) => {
      const zoom = event.ctrlKey || event.metaKey;
      if (!zoom && (!event.deltaY || !detailScrollable || (event.target as Element | null)?.closest('video,iframe,button,a'))) return;
      event.preventDefault();
      if (editGestureRef.current || touchGestureRef.current || mouseGestureRef.current?.kind === 'pan') return;
      if (!frame || !bounds) bounds = stage.getBoundingClientRect();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? bounds.height : 1;
      events.push({ point: stagePoint(event.clientX, event.clientY, bounds), delta: event.deltaY * unit, zoom });
      if (!frame) frame = requestAnimationFrame(flush);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      stage.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(frame);
    };
  }, [board, detailScrollable, detailScrollY]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        const held = event.type === 'keydown';
        const video = isStageVideo(event.target);
        // A focused pin/point still gets its native keyboard activation on
        // Space, unless a subsequent pointer-down starts an intentional pan.
        modifiersRef.current.commentSpace = held && isStageComment(event.target) && !document.querySelector('dialog[open]');
        // Own both edges of a pan shortcut, even if dragging moved focus off the video.
        const ownsSpace = held
          ? !document.querySelector('dialog[open]') && (video || !isStageControl(event.target))
          : modifiersRef.current.space;
        if (ownsSpace) {
          event.preventDefault();
          modifiersRef.current.space = held;
          setSpaceHeld(held);
        }
      }
      modifiersRef.current.ctrl = event.ctrlKey;
      setCtrlHeld(event.ctrlKey);
    };
    const reset = () => {
      modifiersRef.current = { space: false, commentSpace: false, ctrl: false };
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

  async function addUrl(input: string, supplied?: AddLease, drop?: StagePoint) {
    const url = boardExternalUrl(input);
    if (!url) { showToast('Paste a valid HTTP or HTTPS link without credentials.', 'err'); return; }
    const lease = supplied ?? beginBoardAdd();
    if (!lease) return;
    try {
      if (!lease.canWrite()) return;
      const kind = detectKind(url);
      const size = kind === 'image' ? await probeLocalDimensions(url, 'image') : null;
      if (!lease.current()) return;
      if (!lease.canWrite()) { showToast('This board has reached its 100-card limit.', 'err'); return; }
      const dimensions = kind === 'image'
        ? cellsFromPxNoCrop((size ?? FALLBACK_IMG).w, (size ?? FALLBACK_IMG).h)
        : {gw:Math.ceil(TILE_IFRAME_W), gh:Math.ceil(TILE_IFRAME_H)};
      commitBoardAdd(lease, { id:uid(), url, kind, gx:0, gy:0, ...dimensions, approved:false,
        natW:size?.w, natH:size?.h, natR:size ? size.w / size.h : undefined, board:boardRef.current }, drop);
    } catch {
      if (lease.current()) showToast('Could not add this link. The board was not changed.', 'err');
    } finally { lease.release(); }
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

  const canProjectCommand=(command:ProjectCommand)=>{
    if(!hosted)return !['share-workspace','stop-sharing-workspace'].includes(command.kind)&&(!demo||command.kind!=='share-project');
    if(!hostedCatalog||hostedBusy||savingBoard||exportTaskRef.current.busy||heavyBusy)return false;
    if(command.kind==='share-project')return false;
    if((command.kind==='archive-workspace'||command.kind==='delete-workspace')&&command.id===hostedCatalog.anchorId)return false;
    return true;
  };
  const hostedSharing:Record<string,WorkspaceSharing|undefined>={};
  for(const w of hostedCatalog?.catalog.workspaces??[])hostedSharing[w.id]=w.shareActive&&typeof w.shareExpiresAt==='number'&&w.shareExpiresAt>Date.now()
    ?{state:'active',expiresAt:w.shareExpiresAt}:{state:'inactive'};

  async function hostedProjectCommand(command:ProjectCommand) {
    if(!hostedCatalog||!onHostedAction||!onHostedOpen||!canProjectCommand(command)||hostedOperation.current)return;
    const id='id' in command?command.id:'';
    const info=hostedCatalog.catalog.workspaces.find(w=>w.id===id);
    const folder=hostedCatalog.catalog.projects.find(p=>p.id===id);
    const current=hosted?.workspace.workspaceId;
    const needsSnapshot=command.kind==='open'||command.kind==='new-workspace'||command.kind==='archive-project-workspaces'
      ||((command.kind==='archive-workspace'||command.kind==='delete-workspace')&&id===current);
    function snapshotLocal(){
      if(!workspaceLive.current)return false;
      const target=boardRef.current;
      return saveBoard(target,itemsRef.current,projectId)&&saveWorkspaceData('sb:canvas:'+target,
        JSON.stringify({version:2,...canvasByBoardRef.current[target]}));
    }
    try{
      if(command.kind==='share-workspace'){
        if(!info||hostedSharing[info.id]?.state==='active')return;
        setHostedSharePrivate(false);
        setWorkspaceSharePrompt({id:info.id,name:info.name,revision:info.revision});
        return;
      }
      if(command.kind==='stop-sharing-workspace'){
        if(!info||hostedSharing[info.id]?.state!=='active')return;
        hostedOperation.current=true;setHostedBusy(true);
        try {
          await hostedRequest('owner-revoke-review',typeof info.shareExpiresAt==='number'?{shareExpiresAt:info.shareExpiresAt}:{},undefined,info.id);
          onHostedShareChanged?.(info.id,null);
          void onHostedRefresh?.().catch(()=>undefined);
          showToast('Review link stopped.', 'ok');
        }finally{hostedOperation.current=false;setHostedBusy(false);}
        return;
      }
      let resolved:HostedCatalogAction|null=null;
      if(command.kind==='open'){
        if(!info||info.archived||id===current)return;
        if(!snapshotLocal()){showToast('Could not save the local draft. The current workspace remains open.', 'err');return;}
        hostedOperation.current=true;setHostedBusy(true);
        try {await onHostedOpen(id,snapshotLocal);}finally{hostedOperation.current=false;setHostedBusy(false);}
        return;
      }else if(command.kind==='new-project'||command.kind==='new-workspace'){
        const label=command.kind==='new-project'?'project':'workspace';
        const name=await askEditor({title:'New '+label,accept:'Create',field:{name:label+' name'}});
        if(!name?.trim()||!workspaceLive.current)return;
        resolved=command.kind==='new-project'?{kind:command.kind,name:name.trim()}:
          {kind:command.kind,name:name.trim(),projectId:command.projectId};
      }else if(command.kind==='rename-project'||command.kind==='rename-workspace'){
        const currentName=(command.kind==='rename-project'?folder:info)?.name;
        if(!currentName)return;
        const name=await askEditor({title:'Rename',accept:'Save name',field:{name:'Name',initial:currentName}});
        if(!name?.trim()||!workspaceLive.current)return;
        resolved={kind:command.kind,id,name:name.trim()};
      }else if(command.kind==='delete-workspace'){
        if(!info||id===hostedCatalog.anchorId)return;
        const confirmation=await askEditor({title:'Permanently delete workspace?',danger:true,accept:'Delete workspace',
          detail:'This removes both saved boards and their comments and stops the Review link. It does not delete other workspaces. Type '+info.name+' to confirm.',
          field:{name:'Workspace name'}});
        if(confirmation?.trim()!==info.name||!workspaceLive.current)return;
        resolved={kind:command.kind,id,name:info.name,revision:info.revision};
      }else if(command.kind==='remove-project'||command.kind==='archive-project-workspaces'){
        if(!folder)return;
        const removing=command.kind==='remove-project';
        const confirmed=await askEditor({title:removing?'Remove project?':'Archive project workspaces?',
          detail:removing?'The project folder will be removed; its workspaces stay under Workspaces.':'The active workspaces in this project move to Archive.',
          accept:removing?'Remove project':'Archive workspaces'});
        if(!confirmed||!workspaceLive.current)return;
        resolved={kind:command.kind,id};
      }else if(command.kind==='move-workspace'){
        resolved={kind:command.kind,id,projectId:command.projectId};
      }else if(command.kind==='pin-project'||command.kind==='pin-workspace'||command.kind==='archive-workspace'||command.kind==='restore-workspace'){
        resolved={kind:command.kind,id};
      }
      if(!resolved||!workspaceLive.current||hostedOperation.current)return;
      if(needsSnapshot&&!snapshotLocal()){showToast('Could not save the local draft. No workspace action was taken.', 'err');return;}
      hostedOperation.current=true;setHostedBusy(true);
      try {await onHostedAction(resolved,snapshotLocal);}finally{hostedOperation.current=false;setHostedBusy(false);}
    }catch(error){
      const code=error instanceof HostedRequestError?error.code:'unavailable';
      showToast(code==='protected_workspace'?'This workspace is protected.'
        :code==='stale_revision'||code==='catalog_changed'?'The cloud workspace changed. Reopen Projects and try again.'
        :code==='timeout'?'No confirmation arrived. Reopen Projects to check before retrying. Your draft is kept.'
        :code==='local_draft_unsaved'?'Could not keep the latest local draft. The current workspace is still open; prepare a recovery backup.'
        :'Could not confirm the cloud workspace action. Your local draft is kept.', 'err');
    }
  }

  async function projectCommand(command: ProjectCommand) {
    if (['open','new-workspace','archive-project-workspaces','archive-workspace','delete-workspace'].includes(command.kind)
      && !await syncPlayback()) return;
    const current = loadProjectCatalog(localStorage);
    const id = 'id' in command ? command.id : '';
    const workspace = current.workspaces.find(w => w.id === id);
    const project = current.projects.find(p => p.id === id);
    if (hosted) {await hostedProjectCommand(command);return;}
    if (command.kind==='share-workspace'||command.kind==='stop-sharing-workspace')return;
    if (command.kind === 'share-project') {
      if (demo) { showToast('Demo stays on this device and cannot create cloud links.', 'err');return; }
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
        && saveWorkspaceData('sb:canvas:' + boardRef.current,
          JSON.stringify({ version: 2, ...canvasByBoardRef.current[boardRef.current] }))) {
        saveWorkspaceView();
        return true;
      }
      showToast('Could not save your edits on this device. The workspace is still open.', 'err');
      return false;
    };
    const update = async (action: ProjectAction) => {
      if (!await onProjectAction(action) && workspaceLive.current) showToast('Could not update the workspace list on this device.', 'err');
    };
    if (command.kind === 'new-project' || command.kind === 'new-workspace') {
      const isProject = command.kind === 'new-project';
      const label = isProject ? 'project' : 'workspace';
      const name = await askEditor({ title: 'New ' + label, accept: 'Create', field: { name: isProject ? 'Project name' : 'Workspace name' } });
      if (!name?.trim() || !workspaceLive.current) return;
      if (command.kind === 'new-project') await update({ kind: 'new-project', id: newProjectId(), name });
      else if (switchSnapshot()) await update({ kind: 'new-workspace', id: newWorkspaceId(), projectId: command.projectId, name, at: Date.now() });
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
      if (name?.trim() && workspaceLive.current) await update({ kind: command.kind, id, name });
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
      await update({ kind: command.kind, id });
      return;
    }
    if (command.kind === 'pin-project') {
      if (project) await update({ kind: command.kind, id });
      return;
    }
    if (!workspace) return;
    if (command.kind === 'open') {
      if (!workspace.archived && id !== projectId && switchSnapshot()) await update({ kind: 'select', id, at: Date.now() });
    } else if (command.kind === 'delete-workspace') {
      if (id === SHARED_PROJECT) return;
      const answer = await askEditor({ title: 'Permanently delete workspace?', danger: true, accept: 'Delete workspace',
        detail: 'This removes the workspace’s local boards and their settings, not cloud data or shared cached media. Type ' + workspace.name + ' to confirm.',
        field: { name: 'Workspace name' } });
      if (answer === null || !workspaceLive.current) return;
      if (answer.trim() !== workspace.name || loadProjectCatalog(localStorage).workspaces.find(w => w.id === id)?.name !== workspace.name) {
        showToast('Workspace name did not match. Nothing was deleted.', 'err'); return;
      }
      await update({ kind: command.kind, id });
    } else if (command.kind === 'move-workspace') {
      await update({ kind: command.kind, id, projectId: command.projectId });
    } else if (command.kind !== 'archive-workspace' || id !== projectId || switchSnapshot()) {
      await update({ kind: command.kind, id });
    }
  }

  async function saveProjectEditor() {
    if (!editingProject || !projectEditor?.name.trim()) return;
    if (await onProjectAction({ kind: 'rename-project', id: editingProject.id, name: projectEditor.name })) setProjectEditor(null);
    else if(workspaceLive.current)showToast('Could not update the project on this device.', 'err');
  }

  async function switchBoard(nextBoard: BoardKey) {
    if (nextBoard === board || !await syncPlayback()) return;
    clearStageGestures();
    setSelectedId(null);
    setActiveMediaId(null);
    if (!saveBoard(board, itemsRef.current, projectId) || !saveWorkspaceData('sb:canvas:'+board,
      JSON.stringify({version:2,...canvasByBoardRef.current[board]}))) {
      showToast('Could not save this board on this device. Your changes are still open.', 'err');
      return;
    }
    if (transientCamera.current) setCam(transientCamera.current.saved);
    transientCamera.current = null;
    styleReveal.current = null;
    setStyleDetail(null);
    ++boardSelectionEpochRef.current;
    boardRef.current = nextBoard;
    setCloudReview(null);
    const localItems = loadBoard(nextBoard, projectId, workspaceDisk);
    itemsRef.current = localItems;
    setItemsBoard(nextBoard);
    setItems(localItems);
    historyRef.current = [];
    redoRef.current = [];
    setBoard(nextBoard);
  }

  async function saveBoardOnDevice() {
    if (!await syncPlayback()) return;
    const targetBoard=boardRef.current;
    const ok=saveBoard(targetBoard,itemsRef.current,projectId) && saveWorkspaceData('sb:canvas:'+targetBoard,
      JSON.stringify({version:2,...canvasByBoardRef.current[targetBoard]}));
    showToast(ok ? 'Saved on this device.' : 'Not saved. Download a recovery backup before closing this tab.',ok?'ok':'err');
  }

  async function lockHostedEditor() {
    if (!await syncPlayback()) return;
    if(!hosted||!onHostedLock||hostedOperation.current||backupOperation.current)return;
    const target=boardRef.current;
    if(!saveBoard(target,itemsRef.current,projectId)||!saveWorkspaceData('sb:canvas:'+target,
      JSON.stringify({version:2,...canvasByBoardRef.current[target]}))){
      showToast('Cannot safely lock yet. Prepare a recovery backup before leaving this tab.', 'err');
      return;
    }
    onHostedLock();
  }

  async function saveHostedWorkspace() {
    if (!await syncPlayback()) return;
    if(!hosted||!hostedDraft||hostedOperation.current)return;
    hostedOperation.current=true;setHostedBusy(true);
    const target=boardRef.current,sampling=itemsRef.current;
    try{
      if(!hostedDraft.isCurrent())throw new HostedRequestError('local_draft_conflict',409);
      const canvases=canvasByBoardRef.current;
      const localCanvas=canvases[target];
      if(!saveBoard(target,sampling,projectId)||!saveWorkspaceData('sb:canvas:'+target,JSON.stringify({version:2,...localCanvas})))
        throw new HostedRequestError('local_draft_unsaved',409);
      const baseRevision=hostedDraft.revision(), draftVersion=hostedDraft.version();
      const boards={} as HostedWorkspace['boards'];
      for(const key of HOSTED_BOARDS){
        const size=canvases[key];
        // Do not use the editor's forgiving empty-on-corruption loader for a cloud replacement.
        const stored=localStorage.getItem(projectStorageKey(projectId,'styleboard:'+key));
        const items=key===target?sampling:parseSavedBackupBoard(stored) as SBItem[];
        const bounds=containingCanvas(key,size,items);
        if(!bounds)throw new HostedRequestError('invalid_canvas',400);
        boards[key]={width:bounds.w,height:bounds.h,items:items.map(item=>{
          const staged=uploadCache.current.get(item.url);
          return staged?{...item,url:'',mediaKey:staged}:{...item};
        })};
      }
      const output=await buildHostedSave(boards,id=>idbGetBlob(id,mediaScope),(blob,frame)=>{
        if(!workspaceLive.current||!hostedDraft.isCurrent())throw new HostedRequestError('local_draft_conflict',409);
        return hostedUpload(hosted,blob,frame);
      },uploadCache.current,hostedDraft.latest());
      for(const key of HOSTED_BOARDS)for(let i=0;i<output[key].items.length;i++){
        const original=boards[key].items[i], saved=output[key].items[i];
        if(original.url.startsWith('idb://')&&saved.mediaKey)uploadCache.current.set(original.url,saved.mediaKey);
      }
      if(!workspaceLive.current)return;
      if(!hostedDraft.isCurrent())throw new HostedRequestError('local_draft_conflict',409);
      const {workspace}=await hostedRequest<{workspace:HostedWorkspace}>('save',
        {baseRevision,boards:output},undefined,hosted.workspace.workspaceId);
      if(!workspaceLive.current)return;
      if(!hostedSaveAcknowledged(workspace,hosted.workspace.workspaceId,baseRevision,output))
        throw new HostedRequestError('uncertain_save',503);
      const unchanged=boardRef.current===target&&itemsRef.current===sampling
        &&canvasByBoardRef.current===canvases&&hostedDraft.version()===draftVersion;
      const revisionSaved=hostedDraft.setRevision(workspace.revision,unchanged,workspace);
      void onHostedRefresh?.().catch(()=>undefined);
      showToast(!revisionSaved?'Saved to cloud. The browser could not update the local draft revision. Download a recovery backup.'
        :unchanged?'Saved to the cloud workspace.':'Saved the earlier snapshot. Later edits still need to be saved.',revisionSaved?'ok':'err');
    }catch(error){
      const code=error instanceof HostedRequestError?error.code:'unavailable';
      showToast(code==='stale_revision'?'Cloud changed since this draft. No cloud overwrite. Your draft is still here.'
        :code==='local_draft_conflict'?'Another tab changed this draft, or it could not be read. No cloud overwrite. Back up your open edits before closing this tab.'
        :code==='local_draft_unsaved'?'This browser could not keep a local recovery copy. No cloud save was sent.'
        :code==='timeout'||code==='uncertain_save'?'No confirmation arrived. Your draft is still on this device. Reopen Projects to check before retrying.'
        :code==='unauthorized'?'Cloud session expired. Your draft is still here. Reopen the project to sign in.'
        :'Cloud save was not confirmed. Your draft is still on this device.', 'err');
    }finally{hostedOperation.current=false;setHostedBusy(false);}
  }

  async function publishHostedReview() {
    const prompt=workspaceSharePrompt;
    if(!hosted||!prompt||hostedOperation.current)return;
    hostedOperation.current=true;setHostedBusy(true);
    try{
      const result=await hostedRequest<HostedReviewRecord>('publish-review',
        {revision:prompt.revision,includePrivateMedia:hostedSharePrivate},undefined,prompt.id);
      const url=makeHostedReviewUrl(location.href,result.readKey);
      setWorkspaceSharePrompt(null);
      setWorkspaceReviewUrl(url);
      const expires=Date.parse(result.expiresAt);
      if(Number.isFinite(expires))onHostedShareChanged?.(prompt.id,expires);
      void onHostedRefresh?.().catch(()=>undefined);
    }catch{showToast('Could not create a review link. The saved workspace may have changed. Try again from Projects.', 'err');}
    finally{hostedOperation.current=false;setHostedBusy(false);}
  }
  const saveLabel = hosted?'Save workspace to cloud':'Save board on this device';
  const saveExplicit = hosted?()=>void saveHostedWorkspace():saveBoardOnDevice;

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
    const liveTarget = itemsRef.current.find(item => item.id === id);
    if (!workspaceLive.current || boardRef.current !== targetBoard || !liveTarget || liveTarget.approved ||
      liveTarget.url !== target.url || liveTarget.mediaKey !== target.mediaKey || liveTarget.version !== target.version) return;
    onActiveMediaChange(id, false);
    setItemsUndo(items => {
      const next = items.filter(item => item.id !== id);
      return board === 'moodboard' ? reflowMoodboard(next, W, H, moodShuffleIntensity) ?? next
        : styleboardMasonry(next, W, H, GUTTER) ?? next;
    });
  });
  const swapTiles = useTileHandler((sourceId: string, targetId: string) => {
    setItemsUndo(items => {
      const source = items.find(item => item.id === sourceId);
      const target = items.find(item => item.id === targetId);
      if (!source || !target || source === target) return items;
      if (board === 'styleboard') {
        const swapped = items.map(card => card === source ? target : card === target ? source : card);
        return styleboardMasonry(swapped, W, H, GUTTER) ?? items;
      }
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
    if (compactEditor || !stage || event.button !== 0 || !event.isPrimary || modifiersRef.current.space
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
    if (compactEditor || !stage || event.button !== 0 || !event.isPrimary
      || (!fromButton && (modifiersRef.current.space || event.ctrlKey)) || editGestureRef.current || touchPointersRef.current.size) return;
    event.preventDefault();
    event.stopPropagation();
    stage.setPointerCapture(event.pointerId);
    setSelectedId(id);
    editGestureRef.current = { kind: 'swap', pointer: event.pointerId, id, fromButton, onMode, dragging: false,
      start: stagePoint(event.clientX, event.clientY, stage.getBoundingClientRect()) };
  });

  const toggleStyleDetail = useTileHandler((id: string | null, keyboard = false) => {
    setSelectedId(id);
    if (id && id !== styleDetail && chromeFrame) {
      const {tx,scale} = cameraRef.current.styleboard;
      const unit = scale * GRID;
      const tile = containerRef.current?.querySelector('.sb-tile[data-tile-id="' + CSS.escape(id) + '"]');
      const poster = tile?.querySelector<HTMLImageElement>('img.sb-playback-poster');
      const source = filteredItems.find(card => card.id === id);
      const posterAspect = source && effectiveMediaKind(source) === 'site' && source.playback?.frame && !tile?.querySelector('iframe')
        ? poster?.naturalWidth && poster.naturalHeight ? poster.naturalWidth / poster.naturalHeight : 4 / 3
        : undefined;
      styleDetailView.current = {left:(chromeFrame.x + 16 - tx) / unit,
        right:(chromeFrame.x + chromeFrame.width - 16 - tx) / unit,posterAspect};
    }
    setStyleDetail(current => current === id ? null : id);
    // A changed camera and bounds can briefly empty the viewport index. Restore
    // Enter only after the new geometry mounts, never steal focus from a control.
    if (keyboard && id) requestAnimationFrame(() => {
      const stage = containerRef.current;
      if (!stage || boardRef.current !== 'styleboard' ||
          (document.activeElement !== stage && document.activeElement !== document.body)) return;
      stage.querySelector<HTMLElement>('.sb-tile[data-tile-id="' + CSS.escape(id) + '"]')?.focus({preventScroll:true});
    });
  });

  function selectStageTile(point: StagePoint) {
    const id = pickTileAt(point)?.id ?? null;
    if (board === 'styleboard') toggleStyleDetail(id);
    else setSelectedId(id);
  }

  function onStagePointerDownCapture(event: React.PointerEvent<HTMLDivElement>) {
    if (mouseGestureRef.current || editGestureRef.current || !wantsStagePan(event, modifiersRef.current.space || modifiersRef.current.commentSpace)) return;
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
    <div className="sb-app select-none" data-theme="dark"
      data-sb-tablet={tablet || undefined}
      style={chromeFrame ? { '--sb-tags-top': String(baseFrame!.y) + 'px', '--sb-frame-top': `${chromeFrame.y}px`,
        '--sb-frame-bottom-edge': `${chromeFrame.y + chromeFrame.height}px`,
        '--sb-autoplay-strip-reserve': `${stripSpace}px`, '--sb-bottom-dock-start': `${chromeFrame.dockStart}px` } as React.CSSProperties : undefined}>
      <div className="sb-editor-chrome">
        <div ref={mobileTopChromeRef} className="sb-mobile-board-controls sb-mobile-board-top"
          role="toolbar" aria-label="Board controls">
          {moodComments.launcher}
          {commentsAllowed && board==='styleboard' &&
            <WorkspaceComments key={board} mode={hosted ? 'owner' : 'local'} board={board}
              request={draft => hosted
                ? hostedRequest('comments', draft, undefined, hosted.workspace.workspaceId)
                : localWorkspaceComments(localStorage, projectId, draft, navigator.locks)} />}
          {compactEditor && <CompactBoardControls value={board} onValueChange={switchBoard}
            resetIcon={<StyleboardIcon name="reset"/>} resetLabel="Reset artboard view" onReset={resetView} />}
        </div>
        <div ref={mobileBottomChromeRef} className="sb-mobile-board-controls sb-mobile-board-bottom"
          role="group" aria-label="Save board">
          {compactEditor && <CompactButton className="sb-mobile-board-save" disabled={hostedBusy}
            aria-label={saveLabel} onClick={saveExplicit} tint="var(--lg-on)">Save</CompactButton>}
        </div>
        <Button className="sb-toolbar-material sb-shell-corner sb-shell-corner-left" ref={projectsButtonRef}
          icon={<Folder size={17} strokeWidth={1.5} aria-hidden="true" />}
          aria-label="Projects" aria-controls="sb-projects-panel" aria-expanded={projectsOpen}
          data-tooltip="Projects" onClick={() => onProjectsOpen(!projectsOpen)}
          onKeyDown={event => {
            if(!projectsOpen||event.key!=='Escape')return;
            event.preventDefault();event.stopPropagation();onProjectsOpen(false);
          }} />
        {projectsOpen && <ProjectPanel catalog={catalog} onCommand={command => void projectCommand(command)}
          canCommand={canProjectCommand} workspaceSharing={hosted?hostedSharing:undefined}
          onClose={() => { onProjectsOpen(false); projectsButtonRef.current?.focus(); }} />}
        <Button className="sb-toolbar-material sb-shell-corner sb-shell-corner-right"
          icon={<StyleboardIcon name="settings" />} aria-label="Settings" aria-haspopup="dialog" aria-expanded={settingsOpen}
          data-tooltip="Settings" onClick={() => setSettingsOpen(true)} />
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
        {tagToolbar}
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
            <input ref={mediaFileInputRef} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,image/heic,image/heif,video/mp4,video/webm,video/ogg,video/quicktime" hidden onChange={event => {
              const input = event.currentTarget, files = Array.from(input.files ?? []);
              input.value = '';
              void addBoardEntries(files);
            }} />
          </div>,
          [{ label: 'Paste link from clipboard', icon: <StyleboardIcon name="link" />, onSelect: pasteLinkFromClipboard }],
          board === 'moodboard'
            ? [{ label: heavyBusy ? 'Shuffling…' : 'Shuffle', icon: <span className="sb-shuffle-button-label"><StyleboardIcon name="shuffle" />{heavyBusy ? 'Shuffling…' : 'Shuffle'}</span>, disabled: heavyBusy || heavyCooldown, onSelect: shuffleFill }]
            : null,
          board === 'moodboard' && <Glass className="sb-intensity-control" data-sb-field="" role="group" aria-label="Shuffle intensity">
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
          <Button className="sb-glisse-save" disabled={hostedBusy} aria-label={saveLabel} data-tooltip={saveLabel} onClick={saveExplicit} tint="#30d158">Save</Button>,
        ]}
      />

      </Glass>
        </div>
      </div>

      {moodComments.notice && <div className="sb-moodboard-comment-status">{moodComments.notice}</div>}
      {moodComments.dialog}
      {showAutoplayNotice && <div className="sb-autoplay-strip" data-autoplay-off={autoplayPolicy.disabled || undefined}
        data-beside-dock={noticeBesideDock || undefined}>
        <span role="status">{autoplayPolicy.disabled ? 'Autoplay off' : 'High load'}</span>
        <button type="button" className="sb-autoplay-link" onClick={() => {
          const disable = !autoplayPolicy.disabled;
          if (!autoplayPolicy.disableAll(disable)) showToast(disable
            ? 'Autoplay turned off for this tab only.' : 'Autoplay enabled for this tab only.', 'err');
        }}>{autoplayPolicy.disabled ? 'Enable Autoplay' : 'Turn off all Autoplay'}</button>
      </div>}

      {/* Keep the tablet artboard unmarked: actual Glisse controls use
          their local material without sampling the whole viewport. */}
      <div
        ref={containerRef}
        className="sb-canvas-viewport"
        data-glisse-backdrop={tablet ? undefined : ''}
        data-resize-active={resizeDraft?.board === board && resizeDraft.base === items ? '' : undefined}
        tabIndex={0}
        role="region"
        aria-label="Artboard viewport"
        onDragStartCapture={event => event.dataTransfer.setData(INTERNAL_BOARD_DRAG, '1')}
        onDragEnter={handleBoardDrop}
        onDragOver={handleBoardDrop}
        onDrop={handleBoardDrop}
        onDragLeave={event => {
          if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)))
            event.currentTarget.removeAttribute('data-drop-active');
        }}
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
          <ReactiveDots viewportRef={containerRef} tx={tx} ty={ty} />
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
              const isSelected = selectedId === it.id;
              const confirmedCard=confirmedCards.get(it.id);
              const mediaKey=it.mediaKey??uploadCache.current.get(it.url);
              const commentVersion=confirmedCard?.kind===it.kind &&
                (mediaKey ? confirmedCard.mediaKey===mediaKey : !confirmedCard.mediaKey && confirmedCard.url===it.url)
                  ? confirmedCard.version : undefined;
              const screenTile = chromeFrame && (compactEditor || isSelected || effectiveMediaKind(it) !== 'image')
                ? { ...worldToScreen(itemWorldRect(it), cam), width: width * scale, height: height * scale }
                : null;
              const clippedPlayback = !!(screenTile && controlFrame && effectiveMediaKind(it) !== 'image' &&
                (screenTile.x < controlFrame.x || screenTile.y < controlFrame.y ||
                 screenTile.x + screenTile.width > controlFrame.x + controlFrame.width ||
                 screenTile.y + screenTile.height > controlFrame.y + controlFrame.height));
              const approval = compactEditor && screenTile && controlFrame
                ? placeCompactApproval(screenTile, controlFrame, board === 'styleboard' ? scale : 0)
                : null;
              return <Tile
                key={it.id}
                item={it}
                mediaScope={mediaScope}
                playbackSession={playbackSession}
                displayWidth={width}
                displayHeight={height}
                commentLayer={moodComments.cardLayer({...it,version:hosted?commentVersion:undefined},true)}
                spaceHeld={spaceHeld}
                ctrlHeld={ctrlHeld}
                isMoodboard={board === 'moodboard'}
                onDelete={deleteTile}
                onApprove={approveTile}
                onMediaView={updateMediaView}
                selected={isSelected}
                swapTarget={!compactEditor && swapTargetId === it.id}
                compactEditor={compactEditor}
                inlineApproval={approval?.inline === true}
                approvalX={approval?.anchor?.x}
                approvalY={approval?.anchor?.y}
                compactHud={!tileHudFits(width * scale, height * scale, board === 'styleboard' ? scale : 0,
                  effectiveMediaKind(it) === 'site') || clippedPlayback}
                videoScale={effectiveMediaKind(it) === 'video' ? scale : undefined}
                canResize={!detailId && !tagMatches && Math.min(width, height) * scale >= TILE_RESIZE_MIN_SIDE}
                compactHudAnchor={!compactEditor && isSelected && screenTile && controlFrame
                  ? placeCompactTileControls(screenTile, controlFrame, effectiveMediaKind(it)) : undefined}
                compactHudHostRef={compactHudHostRef}
                notify={notifyTileAction}
                autoplayAllowed={autoplayTileIds.has(it.id)}
                mediaAllowed={mediaTileIds.has(it.id)}
                localPreviewPool={localPreviewPool}
                mediaActive={activeMediaId === it.id}
                onActiveMediaChange={onActiveMediaChange}
                onSelect={setSelectedId}
                onInspect={board === 'styleboard' ? toggleStyleDetail : undefined}
                expanded={detailId === it.id}
                scrollableDetail={detailId === it.id && detailScrollable}
                onStartSwap={beginTileSwap}
                onStartResize={beginTileResize}
              />;
            })}
          </div>
        </div>

        {/* Keep empty-state help centered in the visible viewport, independent of board zoom. */}
        {items.length === 0 && (
          <div className="sb-board-empty-overlay pointer-events-none absolute inset-0 grid place-items-center">
            <div className="sb-empty">
              <strong className="sb-empty-title sb-empty-keyboard">Drop or paste an image, video or link</strong>
              <strong className="sb-empty-title sb-empty-touch">This board is empty.</strong>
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

      {cloudReview?.board === board && (
        <Glass variant="regular" className="sb-conflict-banner" role="status">
          <div><strong>Legacy cloud review</strong><p>{cloudReview.items.length} cloud cards. Nothing has been applied locally.</p></div>
          <div className="sb-conflict-actions">
            <Button size="sm" disabled={cloudBusy || savingBoard} onClick={() => void downloadPreviousCloud()}>Download previous version</Button>
            <Button size="sm" disabled={!cloudReview.backupOffered || savingBoard || cloudBusy} onClick={() => void explicitCloudSave(board)}>Replace cloud board</Button>
            <Button size="sm" disabled={savingBoard} onClick={() => setCloudReview(null)}>Close review</Button>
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
        size="md" className="sb-site-dialog sb-settings-window" data-glisse-refraction="off">
        <Modal.Header>
          <Modal.Title ref={focusSettingsTitle} className="sb-settings-title" tabIndex={-1}>Settings</Modal.Title>
          <Modal.Close data-side="far" data-tooltip="Close" />
        </Modal.Header>
        <Modal.Body>
          <WorkspaceSettingsContent role={settingsRole}
            lock={onHostedLock?{onLock:lockHostedEditor,busy:hostedBusy||backupBusy}:undefined}
            design={{status:designStatus,checking:designChecking,busy:settingsBusy,
              onConnect:()=>void changeOpenRouterConnection(true),onDisconnect:()=>void changeOpenRouterConnection(false)}}
            backup={{busy:backupBusy,onPrepare:()=>void prepareLocalBackup(),
              onRestore:!hosted?()=>backupPicker.current?.click():undefined,ready:readyBackup,
              fileInput:!hosted?<input ref={backupPicker} type="file" accept=".styleboard.zip,.zip,application/zip" hidden onChange={event=>{
                const input=event.currentTarget,file=input.files?.[0];input.value='';
                if(file)void importLocalBackup(file);
              }} />:undefined}}
            legacy={legacyWorkspace?<section className="sb-workspace-settings-section" aria-label="Legacy demo cloud">
              <h2>Legacy demo cloud</h2>
              <p>Opt-in administrator access to one shared demo pair, not separate private cloud projects.</p>
              <div className="sb-workspace-settings-actions">
                {cloudEnabled ? <>
                  <Button size="sm" disabled={cloudBusy || savingBoard} onClick={() => void reviewLegacyCloud()}>Review current cloud board</Button>
                  <Button size="sm" disabled={cloudBusy || savingBoard} onClick={disconnectLegacyCloud}>Disconnect</Button>
                  <Button size="sm" disabled={cloudBusy || savingBoard} onClick={() => { setSettingsOpen(false); setSetupGuideOpen(true); }}>Connection details</Button>
                </> : <Button size="sm" disabled={cloudBusy} onClick={() => void connectLegacyCloud()}>Connect legacy cloud</Button>}
              </div>
            </section>:undefined}/>
        </Modal.Body>
        <Modal.Footer><Modal.Close>Done</Modal.Close></Modal.Footer>
      </Modal>}
      {workspaceSharePrompt&&<Modal open dismissible={!hostedBusy} size="md"
        className="sb-site-dialog" data-glisse-refraction="off"
        onOpenChange={visible=>{if(!visible&&!hostedBusy)setWorkspaceSharePrompt(null);}}
        footer={<><Button disabled={hostedBusy} onClick={()=>setWorkspaceSharePrompt(null)}>Cancel</Button>
          <Button variant="filled" disabled={hostedBusy} onClick={()=>void publishHostedReview()}>Create Review link</Button></>}>
        <Modal.Header>
          <Modal.Title>{'Share '+workspaceSharePrompt.name}</Modal.Title>
          <Modal.Close data-side="far" data-tooltip="Close" disabled={hostedBusy} />
        </Modal.Header>
        <p className="sb-dialog-detail">Anyone with the key can review the saved Moodboard and Styleboard in this workspace, approve references and post comments, including point comments on Moodboard cards. New comments will be visible to everyone with this link. Earlier discussions, unsaved changes and other workspaces stay private.</p>
        <label className="sb-share-review-option"><Checkbox checked={hostedSharePrivate}
          disabled={hostedBusy} onCheckedChange={setHostedSharePrivate}/> Include private originals</label>
      </Modal>}
      {workspaceReviewUrl&&<Modal open title="Workspace Review link" size="md" className="sb-site-dialog" data-glisse-refraction="off"
        onOpenChange={visible=>{if(!visible)setWorkspaceReviewUrl('');}}
        footer={<><Button onClick={()=>setWorkspaceReviewUrl('')}>Done</Button>
          <Button variant="filled" onClick={()=>{void navigator.clipboard.writeText(workspaceReviewUrl).then(
            ()=>showToast('Review link copied.', 'ok'),()=>showToast('Select the link to copy it manually.', 'err'));}}>Copy link</Button></>}>
        <Input value={workspaceReviewUrl} readOnly aria-label="Workspace Review link"/>
      </Modal>}
      {setupGuideOpen && cloudPass && <BoardStorageDialog open password={cloudPass} onClose={() => setSetupGuideOpen(false)} />}

      {(heavyBusy || toast || currentSaveProblem || readyBackup || items.length >= BOARD_CARD_LIMIT) && (
        <div className="sb-feedback-layer">
          {currentSaveProblem && <Glass variant="regular" className="sb-progress-card sb-save-problem" role="alert">
            <strong>{currentSaveProblem==='conflict' ? 'This board was saved in another tab.' : 'Changes could not be saved on this device.'}</strong>
            <p>Your current edits are still open. Download a recovery backup before closing or reloading.</p>
            <div className="sb-backup-settings-actions">
              <Button size="sm" disabled={backupBusy} onClick={() => void prepareLocalBackup(true)}>Prepare recovery backup</Button>
              {currentSaveProblem!=='conflict' && <Button size="sm" onClick={saveBoardOnDevice}>Retry save</Button>}
            </div>
          </Glass>}
          {readyBackup && !settingsOpen && <a className="sb-backup-ready lg-glass lg-button" data-size="sm" data-variant="glass"
            href={readyBackup.href} download={readyBackup.filename} onClick={readyBackup.onDownload}>Download prepared ZIP</a>}
          {items.length >= BOARD_CARD_LIMIT && <Glass variant="regular" className="sb-progress-card sb-board-cap" role="status">
            {items.length} cards · limit {BOARD_CARD_LIMIT}. Delete cards before adding more.
          </Glass>}
          {heavyBusy && (
          <Glass variant="regular" className="sb-progress-card" role="status">
            <span className="sb-progress-label">Shuffling your board</span>
            <Progress aria-label="Shuffling board" />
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


// CSS hides all but Approve on compact displays. Skip the hidden controls
// when moving keyboard focus between a small tile and its portal.
function visibleHudButtons(parent: HTMLElement) {
  return Array.from(parent.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button => button.getClientRects().length > 0);
}

const Tile = React.memo(function Tile({
  item, mediaScope, playbackSession, displayWidth, displayHeight, onDelete, onApprove, onMediaView, spaceHeld, ctrlHeld, isMoodboard,
  selected, swapTarget, compactEditor, inlineApproval, approvalX, approvalY, onInspect, expanded, scrollableDetail,
  compactHud: detachedHud, videoScale, canResize, compactHudAnchor, compactHudHostRef, notify,
  mediaAllowed, autoplayAllowed, localPreviewPool, mediaActive, onActiveMediaChange, onSelect, onStartResize, onStartSwap, commentLayer
}: {
  item: SBItem; mediaScope?:string; playbackSession:PlaybackSession; commentLayer?:React.ReactNode;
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
  compactEditor: boolean;
  inlineApproval: boolean;
  approvalX?: number;
  approvalY?: number;
  compactHud: boolean;
  videoScale?: number;
  canResize: boolean;
  compactHudAnchor?: StageFrame;
  compactHudHostRef: React.RefObject<HTMLDivElement | null>;
  notify: (text: string, kind: 'ok' | 'err') => void;
  mediaAllowed: boolean;
  autoplayAllowed: boolean;
  localPreviewPool: LocalMediaPreviewPool;
  mediaActive: boolean;
  onActiveMediaChange: (id: string, active: boolean) => void;
  onSelect: (id: string) => void;
  onInspect?: (id: string, keyboard?: boolean) => void;
  expanded?: boolean;
  scrollableDetail?: boolean;
  onStartResize: (event: React.PointerEvent<HTMLElement>, id: string, horizontal?: 'left' | 'right', vertical?: 'up' | 'down') => void;
  onStartSwap: (event: React.PointerEvent<HTMLElement>, id: string, fromButton: boolean, onMode: (moving: boolean) => void) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const inspectionPress = useRef<StagePoint | null>(null);
  const [mediaDraft, setMediaDraft] = useState<SBItem['mediaView']>();
  const mediaDrag = useRef<{ pointer: number; x: number; y: number; view: NonNullable<SBItem['mediaView']>; next?: NonNullable<SBItem['mediaView']> } | null>(null);
  const view = mediaDraft ?? item.mediaView ?? { zoom: 100, x: 0, y: 0 };
  const mediaZoom = view.zoom;
  const setMediaZoom = (change: (zoom: number) => number) => onMediaView(item.id, { ...view, zoom: change(mediaZoom) });
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const kind = effectiveMediaKind(item);
  const mediaTransform = { transform: `translate(${view.x}%, ${view.y}%) scale(${mediaZoom / 100})` };
  const [hovered, setHovered] = useState(false);
  const iframeActive = kind === 'site' && mediaActive;
  const [idbSource, setIdbSource] = useState<{ url: string; pool: LocalMediaPreviewPool; src: string | null } | null>(null);
  const localLease = useRef<MediaPreviewLease | null>(null);
  const localMedia = kind !== 'site' && isIdbUrl(item.url);
  const currentIdbSource = idbSource?.url === item.url && idbSource.pool === localPreviewPool ? idbSource : null;
  const resolvedSrc = localMedia ? currentIdbSource?.src ?? null : item.url;
  const mediaUnavailable = item.url===UNAVAILABLE_PROJECT_MEDIA || (localMedia && currentIdbSource?.src === null);
  const imageUnavailable = mediaUnavailable || imageFailed;
  const externalHref = boardExternalUrl(item.url);
  const mediaFallback = ((kind === 'site' && selected && !iframeActive) || imageFailed || videoFailed) && externalHref;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const iframeScrollCleanupRef = useRef<(() => void) | null>(null);

  const [dragMode, setDragMode] = useState<'move' | 'pan' | null>(null);
  const moveMode = selected && dragMode === 'move' && !compactEditor;
  const panMode = selected && dragMode === 'pan' && !compactEditor;
  useEffect(() => {
    if (!selected || compactEditor) setDragMode(null);
    if (compactEditor && mediaDrag.current) {
      mediaDrag.current = null;
      setMediaDraft(undefined);
    }
  }, [selected, compactEditor]);

  // A native transport button can keep Space entirely inside the browser's shadow UI.
  // An inner control makes the host active without matching :focus. Keep ordinary video focus intact.
  function releaseVideoControl(event: React.SyntheticEvent<HTMLVideoElement>) {
    const video = event.currentTarget;
    if (document.activeElement === video && !video.matches(':focus') && !document.fullscreenElement) {
      rootRef.current?.focus({ preventScroll: true });
    }
  }

  function startTileSwap(event: React.PointerEvent<HTMLElement>, fromButton: boolean) {
    onStartSwap(event, item.id, fromButton, moving => {
      setDragMode(mode => moving ? 'move' : mode === 'move' ? null : 'move');
    });
  }

  const pendingLinkCopy = useRef<string | null>(null);
  const compactControlsRef = useRef<HTMLDivElement | null>(null);
  const previewControlsRef = useRef<HTMLDivElement | null>(null);
  async function copyMedia() {
    const url = item.url;
    if(url===UNAVAILABLE_PROJECT_MEDIA){notify('The original is unavailable in this restored project.', 'err');return;}
    if (pendingLinkCopy.current === url) {
      pendingLinkCopy.current = null;
      const result = await copyTileLink(url);
      if (result === 'url') notify('Link copied', 'ok');
      else notify('Could not copy the link.', 'err');
      return;
    }
    const result = await copyTileMedia({
      kind, url, resolveLocalBlob: isIdbUrl(url) ? () => idbGetBlob(idFromIdbUrl(url),mediaScope) : undefined,
    });
    if (result === 'media') notify('Media copied', 'ok');
    else if (result === 'url') notify('Link copied', 'ok');
    else if (result === 'url-retry') {
      pendingLinkCopy.current = url;
      notify('Could not copy the media. Use Copy again to copy its link.', 'err');
    } else notify('Could not copy this media.', 'err');
  }

  const playback = useTilePlayback({
    session:playbackSession, card:item, kind, pool:localPreviewPool, root:rootRef, compact:compactEditor,
    allowed:mediaAllowed && !mediaUnavailable, autoplayAllowed, active:mediaActive, source:resolvedSrc,
    failed:videoFailed, markFailed:setVideoFailed, setActive:onActiveMediaChange, notify,
    siteFrame:iframeRef, siteLoaded:loaded,
  });
  const { poster, siteLive, autoRunning } = playback;
  const frameSrc = siteLive && externalHref ? siteFrameUrl(item.url,autoRunning) : undefined;
  const posterImage = poster && <img className={`sb-playback-poster w-full h-full bg-black ${kind === 'video' || expanded ? 'object-contain' : 'object-cover'}`}
    src={poster} alt="" draggable={false} loading="lazy" decoding="async" style={mediaTransform} />;
  useLayoutEffect(() => {
    if (kind === 'site') setLoaded(false);
    return () => {
      iframeScrollCleanupRef.current?.();
      iframeScrollCleanupRef.current = null;
    };
  },[frameSrc, kind]);

  useLayoutEffect(() => {
    setLoaded(false);
    setVideoPlaying(false);
    setVideoFailed(false);
    setImageFailed(false);
  }, [item.url, kind, mediaAllowed]);

  useEffect(() => {
    setIdbSource(null);
    if (!mediaAllowed || !localMedia) return;
    const estimate = idleImagePreviewCost(kind, item.natW, item.natH);
    const lease = localPreviewPool.retain(idFromIdbUrl(item.url), estimate);
    localLease.current = lease;
    void lease.source.then(src => {
      if (localLease.current === lease) setIdbSource({ url: item.url, pool: localPreviewPool, src });
    });
    return () => {
      localLease.current = null;
      lease.release();
    };
  }, [item.url, item.natW, item.natH, kind, localMedia, mediaAllowed, localPreviewPool]);
  useEffect(() => {
    if (selected) localLease.current?.prioritize();
  }, [selected, item.url, item.natW, item.natH, kind, localMedia, mediaAllowed, localPreviewPool]);

  // деактивация при клике вне и по Esc
  useEffect(() => {
    if (!iframeActive) return;
    const deactivate = () => {
      const flush = playback.flushCapture.current;
      if (flush) void flush().finally(() => onActiveMediaChange(item.id,false));
      else onActiveMediaChange(item.id,false);
    };
    const offClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!rootRef.current?.contains(target) && !compactControlsRef.current?.contains(target)
        && !previewControlsRef.current?.contains(target)) deactivate();
    };
    const offEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") deactivate();
    };
    window.addEventListener("mousedown", offClick, true);
    window.addEventListener("keydown", offEsc);
    return () => {
      window.removeEventListener("mousedown", offClick, true);
      window.removeEventListener("keydown", offEsc);
    };
  }, [iframeActive, item.id, onActiveMediaChange, playback.flushCapture]);

  const left = item.gx * GRID;
  const top = item.gy * GRID;
  const width = displayWidth;
  const height = displayHeight;
  const border = isMoodboard ? 0 : 2;
  const videoHud = videoScale && !compactEditor && mediaAllowed && resolvedSrc && !mediaUnavailable && !videoFailed
    ? videoHudGeometry(width - border, height - border, videoScale, view, TILE_HUD_INSET, TILE_HUD_BUTTON)
    : null;
  const compactHud = detachedHud || !!videoHud?.compact;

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
      if (compactEditor || !selected || event.button !== 0 || spaceHeld || ctrlHeld || mediaDrag.current) return;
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
      if (!compactEditor && session.next && (session.next.x !== session.view.x || session.next.y !== session.view.y)) onMediaView(item.id, session.next);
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

  const approvalProps = { className:'sb-tile-hud-button sb-tile-approve', tint:'#30d158',
    icon:<StyleboardIcon name="check" />, 'aria-label':item.approved ? 'Unapprove item' : 'Approve item',
    'aria-pressed':item.approved, 'data-tooltip':item.approved ? 'Unapprove' : 'Approve', onClick:()=>onApprove(item.id) };
  const approvalButton = compactEditor ? <CompactButton size="md" {...approvalProps} /> : <Button size="md" {...approvalProps} />;
  const approvalPortal = compactEditor && !inlineApproval && selected && approvalX !== undefined && approvalY !== undefined;
  const portalKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const buttons = visibleHudButtons(event.currentTarget);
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
  };
  // An external link can be the media itself, never an extra toolbar action on touch.
  const contentLink = compactEditor && externalHref ? <a className="sb-tile-content-link"
    href={externalHref} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
    onPointerDown={event => event.stopPropagation()}>Open original ↗</a> : null;

  const hudControls = ( <>
        <div className="sb-tile-hud sb-tile-hud-top-left" role="group" aria-label="Media zoom"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top left' }}>
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomOut" />} aria-label="Zoom out media" data-tooltip="Zoom out media" disabled={mediaZoom === 50} onClick={() => setMediaZoom(value => Math.max(50, value - 10))} />
          <Button className="sb-tile-hud-button" size="md" icon={<StyleboardIcon name="zoomIn" />} aria-label="Zoom in media" data-tooltip="Zoom in media" disabled={mediaZoom === 300} onClick={() => setMediaZoom(value => Math.min(300, value + 10))} />
        </div>
        <div className="sb-tile-hud sb-tile-hud-top-right" role="group" aria-label="Media settings"
          style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top right' }}>
          {kind !== 'image' && <PlaybackButtons playback={playback} videoPlaying={videoPlaying} isVideo={kind === 'video'}
            detachedVideo={compactHud && kind === 'video' && !!resolvedSrc && !videoFailed} />}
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
          {approvalButton}
          <Button className="sb-tile-hud-button sb-tile-delete" size="md" icon={<StyleboardIcon name="trash" />} tint="#ff453a" disabled={item.approved} aria-label="Delete item" data-tooltip={item.approved ? 'Unapprove before deleting' : 'Delete'} onClick={() => onDelete(item.id)} />
        </div>
      </> );

  return (
    <div
      ref={rootRef}
      onPointerEnter={event => setHovered(event.pointerType !== 'touch')}
      onPointerLeave={() => setHovered(false)}
      data-playback-kind={kind}
      data-recording={playback.capture !== 'idle' || undefined}
      data-selected={selected}
      data-expanded={expanded || undefined}
      data-scrollable-detail={scrollableDetail || undefined}
      data-tile-id={item.id}
      data-approved={item.approved ? "true" : undefined}
      data-swap-target={swapTarget ? '' : undefined}
      data-compact-hud={compactHud ? 'true' : undefined}
      tabIndex={0}
      aria-label={`${kind} tile`}
      onFocus={() => onSelect(item.id)}
      onPointerDownCapture={event => {
        inspectionPress.current = onInspect && event.pointerType !== 'touch' && event.button === 0 &&
          !moveMode && !panMode && !spaceHeld && !event.ctrlKey && !isStageControl(event.target) &&
          !(event.target as Element).closest('.sb-resize-handle,.sb-tile-hud,.sb-tile-swap-overlay')
          ? {x:event.clientX, y:event.clientY} : null;
        if (commentLayer && (event.target as Element).closest('.sb-card-comments')) return;
        if (event.pointerType !== 'touch' && event.button === 0 && !spaceHeld && !ctrlHeld) onSelect(item.id); }}
      onPointerUp={event => {
        const press = inspectionPress.current;
        inspectionPress.current = null;
        if (press && !isStageControl(event.target) &&
          Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) onInspect?.(item.id);
      }}
      onPointerCancel={() => { inspectionPress.current = null; }}
      aria-description={onInspect ? (expanded
        ? scrollableDetail ? 'Scroll, drag the board or use Page Up and Page Down to see all of the media. Press Enter or Escape to collapse.'
          : 'Press Enter or Escape to collapse.'
        : 'Press Enter to expand.')
        : kind === 'image' ? undefined
        : compactEditor ? 'Double tap for the preview action.' : 'Press P for the preview action.'}
      onDoubleClick={event => {
        if (moveMode || panMode || (event.target as Element).closest('.sb-tile-hud,a,button')) return;
        if (compactEditor && kind !== 'image') playback.preview();
        else if (kind === 'site') onActiveMediaChange(item.id,!iframeActive);
      }}
      onKeyDown={event => {
        if (onInspect && event.key === 'Enter' && !event.repeat && event.target === event.currentTarget &&
          !event.ctrlKey && !event.metaKey && !moveMode && !panMode) {
          event.preventDefault();
          onInspect(item.id, true);
          return;
        }
        if (kind !== 'image' && event.target === event.currentTarget && !event.ctrlKey && !event.metaKey &&
          (event.key === 'p' || (compactEditor && event.key === 'Enter'))) {
          event.preventDefault();
          playback.preview();
          return;
        }
        if (event.key === 'Tab' && !event.shiftKey && event.target === event.currentTarget && (approvalPortal || (!compactEditor && compactHud && selected))) {
          const first = compactControlsRef.current && visibleHudButtons(compactControlsRef.current)[0];
          if (first) { event.preventDefault(); first.focus({ preventScroll: true }); }
        }
        if (event.key === 'Enter' && event.target === event.currentTarget && kind === 'site' && !moveMode && !panMode) {
          event.preventDefault();
          onActiveMediaChange(item.id, !iframeActive);
        }
      }}
      style={{ left, top, width, height, '--sb-video-inset': videoHud?.bottom } as React.CSSProperties}
      className={
        "group absolute overflow-hidden " +
        (isMoodboard
          ? "sb-tile sb-tile-moodboard bg-black"
          : "sb-tile rounded-xl border border-neutral-800 bg-neutral-900 shadow-lg")
      }
    >
      {compactEditor
        ? inlineApproval
          ? <div className="sb-tile-hud sb-tile-hud-top-right sb-tile-approval-only"
              style={{ transform: 'scale(var(--tile-inverse-scale))', transformOrigin: 'top right' }}>
              {approvalButton}
            </div>
          : approvalPortal && compactHudHostRef.current && createPortal(
            <div className="sb-compact-tile-hud sb-tile-approval-portal" ref={compactControlsRef}
              style={{ left: approvalX, top: approvalY }} data-tile-id={item.id} onKeyDown={portalKeyDown}>
              <div className="sb-tile-hud sb-tile-approval-only">{approvalButton}</div>
            </div>, compactHudHostRef.current, item.id)
        : compactHud
        ? selected && compactHudAnchor && compactHudHostRef.current && createPortal(
          <div className="sb-compact-tile-hud" ref={compactControlsRef}
            style={{ left: compactHudAnchor.x, top: compactHudAnchor.y, width: compactHudAnchor.width,
              maxHeight: compactHudAnchor.height }}
            role="group" aria-label="Selected tile controls" data-tile-id={item.id}
            onKeyDown={portalKeyDown}>
            {hudControls}
          </div>, compactHudHostRef.current, item.id)
        : (selected || hovered) && hudControls }

      {kind !== 'image' && <>
        <input ref={playback.stillInput} hidden type="file" accept="image/jpeg,image/png,image/webp"
          aria-label={kind === 'video' ? 'Video preview image' : 'Site preview image'} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) playback.importStill(file);
          }} />
        {compactEditor && selected && compactHudHostRef.current && createPortal(
          <div ref={previewControlsRef} className="sb-compact-preview-actions" role="group"
            aria-label={kind === 'video' ? 'Video playback controls' : 'Site preview controls'}>
            <PlaybackButtons playback={playback} isVideo={kind === 'video'} compact />
          </div>, compactHudHostRef.current)}
      </>}
      <div className="w-full h-full relative">
        {!mediaAllowed ? posterImage || (
          <div className="sb-media-placeholder h-full w-full grid place-items-center overflow-hidden bg-neutral-900 px-2 text-center text-sm text-neutral-300">
            {kind === 'site' ? contentLink || 'Double-click or press Enter to open' : kind === 'video' ? 'Select to load video' : 'Select to load image'}
          </div>
        ) : <>
        {!loaded && (kind === 'image' || (kind === 'site' && siteLive && externalHref)) && !imageUnavailable && <Skeleton animate={selected || mediaActive} />}
        <div className={`sb-tile-media ${loaded || kind === 'video' || imageUnavailable || (kind === 'site' && (!siteLive || !externalHref)) ? "opacity-100" : "opacity-0"} transition-opacity duration-300 w-full h-full`}>
          {kind === "image" ? (
            imageUnavailable ? (
              <div className="sb-media-placeholder h-full w-full grid place-items-center bg-neutral-900 text-neutral-300">{contentLink || 'Image unavailable'}</div>
            ) : resolvedSrc && <img
              key={resolvedSrc}
              src={resolvedSrc}
              alt=""
              className={expanded ? 'w-full h-full object-contain bg-black' : 'w-full h-full object-cover bg-black'}
              style={mediaTransform}
              draggable={false}
              decoding="async"
              loading="lazy"
              onLoad={()=>setLoaded(true)}
              onError={()=>{ setImageFailed(true); setLoaded(true); }}
            />
          ) : kind === "video" ? (
            <div className="relative h-full w-full bg-black">
              {mediaUnavailable || videoFailed ? posterImage || <div className="sb-media-placeholder h-full grid place-items-center">{contentLink || 'Video unavailable'}</div>
                : resolvedSrc ? <video key={`${resolvedSrc}:${playback.previewVersion}`} ref={playback.video} crossOrigin="anonymous" src={resolvedSrc}
                poster={poster} controls playsInline preload="none" className="h-full w-full object-contain"
                style={{ ...mediaTransform, pointerEvents: spaceHeld ? 'none' : undefined }}
                onFocus={releaseVideoControl}
                onPlay={event => { releaseVideoControl(event); setVideoPlaying(true); if (!autoRunning) onActiveMediaChange(item.id, true); }}
                onPause={event => { releaseVideoControl(event); setVideoPlaying(false); onActiveMediaChange(item.id, false); }}
                onSeeked={releaseVideoControl}
                onEnded={() => onActiveMediaChange(item.id, false)}
              /> : posterImage}
            </div>
          ) : (
            <div className="absolute inset-x-0 top-[4px] bottom-[4px]">
              {frameSrc ? <iframe
                key={item.url}
                ref={iframeRef}
                src={frameSrc}
                allow={autoRunning && /^https:\/\/(www\.youtube-nocookie\.com|player\.vimeo\.com)\//.test(frameSrc) ? 'autoplay' : undefined}
                title={item.url}
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-forms allow-popups"
                loading="lazy"
                className="w-full h-full bg-black"
                style={{
                  ...mediaTransform, isolation:'isolate', transformStyle:'flat',
                  pointerEvents: (iframeActive && !moveMode && !panMode && !spaceHeld && !ctrlHeld && !matchMedia('(pointer: coarse)').matches) ? 'auto' : 'none'
                }}
                onLoad={() => {
                  setLoaded(true);
                  iframeScrollCleanupRef.current?.();
                  iframeScrollCleanupRef.current = iframeRef.current && attachSiteScroll(iframeRef.current, item.playback, position => {
                    void playbackSession.update(item,position);
                  });
                }}
              /> : posterImage || <div className="sb-media-placeholder h-full grid place-items-center px-2 text-center">
                {contentLink || (externalHref ? 'Double-click or press Enter to preview this site.' : 'Site link unavailable.')}
              </div>}
            </div>
          )}
        </div>
        </>}
      </div>

      {!compactEditor && mediaFallback && <a className="sb-tile-open-original" href={mediaFallback} target="_blank"
        rel="noopener noreferrer" referrerPolicy="no-referrer" onPointerDown={event => event.stopPropagation()}
        data-tooltip="Open original in a new tab">Open original ↗</a>}

      {panMode && !spaceHeld && !ctrlHeld && (
        <div className="sb-tile-swap-overlay" aria-hidden="true" {...mediaPanHandlers} />
      )}
      {moveMode && !spaceHeld && !ctrlHeld && (
        <div className="sb-tile-swap-overlay" aria-hidden="true" onPointerDown={event => startTileSwap(event, false)} />
      )}
      {selected && canResize && !moveMode && !panMode && !compactEditor && <>
        {resizeHandle('left')}{resizeHandle('right')}
        {resizeHandle(undefined, 'up')}{resizeHandle(undefined, 'down')}
        {resizeHandle('left', 'up')}{resizeHandle('right', 'up')}
        {resizeHandle('left', 'down')}{resizeHandle('right', 'down')}
      </>}
      {commentLayer}
    </div>
  );
});

function Skeleton({ animate }: { animate: boolean }) {
  return (
    <div className="sb-skeleton absolute inset-0 grid place-items-center" aria-hidden={!animate || undefined}>
      {animate && <Spinner size="lg" aria-label="Loading item" />}
    </div>
  );
}

function AuthoringApp({demo,notice}:{demo?:boolean;notice?:string}={}) {
  const [localStorage]=useState<WorkspaceStorage>(()=>demo?scopedStorage(window.localStorage,'demo'):window.localStorage);
  const mediaScope=demo?'demo':undefined;
  const [catalog, setCatalog] = useState(() => loadProjectCatalog(localStorage));
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [showNotice,setShowNotice]=useState(Boolean(notice));
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      const prefix=demo?'sb:hosted-v1:demo:':'';
      if(event.key!==null&&!event.key.startsWith(prefix))return;
      const eventKey=event.key?.slice(prefix.length);
      if (eventKey !== PROJECT_CATALOG_KEY && eventKey !== undefined && !eventKey.startsWith(PROJECT_TOMBSTONE_PREFIX)) return;
      const latest = loadProjectCatalog(localStorage);
      setCatalog(current => ({ ...latest, active: hasOpenWorkspace(latest, current.active)
        ? current.active : latest.active }));
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [demo,localStorage]);

  const onProjectAction = async (action: ProjectAction) => {
    try {
      const { catalog: latest } = await withProjectCatalogLock(demo?'demo':'local',
        ()=>recordProjectAction(localStorage,action),navigator.locks);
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
    {showNotice&&<div className="sb-hosted-banner" role="alert">{notice} <Button size="sm" onClick={()=>setShowNotice(false)}>Dismiss</Button></div>}
    {/* Prefix both sibling keys: workspace changes still reset each child,
        but a tooltip can never replace its editor in React's keyed child map. */}
    <AppInner key={'workspace:'+catalog.active} projectId={catalog.active} catalog={catalog} storage={localStorage}
      mediaScope={mediaScope} demo={demo}
      projectsOpen={projectsOpen} onProjectsOpen={setProjectsOpen} onProjectAction={onProjectAction}
      onBackupRestored={latest=>setCatalog(current=>({...latest,active:hasOpenWorkspace(latest,current.active)?current.active:latest.active}))} />
    <EditorTooltips key={'workspace-tooltips:'+catalog.active} />
  </>;
}

type HostedShellProps={entry:HostedEditorState;reply:HostedCatalogReply;projectsOpen:boolean;setProjectsOpen:(open:boolean)=>void;
  open:(id:string,beforeLeave:()=>boolean)=>Promise<void>;act:(command:HostedCatalogAction,beforeLeave:()=>boolean)=>Promise<void>;refresh:()=>Promise<void>;
  shareChanged:(id:string,expiresAt:number|null)=>void;lockProject:()=>void;volatile:VolatileHostedRecovery};
function HostedWorkspaceShell({entry,reply,projectsOpen,setProjectsOpen,open,act,refresh,shareChanged,lockProject,volatile}:HostedShellProps){
  const [draft]=useState(()=>{
    const unavailable=()=>{throw new Error('Browser storage unavailable');};
    let shared:WorkspaceStorage={getItem:unavailable,setItem:unavailable,removeItem:unavailable};
    let tab:WorkspaceStorage|null=null;
    try{shared=window.localStorage;tab=window.sessionStorage;}catch{}
    return makeHostedDraft(shared,entry,tab,volatile);
  });
  return <AppInner projectId={SHARED_PROJECT} catalog={reply.catalog} storage={draft.storage} mediaScope={draft.scope}
    hosted={entry} hostedDraft={draft} hostedCatalog={reply} onHostedOpen={open} onHostedAction={act} onHostedRefresh={refresh} onHostedShareChanged={shareChanged} onHostedLock={lockProject}
    projectsOpen={projectsOpen} onProjectsOpen={setProjectsOpen} onProjectAction={action=>action.kind==='edit'} onBackupRestored={()=>undefined}/>;
}
function HostedOwnerApp({owner,lockProject,volatile}:{owner:HostedOwnerState;lockProject:()=>void;volatile:VolatileHostedRecovery}){
  const [entry,setEntry]=useState(owner.initial);
  const [reply,setReply]=useState<HostedCatalogReply>(owner);
  const [projectsOpen,setProjectsOpen]=useState(false);
  const epoch=useRef(0), catalogRead=useRef(0);
  const liveActive=useRef(owner.initial.workspace.workspaceId);
  const latestReply=useRef<HostedCatalogReply>(owner);
  useEffect(()=>()=>{epoch.current++;},[]);
  const active=entry.workspace.workspaceId;
  const publishCatalog=(current:HostedCatalogReply)=>{
    const applied={...current,catalog:{...current.catalog,active:liveActive.current}};
    latestReply.current=applied;
    setReply(applied);
  };
  const refresh=async()=>{
    const before=epoch.current, read=++catalogRead.current;
    const current=await hostedRequest<HostedCatalogReply>('owner-catalog');
    if(before===epoch.current&&read===catalogRead.current)publishCatalog(current);
  };
  const open=async(id:string,beforeLeave:()=>boolean)=>{
    const target=authorizedHostedSelection(latestReply.current,id);
    if(!target||target!==id)throw new HostedRequestError('workspace_unavailable',404);
    const ticket=++epoch.current;
    const {workspace}=await hostedRequest<{workspace:HostedWorkspace}>('workspace',undefined,undefined,id);
    if(!checkHostedWorkspace(workspace)||workspace.workspaceId!==target)throw new HostedRequestError('workspace_unavailable',404);
    if(ticket!==epoch.current)return;
    if(authorizedHostedSelection(latestReply.current,id)!==id)throw new HostedRequestError('workspace_unavailable',404);
    // Edits may finish while a slow GET is in flight. Snapshot immediately
    // before replacing the workspace, not only before requesting it.
    if(!beforeLeave())throw new HostedRequestError('local_draft_unsaved',409);
    liveActive.current=workspace.workspaceId;
    setEntry({workspace});
    publishCatalog(latestReply.current);
  };
  const act=async(command:HostedCatalogAction,beforeLeave:()=>boolean)=>{
    const ticket=++epoch.current;
    const changed=await hostedRequest<HostedCatalogReply>('project-action',command);
    if(ticket!==epoch.current)return;
    const active=liveActive.current;
    const desired=command.kind==='new-workspace'?changed.workspaceId??active:active;
    const next=authorizedHostedSelection(changed,desired);
    if(!next)throw new HostedRequestError('workspace_unavailable',503);
    // Publish accepted metadata even if local persistence blocks navigation.
    ++catalogRead.current;
    publishCatalog(changed);
    if(next!==active)await open(next,beforeLeave);
  };
  const shareChanged=(id:string,expiresAt:number|null)=>{
    ++catalogRead.current;
    const current=latestReply.current;
    publishCatalog({...current,catalog:{...current.catalog,
      workspaces:current.catalog.workspaces.map(w=>w.id===id?{...w,shareActive:expiresAt!==null,shareExpiresAt:expiresAt}:w)}});
  };
  const toggleProjects=useTileHandler((openPanel:boolean)=>{
    setProjectsOpen(openPanel);
    if(openPanel)void refresh().catch(()=>undefined);
  });
  return <>
    <HostedWorkspaceShell key={'hosted-workspace:'+active} entry={entry} reply={reply} projectsOpen={projectsOpen}
      setProjectsOpen={toggleProjects} open={open} act={act} refresh={refresh} shareChanged={shareChanged} lockProject={lockProject} volatile={volatile}/>
    <EditorTooltips key={'hosted-tooltips:'+active}/>
  </>;
}

export default function App() {
  const [hash,setHash]=useState(()=>location.hash);
  const volatileHostedDrafts=useRef<VolatileHostedRecovery>(new Map());
  useEffect(()=>{
    const change=()=>setHash(location.hash);
    window.addEventListener('hashchange',change);
    return()=>window.removeEventListener('hashchange',change);
  },[]);
  const shareKey = readProjectShareRoute(hash);
  const reviewKey=readHostedReviewRoute(hash);
  if(reviewKey!==undefined){
    if(!reviewKey)return <main className="sb-hosted-gate sb-access-page" data-theme="dark"><p role="alert">This review link is unavailable.</p></main>;
    return <HostedReviewGate key={reviewKey} readKey={reviewKey} request={hostedRequest}/>;
  }
  if(shareKey!==undefined)return <ProjectShareViewer readKey={shareKey} />;
  if(localAuthoringHost(location.hostname))return <AuthoringApp />;
  return <HostedAccess demo={notice=><AuthoringApp key="hosted-demo" demo notice={notice}/>}
    editor={(owner,lockProject)=><HostedOwnerApp key={'hosted-owner:'+owner.anchorId} owner={owner} lockProject={lockProject} volatile={volatileHostedDrafts.current}/>} />;
}
