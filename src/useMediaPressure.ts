import { useLayoutEffect, useState } from 'react';
import { watchMediaPressure, type MediaBudget } from './media-pressure';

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
export function useMediaPressure(hasDemand: boolean, sceneKey?: string) {
  const [disabled, setDisabled] = useState(readDisabled);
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
  useLayoutEffect(() => watchMediaPressure(enabled, motionQuery(), setBudget), [enabled, sceneKey]);
  return {
    level: disabled ? 'suspended' as const : budget,
    disabled, disableAll,
  };
}
