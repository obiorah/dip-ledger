import type { ReactNode } from 'react';
import { BackOffice } from '../../components/BackOffice';

export default function OfficeLayout({ children }: { children: ReactNode }) {
  return <BackOffice>{children}</BackOffice>;
}
