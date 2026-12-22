import { Fallback } from '../components/Fallback';

/** NFR-16: a missing page, in the brand, instead of Next.js's own. */
export default function NotFound() {
  return (
    <Fallback
      title="Page not found"
      text="There is no page at this address. The link may be wrong, or the page may have moved."
    />
  );
}
