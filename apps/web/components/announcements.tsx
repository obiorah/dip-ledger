'use client';

// ADM-08: what Dip Ledger tells its businesses, above every page. A banner stays until its last day; a release note can
// be put away, on this browser.
import { useEffect, useState } from 'react';
import type { Announcement } from '@dip-ledger/contracts';
import { api } from './api-client';

const KEY = 'dl-read-notes';
function readNotes(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(kept) ? kept.map(String) : [];
  } catch {
    return [];
  }
}

export function Announcements() {
  const [all, setAll] = useState<Announcement[]>([]);
  useEffect(() => {
    let live = true;
    api.billing.announcements().then(
      (next) => {
        if (!live) return;
        const read = readNotes();
        setAll(next.filter((each) => each.kind === 'banner' || !read.includes(each.id)));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const putAway = (id: string) => {
    try {
      localStorage.setItem(KEY, JSON.stringify([...readNotes(), id].slice(-50)));
    } catch {
      // A browser that keeps nothing shows it again on the next page.
    }
    setAll((now) => now.filter((each) => each.id !== id));
  };
  if (all.length === 0) return null;
  return (
    <div className="news-list no-print">
      {all.map((each) => (
        <AnnouncementLine key={each.id} item={each} onPutAway={putAway} />
      ))}
    </div>
  );
}

export function AnnouncementLine({
  item,
  onPutAway,
}: {
  item: Announcement;
  onPutAway: (id: string) => void;
}) {
  if (item.kind === 'banner')
    return (
      <section className="plan-banner no-print news" aria-label="From Dip Ledger">
        <div>
          <strong>{item.title}</strong>
          <p>{item.body}</p>
        </div>
      </section>
    );
  return (
    <section className="plan-banner no-print news" aria-label="New in Dip Ledger">
      <details>
        <summary>New in Dip Ledger: {item.title}</summary>
        <p>{item.body}</p>
      </details>
      <button type="button" className="btn alt" onClick={() => onPutAway(item.id)}>
        Put away
      </button>
    </section>
  );
}
