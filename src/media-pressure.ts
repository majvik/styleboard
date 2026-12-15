/** Runtime only. Never serialize the window's current load with a board. */
export type MediaPressure = 0 | 1 | 2;
export type MediaBudget = MediaPressure | 'suspended';

const WINDOW_MS = 1000;
const SHED_AFTER = 2;
const RESUME_AFTER = 6;

/**
 * One sampler per editor, not per tile. Calibrate to fast, typical frames on
 * this display, rather than assuming a 60 Hz refresh rate. Repeated slow frames
 * and sustained main-thread work are alternative signals, not additive.
 */
export function createPressureSampler(initial: MediaPressure = 0) {
  let level = initial;
  let slow = 0, healthy = 0;
  let baseline = 1000 / 30;
  let start: number | undefined, previous: number | undefined;
  let longTasks = 0;
  const gaps: number[] = [];
  return {
    addLongTask(duration: number) {
      if (Number.isFinite(duration) && duration >= 50) longTasks += duration;
    },
    frame(now: number): MediaPressure {
      if (previous === undefined || start === undefined) {
        previous = start = now;
        return level;
      }
      const dt = now - previous;
      if (dt <= 0) return level;
      previous = now;
      gaps.push(dt);
      const elapsed = now - start;
      if (elapsed < WINDOW_MS) return level;
      gaps.sort((a,b) => a-b);
      // A low percentile rejects isolated hitches. Don't learn 10fps as healthy.
      const typical = Math.max(4, gaps[Math.floor(gaps.length / 5)]);
      baseline = Math.min(baseline, typical);
      let debt = 0;
      for (const gap of gaps) if (gap > baseline * 1.5) debt += gap - baseline;
      const overloaded = debt >= elapsed * .22 || longTasks >= elapsed * .16;
      const recovered = debt <= elapsed * .08 && longTasks < elapsed * .06;
      slow = overloaded ? slow + 1 : 0;
      healthy = recovered ? healthy + 1 : 0;
      if (slow >= SHED_AFTER || healthy >= RESUME_AFTER) {
        if (slow >= SHED_AFTER) level = level === 0 ? 1 : 2;
        else level = level === 2 ? 1 : 0;
        slow = healthy = 0;
      }
      gaps.length = longTasks = 0;
      start = now;
      return level;
    },
  };
}
