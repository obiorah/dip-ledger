import type { Business } from '../lib/api';

/** PLT-08: pick which business to work in. Shown when none is active and there is a choice. */
export function BusinessChooser({
  businesses,
  onChoose,
  message,
}: {
  businesses: Business[];
  onChoose: (tenantId: string) => void;
  message?: string | null;
}) {
  return (
    <main className="auth">
      <div className="card auth-card">
        <h1>Choose a business</h1>
        {message ? <p className="error-text">{message}</p> : null}
        <ul className="choices">
          {businesses.map((business) => (
            <li key={business.id}>
              <button type="button" className="btn alt" onClick={() => onChoose(business.id)}>
                {business.name}
                {business.sampleOf ? ' (not real)' : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
