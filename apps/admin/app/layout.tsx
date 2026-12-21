import type { Metadata } from 'next';
import Image from 'next/image';
import type { ReactNode } from 'react';
import { fontVariables } from './fonts';
import './globals.css';

export const metadata: Metadata = { title: 'Dip Ledger Admin' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={fontVariables}>
      <body>
        <header className="topbar">
          <Image
            className="logo"
            src="/brand/dipledger-logo.svg"
            alt="Dip Ledger"
            width={95}
            height={28}
            priority
            unoptimized
          />
          <span className="muted">Platform console</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
