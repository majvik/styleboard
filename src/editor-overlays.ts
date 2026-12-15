export type EditorRect = { left: number; top: number; right: number; bottom: number };
export type StageFrame = { x: number; y: number; width: number; height: number };

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/** Camera framing only. These opaque bounds never adjust the board's input or culling origin. */
export function frameBetweenChrome(stage: EditorRect, topPanel?: EditorRect, bottomPanel?: EditorRect): StageFrame {
  const width = Math.max(0, stage.right - stage.left);
  const height = Math.max(0, stage.bottom - stage.top);
  const edge = Math.min(12, width / 8, height / 8);
  const overlaps = (rect: EditorRect) => rect.left < stage.right && rect.right > stage.left
    && rect.top < stage.bottom && rect.bottom > stage.top;
  let top = topPanel && overlaps(topPanel) ? clamp(topPanel.bottom - stage.top + edge, edge, height) : edge;
  let bottom = bottomPanel && overlaps(bottomPanel) ? clamp(bottomPanel.top - stage.top - edge, 0, height - edge) : height - edge;
  if (bottom - top < Math.min(24, height / 2)) {
    // When chrome nearly fills a very short stage, keep a finite framing rectangle.
    top = edge;
    bottom = Math.max(top, height - edge);
  }
  return { x: edge, y: top, width: Math.max(0, width - 2 * edge), height: bottom - top };
}

/**
 * The native bar scales with the video; the tile buttons stay in screen pixels.
 * Chromium's 24px timeline sits below a 48px button row (64px over 1440px).
 * Project those player-local bounds through the media crop and board camera.
 */
export function videoHudGeometry(width: number, height: number, scale: number,
  view: { zoom: number; x: number; y: number }, inset: number, button: number) {
  const zoom = view.zoom / 100;
  const screenHeight = height * scale;
  const barBottom = screenHeight * ((1 - zoom) / 2 - view.y / 100);
  const barTop = barBottom + (width > 1440 ? 88 : 72) * zoom * scale;
  const visible = Math.abs(view.x / 100) < (1 + zoom) / 2 && barTop > 0 && barBottom < screenHeight;
  // Leave the corners alone when a pan/zoom has moved the controls clear of them.
  const bottom = visible && barBottom < inset + button ? Math.max(inset, barTop) : inset;
  const overlapsTop = visible && barBottom < screenHeight - inset && barTop > screenHeight - inset - button;
  return { bottom, compact: overlapsTop || screenHeight < inset + 2 * button + bottom };
}

/** Keep all original action groups usable in screen pixels, independent of world zoom. */
export function placeCompactTileControls(tile: StageFrame, frame: StageFrame, media: "image" | "site" | "video" = "image"): StageFrame {
  const width = Math.min(322, frame.width);
  // 32px buttons, 6px inner gaps, 8px group gaps, 6px side padding.
  const groups = [70, media === "video" ? 146 : media === "site" ? 108 : 32, 70, 108];
  let rows = 1;
  let used = 0;
  for (const group of groups) {
    if (used && used + 8 + group > width - 12) { rows++; used = group; }
    else used += group + (used ? 8 : 0);
  }
  const height = Math.min(frame.height, 12 + rows * 32 + (rows - 1) * 6);
  const farY = frame.y + frame.height;
  const below = tile.y + tile.height + 8;
  const above = tile.y - 8 - height;
  const preferred = below + height <= farY ? below
    : above >= frame.y ? above
    : (farY - below >= tile.y - frame.y ? below : above);
  return {
    x: clamp(tile.x + (tile.width - width) / 2, frame.x, frame.x + frame.width - width),
    y: clamp(preferred, frame.y, farY - height), width, height,
  };
}

/** Preserve the usual centered height and zoom; only the initial x origin may differ. */
export function artboardStartCamera(frame: StageFrame, artboard: { width: number; height: number },
  scale: number, leftAligned: boolean) {
  return {
    scale,
    tx: leftAligned ? frame.x : frame.x + (frame.width - artboard.width * scale) / 2,
    ty: frame.y + (frame.height - artboard.height * scale) / 2,
  };
}
