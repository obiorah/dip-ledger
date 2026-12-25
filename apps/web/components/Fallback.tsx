import Image from 'next/image';
import Link from 'next/link';

/**
 * NFR-16: the page shown instead of Next.js's own when a page is missing or fails. A plain message and a way
 * back; never the error's message, stack or digest.
 */
export function Fallback({
  title,
  text,
  onRetry,
}: {
  title: string;
  text: string;
  onRetry?: () => void;
}) {
  return (
    <main className="auth">
      <div className="card auth-card">
        <Image
          className="logo"
          src="/brand/dipledger-logo.svg"
          alt="Dip Ledger"
          width={95}
          height={28}
          priority
          unoptimized
        />
        <h1>{title}</h1>
        <p>{text}</p>
        <div className="auth-actions">
          {onRetry ? (
            <button type="button" className="btn" onClick={onRetry}>
              Try again
            </button>
          ) : null}
          <Link className={onRetry ? 'btn alt' : 'btn'} href="/">
            Back to the start
          </Link>
        </div>
      </div>
    </main>
  );
}
