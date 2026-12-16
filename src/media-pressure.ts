/** Runtime only. Never serialize the window's current load with a board. */
export type MediaPressure = 0 | 1 | 2;
export type MediaBudget = MediaPressure | 'suspended';

export const PRESSURE_PROBE_MS = 100;
export const PRESSURE_WARMUP_MS = 1200;
const WINDOW_MS = 1000;
const MAX_SAMPLE_GAP_MS = 500;
const SHED_AFTER = 2;
const RESUME_AFTER = 6;
type Interval = { start: number; end: number };

/**
 * Measure main-thread responsiveness, not frames. The compositor can switch
 * refresh rates or slow down even when JS remains responsive.
 * Long Tasks and timer delay are alternatives; don't count a stall twice.
 */
export function createPressureSampler(source: 'longtask' | 'delay') {
  let level: MediaPressure = 0;
  let slow = 0, healthy = 0;
  let start: number | undefined, previous: number | undefined;
  const intervals: Interval[] = [];
  let probes = 0;
  const delays: number[] = [];
  return {
    addLongTask(time: number, duration: number) {
      if (source !== 'longtask' || !Number.isFinite(time + duration) || duration < 50) return;
      if (start !== undefined && time + duration > start) intervals.push({start:time,end:time+duration});
    },
    probe(now: number, lateness: number = 0): MediaPressure {
      if (previous === undefined || start === undefined) {
        previous = start = now;
        return level;
      }
      const dt = now - previous;
      if (!(dt > 0)) return level;
      previous = now;
      // Do not mistake sleep, page lifecycle gaps, or too sparse polling for lag.
      if (dt > (source === 'longtask' ? 2 * WINDOW_MS : MAX_SAMPLE_GAP_MS)) {
        start = now;
        intervals.length = delays.length = probes = slow = healthy = 0;
        return level;
      }
      probes++;
      if (source === 'delay') delays.push(Math.max(0,lateness));
      const elapsed = now - start;
      if (elapsed < WINDOW_MS) return level;
      let overloaded = false, recovered = false;
      if (source === 'longtask') {
        // Observations are normally disjoint. Merge overlap defensively and
        // attribute only the part inside this window (e.g. at rollover).
        let busy = 0, cursor = start;
        intervals.sort((a,b) => a.start-b.start);
        for (const interval of intervals) {
          const end = Math.min(now,interval.end);
          if (end > cursor) {
            busy += Math.max(0, end-Math.max(cursor,interval.start));
            cursor = end;
          }
        }
        overloaded = busy >= elapsed * .16;
        // An occasional 80–100 ms task should not hold a tier indefinitely.
        // Leave a gap to the 16% shed threshold and recover much more slowly.
        recovered = busy <= elapsed * .12;
      } else if (probes >= 5) {
        // Browsers without Long Tasks may throttle or coalesce timers. Learn
        // cadence within this window and require multiple irregular delays,
        // never treating a consistently low measurement rate as load.
        delays.sort((a,b) => a-b);
        const coalesced = delays[Math.floor(delays.length / 5)];
        let delayed = 0, debt = 0;
        for (const delay of delays) if (delay >= coalesced + 45) {
          delayed++;
          debt += delay - coalesced;
        }
        overloaded = delayed >= 2 && debt >= elapsed * .15;
        recovered = debt <= elapsed * .12;
      }
      slow = overloaded ? slow + 1 : 0;
      healthy = recovered ? healthy + 1 : 0;
      if (slow >= SHED_AFTER || healthy >= RESUME_AFTER) {
        if (slow >= SHED_AFTER) level = level === 0 ? 1 : 2;
        else level = level === 2 ? 1 : 0;
        slow = healthy = 0;
      }
      delays.length = probes = 0;
      // A rare task buffered entirely behind this probe cannot be used again.
      for (let i=intervals.length-1;i>=0;i--) if (intervals[i].end <= now) intervals.splice(i,1);
      start = now;
      return level;
    },
  };
}

/** Watch real stalls on either board; dispose the listener when the scene changes. */
export function watchMediaPressure(enabled: boolean, motion: MediaQueryList | undefined,
  setBudget: (value: MediaBudget) => void) {
  let timer: ReturnType<typeof setTimeout>;
  let observer: PerformanceObserver | undefined;
  let channel: MessageChannel | undefined;
  let currentRun = 0;
  let pageActive = true;
  function stop() {
    currentRun++;
    clearTimeout(timer);
    observer?.disconnect();
    channel?.port1.close();
    channel?.port2.close();
    observer = channel = undefined;
  }
  function refresh() {
    stop();
    if (!pageActive || document.hidden || motion?.matches) {
      setBudget('suspended');
      return;
    }
    setBudget(0);
    if (!enabled) return;
    const run = currentRun;
    timer = setTimeout(() => {
      if (run !== currentRun || document.hidden) return;
      let sampler = createPressureSampler('delay');
      let pressure: MediaPressure = 0;
      const feed = (tasks: readonly PerformanceEntry[]) => {
        for (const task of tasks) sampler.addLongTask(task.startTime,task.duration);
      };
      if (typeof PerformanceObserver !== 'undefined' &&
          PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
        try {
          observer = new PerformanceObserver(list => { if (run === currentRun) feed(list.getEntries()); });
          observer.observe({entryTypes:['longtask']});
          sampler = createPressureSampler('longtask');
        } catch { observer?.disconnect(); observer = undefined; }
      }
      // On unsupported engines use a paced, independent task, not rAF. One
      // timeout/message is in flight at a time; there is no busy polling.
      if (!observer && typeof MessageChannel !== 'undefined') {
        channel = new MessageChannel();
        channel.port1.onmessage = tick;
      }
      let due = performance.now();
      function tick() {
        if (run !== currentRun || document.hidden) return;
        if (observer) feed(observer.takeRecords());
        const now = performance.now();
        const next = sampler.probe(now, now-due);
        if (next !== pressure) setBudget(pressure = next);
        // Keep the intended cadence after stalls, but skip missed beats.
        // Chaining from the end of each callback can mask periodic work.
        due += Math.max(1, Math.floor((now-due)/PRESSURE_PROBE_MS) + 1) * PRESSURE_PROBE_MS;
        timer = setTimeout(() => {
          if (run !== currentRun || document.hidden) return;
          if (channel) channel.port2.postMessage(null);
          else tick();
        }, Math.max(0,due-performance.now()));
      }
      tick();
    }, PRESSURE_WARMUP_MS);
  }
  function hide() { pageActive = false; refresh(); }
  function show() { pageActive = true; refresh(); }
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('pagehide',hide);
  window.addEventListener('pageshow',show);
  // Each resize starts a fresh, quiet warm-up. No resize work leaks into
  // steady-state evidence and no extra observers remain during the resize.
  window.addEventListener('resize',refresh);
  motion?.addEventListener('change',refresh);
  refresh();
  return () => {
    stop();
    document.removeEventListener('visibilitychange',refresh);
    window.removeEventListener('pagehide',hide);
    window.removeEventListener('pageshow',show);
    window.removeEventListener('resize',refresh);
    motion?.removeEventListener('change',refresh);
  };
}
