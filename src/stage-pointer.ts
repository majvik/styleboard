// Real controls must win ordinary presses before the stage claims a pointer.
const STAGE_CONTROL = [
  'button', 'a', 'input', 'textarea', 'select', 'video', 'audio', 'iframe',
  '[role="button"]', '[role="tab"]', '[role^="menu"]', '[contenteditable]:not([contenteditable="false"])',
  '.sb-compact-tile-hud',
].join(', ');

const nearestElement = (target: EventTarget | null) => {
  const element = target as Element | null;
  return typeof element?.closest === 'function' ? element : (target as Node | null)?.parentElement;
};

export function isStageControl(target: EventTarget | null) {
  return Boolean(nearestElement(target)?.closest(STAGE_CONTROL));
}

// Native controls retarget keyboard and pointer events to the video host.
export function isStageVideo(target: EventTarget | null) {
  return Boolean(nearestElement(target)?.closest('.sb-tile video'));
}

export function isStageComment(target: EventTarget | null) {
  return Boolean(nearestElement(target)?.closest('.sb-card-comments'));
}

export function wantsStagePan(event: Pick<PointerEvent, 'button' | 'ctrlKey' | 'pointerType' | 'target'>, spaceHeld: boolean) {
  if (event.pointerType === 'touch' || nearestElement(event.target)?.closest('.sb-compact-tile-hud')) return false;
  if (isStageComment(event.target)) return event.button===1 || (event.button===0 && (spaceHeld || event.ctrlKey));
  if (event.button === 0 && spaceHeld && isStageVideo(event.target)) return true;
  // Middle-button pan remains deliberate even above a control.
  return event.button === 1 || (event.button === 0 && !isStageControl(event.target) && (spaceHeld || event.ctrlKey));
}
