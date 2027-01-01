import type { Metadata } from 'next';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { Shell } from '../components/Shell';
import { fontVariables } from './fonts';
import './globals.css';

export const metadata: Metadata = {
  title: 'Dip Ledger Admin',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body>
        <Shell
          brand={
            <Image
              className="logo"
              src="/brand/dipledger-logo.svg"
              alt="Dip Ledger"
              width={95}
              height={28}
              priority
              unoptimized
            />
          }
        >
          {children}
        </Shell>
      </body>
    </html>
  );
}
