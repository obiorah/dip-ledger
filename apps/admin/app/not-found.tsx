import Link from 'next/link';

/** NFR-16: a missing page, under the console's own header, instead of Next.js's own. */
export default function NotFound() {
  return (
    <>
      <h1>Page not found</h1>
      <p>There is no page at this address. The link may be wrong, or the page may have moved.</p>
      <p>
        <Link href="/">Back to the start</Link>
      </p>
    </>
  );
}
