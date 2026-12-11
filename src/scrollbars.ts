const DESKTOP_SCROLLBARS = '(hover: hover) and (pointer: fine)';
const FORCED_COLORS = '(forced-colors: active)';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const ROOT_FLAG = 'data-sb-scrollbars';
const SCROLL_FLAG = 'data-sb-scrolling';
const NATIVE_SCROLLBAR = '[data-scrollbar="native"]';
export const SCROLLBAR_IDLE_MS = 475;
export const SCROLLBAR_FADE_MS = 230;

type ScrollActivity = { last: number; timer?: number; fade?: Animation };

/** Keep scroll geometry stable. Only the scrolled element's thumb alpha changes. */
export function installStyleboardScrollbars(doc: Document) {
  const view = doc.defaultView;
  if (!view || !view.matchMedia) return () => {};
  const desktop = view.matchMedia(DESKTOP_SCROLLBARS);
  const forcedColors = view.matchMedia(FORCED_COLORS);
  const reducedMotion = view.matchMedia(REDUCED_MOTION);
  const root = doc.documentElement;
  const activity = new Map<Element, ScrollActivity>();
  let enabled = false;

  function removeScrollActivity(target: Element, state: ScrollActivity) {
    if (state.timer !== undefined) view!.clearTimeout(state.timer);
    state.fade?.cancel();
    target.removeAttribute(SCROLL_FLAG);
    activity.delete(target);
  }
  function idle(target: Element, state: ScrollActivity) {
    state.timer = undefined;
    if (!target.isConnected) { removeScrollActivity(target, state); return; }
    const remaining = SCROLLBAR_IDLE_MS - (view!.performance.now() - state.last);
    if (remaining > 0) {
      state.timer = view!.setTimeout(() => idle(target, state), remaining);
      return;
    }
    if (!reducedMotion.matches && !target.matches(':focus-visible') && target.animate) {
      try {
        const fade = target.animate({ '--sb-scrollbar-visible': ['1', '0'] }, {
          duration: SCROLLBAR_FADE_MS, easing: 'ease-out',
        });
        state.fade = fade;
        fade.onfinish = () => {
          if (state.fade === fade) activity.delete(target);
        };
      } catch { /* Older engines simply hide the indicator after the pause. */ }
    }
    target.removeAttribute(SCROLL_FLAG);
    if (!state.fade) activity.delete(target);
  }

  function show(event: Event) {
    const source = event.target;
    const target = source === doc ? root : source instanceof view!.Element ? source : null;
    if (!target || target.ownerDocument !== doc || target.closest(NATIVE_SCROLLBAR)) return;
    let state = activity.get(target);
    if (!state) {
      state = { last: 0 };
      activity.set(target, state);
    }
    state.last = view!.performance.now();
    if (state.fade) { state.fade.cancel(); state.fade = undefined; }
    if (state.timer === undefined) {
      target.setAttribute(SCROLL_FLAG, '');
      const captured = state;
      state.timer = view!.setTimeout(() => idle(target, captured), SCROLLBAR_IDLE_MS);
    }
  }

  function updateMode() {
    const next = desktop.matches && !forcedColors.matches;
    if (next === enabled) return;
    enabled = next;
    if (enabled) {
      root.setAttribute(ROOT_FLAG, '');
      // Element scroll does not bubble. Capture covers nested panes and portals.
      doc.addEventListener('scroll', show, { capture: true, passive: true });
    } else {
      doc.removeEventListener('scroll', show, true);
      root.removeAttribute(ROOT_FLAG);
      for (const [target, state] of activity) removeScrollActivity(target, state);
    }
  }
  desktop.addEventListener?.('change', updateMode);
  forcedColors.addEventListener?.('change', updateMode);
  updateMode();
  return () => {
    doc.removeEventListener('scroll', show, true);
    desktop.removeEventListener?.('change', updateMode);
    forcedColors.removeEventListener?.('change', updateMode);
    root.removeAttribute(ROOT_FLAG);
    for (const [target, state] of activity) removeScrollActivity(target, state);
  };
}
