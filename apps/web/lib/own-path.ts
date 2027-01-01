/** Where `?next=` leads, when that is a page of this site as a browser reads it; else Home. */
export function ownPath({ search, origin }: { search: string; origin: string }): string {
  const next = new URLSearchParams(search).get('next');
  if (!next?.startsWith('/') || !URL.canParse(next, origin)) return '/';
  const url = new URL(next, origin);
  return url.origin === origin ? url.pathname + url.search + url.hash : '/';
}
