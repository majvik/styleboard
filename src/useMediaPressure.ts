import { useLayoutEffect, useState } from 'react';
import { createPressureSampler, type MediaBudget, type MediaPressure } from './media-pressure';
import { watchMoodboardPressure } from './moodboard-pressure';

// Browser preference, never a property of a workspace, card, ZIP or review link.
const key = 'sb:editor-autoplay-off:v1';
let memoryOnly: boolean | undefined;
function readDisabled() {
  if (memoryOnly !== undefined) return memoryOnly;
  try { return window.localStorage.getItem(key) === '1'; }
  catch { return false; }
}

const motionQuery = () => window.matchMedia?.('(prefers-reduced-motion: reduce)');

/** Idle on image-only boards and when no visible tile requests autoplay. */
export function useMediaPressure(hasDemand: boolean, moodboard: boolean) {
  const [disabled, setDisabled] = useState(readDisabled);
  const [dismissed, setDismissed] = useState(false);
  const enabled = hasDemand && !disabled;
  useLayoutEffect(() => {
    const changed = (event:StorageEvent) => {
      if ((event.key === key || event.key === null) && event.storageArea === window.localStorage) {
        memoryOnly = undefined;
        setDisabled(readDisabled());
      }
    };
    window.addEventListener('storage',changed);
    return () => window.removeEventListener('storage',changed);
  },[]);
  function disableAll(value: boolean) {
    setDisabled(value);
    try {
      if (value) window.localStorage.setItem(key,'1');
      else window.localStorage.removeItem(key);
      memoryOnly = undefined;
      return true;
    } catch { memoryOnly = value; return false; }
  }
  const [budget, setBudget] = useState<MediaBudget>(() =>
    typeof window === 'undefined' || document.hidden || motionQuery()?.matches ? 'suspended' : 0);
  useLayoutEffect(() => {
    const motion = motionQuery();
    if (moodboard) return watchMoodboardPressure(enabled, motion, setBudget);
    let request = 0;
    let observer: PerformanceObserver | undefined;
    let pressure: MediaPressure = 0;
    function stop() {
      cancelAnimationFrame(request);
      observer?.disconnect();
      observer = undefined;
    }
    function refresh() {
      stop();
      if (document.hidden || motion?.matches) {
        setBudget('suspended');
        return;
      }
      setBudget(pressure);
      if (!enabled) return;
      const sampler = createPressureSampler(pressure);
      if (typeof PerformanceObserver !== 'undefined' &&
          PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
        try {
          observer = new PerformanceObserver(list => {
            for (const task of list.getEntries()) sampler.addLongTask(task.duration);
          });
          observer.observe({entryTypes:['longtask']});
        } catch { observer?.disconnect(); } // Frame gaps work without Long Tasks.
      }
      function tick(now: number) {
        const next = sampler.frame(now);
        if (next !== pressure) setBudget(pressure = next);
        request = requestAnimationFrame(tick);
      }
      request = requestAnimationFrame(tick);
    }
    document.addEventListener('visibilitychange',refresh);
    motion?.addEventListener('change',refresh);
    refresh();
    return () => {
      stop();
      document.removeEventListener('visibilitychange',refresh);
      motion?.removeEventListener('change',refresh);
    };
  },[enabled,moodboard]);
  useLayoutEffect(() => {
    if (!enabled || budget === 0) setDismissed(false);
  },[budget,enabled]);
  return {
    level: disabled ? 'suspended' as const : budget,
    disabled, disableAll, dismissed, dismiss: () => setDismissed(true),
  };
}
