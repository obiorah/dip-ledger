'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect } from 'react';

// README section 7: the shift panel has its own address, `?shift=<id>` on Home and Shifts. Opening it from a
// row or a notification adds an entry to the history, so Back closes it; closing it takes that entry away.

/** The shift whose entry this tab added, so closing it goes back instead of adding another. */
let pushed: string | null = null;

/** The address that opens a shift's panel: on Home and Shifts in place, elsewhere on Shifts. */
export function shiftHref(path: string, search: string, shiftId: string): string {
  const base = path === '/' || path === '/shifts' ? path : '/shifts';
  const params = new URLSearchParams(base === path ? search : '');
  params.set('shift', shiftId);
  return `${base}?${params.toString()}`;
}

/** Opens a shift's panel from anywhere in the back office. It reads the address when called, not before. */
export function useOpenShift() {
  const router = useRouter();
  const path = usePathname();
  return useCallback(
    (shiftId: string) => {
      pushed = shiftId;
      router.push(shiftHref(path, window.location.search, shiftId), { scroll: false });
    },
    [router, path],
  );
}

/** The shift open in the panel, and how to close it. */
export function useShiftParam() {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const shiftId = params.get('shift');

  useEffect(() => {
    if (shiftId === null) pushed = null;
  }, [shiftId]);

  const close = useCallback(() => {
    // The dialog's close event comes after the address has changed too; then there is nothing to do.
    const now = new URLSearchParams(window.location.search);
    const open = now.get('shift');
    if (open === null) return;
    if (pushed === open) {
      pushed = null;
      router.back();
      return;
    }
    now.delete('shift');
    const query = now.toString();
    router.replace(query ? `${path}?${query}` : path, { scroll: false });
  }, [router, path]);

  return { shiftId, close };
}
