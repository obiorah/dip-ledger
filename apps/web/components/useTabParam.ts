'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback } from 'react';

// README section 8: the tabs of Products and Prices each have an address, `?tab=<key>`, so Back goes to
// the tab before. The first tab has no `?tab=`, so the page's own address opens it as it does today.

/** The tab an address asks for: one of `keys`, or the first when it asks for none or an unknown one. */
export function tabOf<T extends string>(keys: readonly T[], asked: string | null): T {
  return keys.find((key) => key === asked) ?? keys[0]!;
}

/** The address of a tab, keeping the rest of the address as it is. */
export function tabHref<T extends string>(
  path: string,
  search: string,
  keys: readonly T[],
  tab: T,
): string {
  const params = new URLSearchParams(search);
  if (tab === keys[0]) params.delete('tab');
  else params.set('tab', tab);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** The open tab and how to open another; each choice adds an entry to the history. */
export function useTabParam<T extends string>(keys: readonly T[]): [T, (tab: T) => void] {
  const router = useRouter();
  const path = usePathname();
  const params = useSearchParams();
  const tab = tabOf(keys, params.get('tab'));
  const open = useCallback(
    (next: T) => {
      if (next === tab) return;
      router.push(tabHref(path, window.location.search, keys, next), { scroll: false });
    },
    [router, path, keys, tab],
  );
  return [tab, open];
}
