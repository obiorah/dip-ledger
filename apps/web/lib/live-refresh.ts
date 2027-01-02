// PERF-5: when an open Home loads its figures again.

/** A page loads again at most this often, however much is recorded. */
export const LEAST_MS = 30_000;
/** So that twenty dashboards told at the same moment do not all ask at the same moment (ADR 0028). */
export const SPREAD_MS = 10_000;
/** Without the live connection nobody tells the page, so it asks by itself. */
export const ALONE_MS = 45_000;
/** With it, now and then all the same: for what changes without a record, such as a new day. */
export const ANYWAY_MS = 5 * 60_000;

/** The part of `document` that this needs, so a test can stand in for it. */
export interface VisibleDocument {
  visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface LiveRefresh {
  /** Something was recorded in the business. */
  changed(): void;
  stop(): void;
}

/**
 * Calls `refresh` within 40 seconds of `changed()`, at most once every 30 seconds, and never while the tab is hidden: a
 * hidden page loads when the person comes back to it. The page has just loaded when this starts.
 */
export function liveRefresh(
  doc: VisibleDocument,
  refresh: () => unknown,
  connected: () => boolean,
  random: () => number = Math.random,
): LiveRefresh {
  let last = Date.now();
  let waiting: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    waiting = undefined;
    if (doc.visibilityState !== 'visible') return;
    last = Date.now();
    void refresh();
  };
  const ask = (spread: number) => {
    if (waiting !== undefined || doc.visibilityState !== 'visible') return;
    const free = Math.max(last + LEAST_MS - Date.now(), 0);
    waiting = setTimeout(run, free + Math.floor(random() * spread));
  };
  const onVisible = () => ask(0);
  const timer = setInterval(() => {
    if (!connected() || Date.now() - last >= ANYWAY_MS) ask(SPREAD_MS);
  }, ALONE_MS);
  doc.addEventListener('visibilitychange', onVisible);
  return {
    changed: () => ask(SPREAD_MS),
    stop: () => {
      clearInterval(timer);
      clearTimeout(waiting);
      doc.removeEventListener('visibilitychange', onVisible);
    },
  };
}
