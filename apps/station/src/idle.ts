import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';

// PLT-07: a shared device locks after the tenant's idle minutes without a touch. Timers don't run
// while Android has the app in the background, so coming back also checks the time since the last
// touch.

export function idleFor(lastActivityAt: number, now: number, idleMinutes: number): boolean {
  return now - lastActivityAt >= idleMinutes * 60_000;
}

/**
 * Calls onIdle once the screen has gone idleMinutes without activity. Returns `touched`, to call on
 * every touch. Inactive when `enabled` is false.
 */
export function useIdleLock(
  enabled: boolean,
  idleMinutes: number,
  onIdle: () => void,
  now: () => number = Date.now,
): () => void {
  const last = useRef(now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idle = useRef(onIdle);
  idle.current = onIdle;

  const arm = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!enabled) return;
    timer.current = setTimeout(() => idle.current(), idleMinutes * 60_000);
  }, [enabled, idleMinutes]);

  const touched = useCallback(() => {
    last.current = now();
    arm();
  }, [arm, now]);

  useEffect(() => {
    last.current = now();
    arm();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [arm, now]);

  useEffect(() => {
    if (!enabled) return;
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && idleFor(last.current, now(), idleMinutes)) idle.current();
    });
    return () => subscription.remove();
  }, [enabled, idleMinutes, now]);

  return touched;
}
