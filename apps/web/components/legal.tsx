import Image from 'next/image';
import Link from 'next/link';
import {
  LEGAL_DOCUMENTS,
  LEGAL_TITLES,
  LEGAL_VERSIONS,
  type LegalDocument,
} from '@dip-ledger/domain';
import { LEGAL_TEXTS } from '../lib/legal-texts';

/** NFR-08: one of the three texts, marked as a draft until a lawyer has read it. */
export function LegalPage({ document }: { document: LegalDocument }) {
  const { intro, sections } = LEGAL_TEXTS[document];
  return (
    <main className="legal">
      <Link href="/sign-in">
        <Image
          src="/brand/dipledger-lockup.svg"
          alt="Dip Ledger by Brunze"
          width={240}
          height={71}
          priority
          unoptimized
        />
      </Link>
      <h1>{LEGAL_TITLES[document]}</h1>
      <p className="legal-draft" role="note">
        <strong>Draft, to be checked by a lawyer.</strong> What stands in [square brackets] is still
        to be filled in.
      </p>
      <p className="muted">Version {LEGAL_VERSIONS[document]}</p>
      <p>{intro}</p>
      {sections.map(({ heading, text }) => (
        <section key={heading}>
          <h2>{heading}</h2>
          {text.map((part, index) =>
            typeof part === 'string' ? (
              <p key={index}>{part}</p>
            ) : (
              <ul key={index}>
                {part.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ),
          )}
        </section>
      ))}
      <LegalLinks />
    </main>
  );
}

/** NFR-08: the way to the three texts, from every page without a menu. */
export function LegalLinks() {
  return (
    <nav className="legal-links" aria-label="Legal">
      {LEGAL_DOCUMENTS.map((document) => (
        <Link key={document} href={`/legal/${document}`}>
          {LEGAL_TITLES[document]}
        </Link>
      ))}
    </nav>
  );
}

/** NFR-08: the yes at sign-up. In a new tab, so that the form stays as it was typed. */
export function LegalTick({
  accepted,
  onChange,
}: {
  accepted: boolean;
  onChange: (accepted: boolean) => void;
}) {
  const link = (document: LegalDocument) => (
    <a href={`/legal/${document}`} target="_blank" rel="noreferrer">
      {LEGAL_TITLES[document].toLowerCase()}
    </a>
  );
  return (
    <label className="tick">
      <input
        type="checkbox"
        required
        checked={accepted}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        For my business I accept the {link('terms')} and the {link('processing')}, and I have read
        the {link('privacy')}.
      </span>
    </label>
  );
}
