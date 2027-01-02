import { createHash } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { LEGAL_DOCUMENTS, LEGAL_TITLES, LEGAL_VERSIONS } from '@dip-ledger/domain';
import { LegalPage } from '../components/legal';
import { SignUpForm } from '../components/sign-up';
import { LEGAL_TEXTS } from '../lib/legal-texts';

it('NFR-08 every text says that it is a draft, and its version', () => {
  for (const document of LEGAL_DOCUMENTS) {
    const html = renderToStaticMarkup(<LegalPage document={document} />);
    expect(html).toContain(LEGAL_TITLES[document]);
    expect(html).toContain('Draft, to be checked by a lawyer');
    expect(html).toContain(LEGAL_VERSIONS[document]);
  }
});

it('NFR-08 a changed text has a new version', () => {
  const digests = LEGAL_DOCUMENTS.map(
    (document) =>
      `${document} ${LEGAL_VERSIONS[document]} ${createHash('sha256')
        .update(JSON.stringify(LEGAL_TEXTS[document]))
        .digest('hex')
        .slice(0, 16)}`,
  );
  // Changed a text? Give it a new version in packages/domain/src/legal.ts first, then its line here.
  expect(digests).toEqual([
    'privacy 2027-01-02-draft 6100f9a496498714',
    'terms 2027-01-02-draft a0120b9f3b80f535',
    'processing 2027-01-02-draft 5dd581808325b9a6',
  ]);
});

it('NFR-08 sign-up asks for a yes to the terms, links all three, and ticks nothing itself', () => {
  const html = renderToStaticMarkup(
    <SignUpForm initial={null} trialDays={30} onSubmit={async () => undefined} />,
  );
  for (const document of LEGAL_DOCUMENTS) expect(html).toContain(`href="/legal/${document}"`);
  expect(html).toMatch(/<input type="checkbox" required=""\/><span>For my business I accept/);
});
