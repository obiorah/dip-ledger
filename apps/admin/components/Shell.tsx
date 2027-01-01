'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { PlatformMe } from '@dip-ledger/contracts';
import { api, ApiError } from '../lib/api';
import { Problem } from './ui';

const PAGES = [
  ['/', 'Businesses'],
  ['/licences', 'Licences'],
  ['/settings', 'Settings'],
  ['/log', 'Admin log'],
] as const;

const Me = createContext<PlatformMe | null>(null);
/** The signed-in admin; only inside the shell. */
export const useMe = () => useContext(Me)!;

/** ADM-01: the frame of every page but sign-in, and the way there when nobody is signed in. */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const signingIn = path === '/sign-in';
  const [me, setMe] = useState<PlatformMe | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (signingIn) return;
    let live = true;
    api.me().then(
      (admin) => {
        if (!live) return;
        if (admin.ready) setMe(admin);
        else router.replace('/sign-in');
      },
      (error: unknown) => {
        if (!live) return;
        if (error instanceof ApiError && error.status === 401) router.replace('/sign-in');
        else setProblem((error as Error).message);
      },
    );
    return () => {
      live = false;
    };
    // Asked again on every page, so that a session that has ended leads to sign-in.
  }, [path, signingIn, router]);

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    window.location.assign('/sign-in');
  };

  return (
    <>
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
        {me && !signingIn ? (
          <>
            <nav aria-label="Pages">
              {PAGES.map(([href, name]) => {
                const here =
                  href === '/' ? path === '/' || path.startsWith('/tenants') : path === href;
                return (
                  <Link key={href} href={href} aria-current={here ? 'page' : undefined}>
                    {name}
                  </Link>
                );
              })}
            </nav>
            <div className="who">
              <span className="muted">{me.name}</span>
              <button className="btn alt" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          </>
        ) : null}
      </header>
      <main>
        {signingIn ? (
          children
        ) : problem ? (
          <Problem>{problem}</Problem>
        ) : me ? (
          <Me.Provider value={me}>{children}</Me.Provider>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </main>
    </>
  );
}
