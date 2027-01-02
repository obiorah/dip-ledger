import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LEGAL_DOCUMENTS, LEGAL_TITLES, type LegalDocument } from '@dip-ledger/domain';
import { LegalPage } from '../../../components/legal';

interface Props {
  params: Promise<{ document: string }>;
}

export const dynamicParams = false;
export const generateStaticParams = () => LEGAL_DOCUMENTS.map((document) => ({ document }));

const known = (document: string): document is LegalDocument =>
  (LEGAL_DOCUMENTS as string[]).includes(document);

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { document } = await params;
  return known(document) ? { title: `${LEGAL_TITLES[document]} · Dip Ledger` } : {};
}

/** NFR-08: open to everybody, without an account. */
export default async function Page({ params }: Props) {
  const { document } = await params;
  if (!known(document)) notFound();
  return <LegalPage document={document} />;
}
