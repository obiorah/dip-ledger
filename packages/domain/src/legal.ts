/**
 * NFR-08: the texts a new business says yes to, and the version of each that is shown now. The texts are in
 * `apps/web/lib/legal-texts.ts`. A changed text gets a new version here; a test there holds the two together.
 * TODO(PRD-GAP): NFR-08 does not say whether an owner from before, or after a new version, is asked again. Nobody is.
 */
export const LEGAL_VERSIONS = {
  privacy: '2027-01-02-draft',
  terms: '2027-01-02-draft',
  processing: '2027-01-02-draft',
} as const;

export type LegalDocument = keyof typeof LEGAL_VERSIONS;
export const LEGAL_DOCUMENTS = Object.keys(LEGAL_VERSIONS) as LegalDocument[];

export const LEGAL_TITLES: Record<LegalDocument, string> = {
  privacy: 'Privacy notice',
  terms: 'Terms of use',
  processing: 'Data processing terms',
};

/** Whether these are the versions shown now: nobody says yes to a text they did not see. */
export const areLegalVersionsCurrent = (seen: Record<LegalDocument, string>): boolean =>
  LEGAL_DOCUMENTS.every((document) => seen[document] === LEGAL_VERSIONS[document]);
