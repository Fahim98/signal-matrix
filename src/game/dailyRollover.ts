import { getCanonicalDateKey, getMsUntilNextUtcMidnight } from './dailyCore.ts';

export interface RolloverDocumentLike {
  visibilityState?: string;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
}

export interface RolloverWindowLike {
  addEventListener: (type: string, listener: (event?: unknown) => void) => void;
  removeEventListener: (type: string, listener: (event?: unknown) => void) => void;
  setTimeout: (cb: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  setInterval: (cb: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
}

export interface DailyRolloverWatcherOptions {
  /** Returns the currently displayed/active Daily UTC date key. */
  getActiveDateKey: () => string;
  /** Returns the canonical "current" wall-clock time in ms (optionally server-offset adjusted). */
  getNowMs?: () => number;
  /** Called whenever the canonical UTC date changes from `getActiveDateKey()`. */
  onRollover: (nextDateKey: string) => void;
  /** Called when the tab/window resumes from background on the same UTC day. */
  onResumeSameDay?: () => void;
  /** Periodic fallback poll interval to catch throttled background timers across midnight. */
  pollIntervalMs?: number;
  windowTarget?: RolloverWindowLike | null;
  documentTarget?: RolloverDocumentLike | null;
}

/**
 * Watches for canonical UTC date rollovers across open midnight sessions, throttled
 * background intervals, OS sleep, and tab/window focus transitions.
 */
export function attachDailyRolloverWatcher({
  getActiveDateKey,
  getNowMs = () => Date.now(),
  onRollover,
  onResumeSameDay,
  pollIntervalMs = 30_000,
  windowTarget = typeof window !== 'undefined' ? (window as unknown as RolloverWindowLike) : null,
  documentTarget = typeof document !== 'undefined'
    ? (document as unknown as RolloverDocumentLike)
    : null,
}: DailyRolloverWatcherOptions): () => void {
  if (!windowTarget) {
    return () => {};
  }

  let disposed = false;
  let midnightTimeoutId: number | null = null;
  let pollIntervalId: number | null = null;

  const scheduleMidnightTimer = () => {
    if (disposed) return;
    if (midnightTimeoutId !== null) {
      windowTarget.clearTimeout(midnightTimeoutId);
      midnightTimeoutId = null;
    }
    const waitMs = getMsUntilNextUtcMidnight(getNowMs());
    midnightTimeoutId = windowTarget.setTimeout(() => {
      check('timer');
      scheduleMidnightTimer();
    }, waitMs);
  };

  const check = (source: 'timer' | 'poll' | 'resume') => {
    if (disposed) return;
    const latestKey = getCanonicalDateKey(new Date(getNowMs()));
    if (latestKey !== getActiveDateKey()) {
      onRollover(latestKey);
      scheduleMidnightTimer();
    } else if (source === 'resume') {
      onResumeSameDay?.();
    }
  };

  const onVisibilityChange = () => {
    if (!documentTarget || documentTarget.visibilityState === 'visible') {
      check('resume');
    }
  };

  const onFocus = () => {
    check('resume');
  };

  const onPageShow = () => {
    check('resume');
  };

  scheduleMidnightTimer();
  pollIntervalId = windowTarget.setInterval(() => {
    check('poll');
  }, pollIntervalMs);

  documentTarget?.addEventListener('visibilitychange', onVisibilityChange);
  windowTarget.addEventListener('focus', onFocus);
  windowTarget.addEventListener('pageshow', onPageShow);

  return () => {
    disposed = true;
    if (midnightTimeoutId !== null) windowTarget.clearTimeout(midnightTimeoutId);
    if (pollIntervalId !== null) windowTarget.clearInterval(pollIntervalId);
    documentTarget?.removeEventListener('visibilitychange', onVisibilityChange);
    windowTarget.removeEventListener('focus', onFocus);
    windowTarget.removeEventListener('pageshow', onPageShow);
  };
}
