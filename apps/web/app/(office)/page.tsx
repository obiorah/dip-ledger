'use client';

import Link from 'next/link';
import { useOffice } from '../../components/BackOffice';
import { can, PAGES } from '../../lib/session';

export default function HomePage() {
  const { me } = useOffice();
  const pages = PAGES.filter((page) => can(me, page.permission));
  return (
    <>
      <h1>Welcome, {me.user?.name}</h1>
      {pages.length === 0 ? (
        <p>There is nothing for you in the back office yet.</p>
      ) : (
        <ul className="choices">
          {pages.map((page) => (
            <li key={page.href}>
              <Link href={page.href}>{page.label}</Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
