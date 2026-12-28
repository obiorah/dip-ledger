// NFR-22, SHF-01, SHF-13: the photos kept with a shift report: the opening meters and the terminals' slips.
// They load only when asked for, each through a short-lived link from the API.
import { useState } from 'react';
import type { DocumentItem } from '@dip-ledger/contracts';
import { formatLagos } from '../lib/time';
import { api } from './api-client';
import { errorText } from './useData';
import { ErrorNote, Loading } from './ui';

/** One photo and what it shows. */
export interface ShownPhoto {
  item: DocumentItem;
  caption: string;
}

/** The terminals and nozzles of a report, by id, to say what each photo shows. */
export interface PhotoNames {
  nozzles: { nozzleId: string; label: string }[];
  terminals: { id?: string; label: string }[];
}

/** SHF-01: "Opening meter, Pump 1 A"; SHF-13: "Slip of POS 1". */
export function photoCaption(item: DocumentItem, names: PhotoNames): string {
  if (item.docType === 'meter_photo') {
    const nozzle = names.nozzles.find((each) => each.nozzleId === item.nozzleId);
    return `Opening meter, ${nozzle?.label ?? 'a nozzle no longer listed'}`;
  }
  if (item.docType === 'dip_photo') return 'Dipstick';
  const terminal = names.terminals.find((each) => each.id === item.entityId);
  return `Slip of ${terminal?.label ?? 'a terminal'}`;
}

/** The photos, each opening full size in a new tab. */
export function PhotoGallery({ photos }: { photos: ShownPhoto[] }) {
  if (photos.length === 0) return <p className="muted sm">No photos were kept with this shift.</p>;
  return (
    <ul className="photo-list">
      {photos.map(({ item, caption }) => (
        <li key={item.id}>
          <a href={item.url} target="_blank" rel="noreferrer">
            {/* The link is short-lived and signed: it is shown as it is, not through Next's optimiser. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.url} alt={caption} width={160} loading="lazy" />
          </a>
          <span className="sm">{caption}</span>
          <span className="muted sm block">{formatLagos(item.storedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Asks for every photo of a shift: its meter photos, and the slips of its own terminals. */
export async function loadShiftPhotos(
  shiftId: string | null,
  names: PhotoNames,
  documents: typeof api.documents = api.documents,
): Promise<ShownPhoto[]> {
  const lists = await Promise.all([
    shiftId ? documents('meter_photo', shiftId) : Promise.resolve({ documents: [] }),
    ...names.terminals.flatMap((terminal) =>
      terminal.id ? [documents('terminal_summary', terminal.id)] : [],
    ),
  ]);
  return lists
    .flatMap((list) => list.documents)
    .map((item) => ({ item, caption: photoCaption(item, names) }));
}

/** NFR-22: a button that shows the photos of a shift, or of the day's station-wide terminals. */
export function SeePhotos({ shiftId, names }: { shiftId: string | null; names: PhotoNames }) {
  const [state, setState] = useState<
    | { kind: 'closed' }
    | { kind: 'loading' }
    | { kind: 'failed'; text: string }
    | { kind: 'shown'; photos: ShownPhoto[] }
  >({ kind: 'closed' });
  const load = async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'shown', photos: await loadShiftPhotos(shiftId, names) });
    } catch (failure) {
      setState({ kind: 'failed', text: errorText(failure) });
    }
  };
  if (state.kind === 'closed') {
    return (
      <button type="button" className="btn alt no-print" onClick={load}>
        See photos
      </button>
    );
  }
  return (
    <section className="shift-photos no-print" aria-label="Photos">
      <h3>Photos</h3>
      {state.kind === 'loading' ? <Loading lines={2} label="Loading the photos" /> : null}
      {state.kind === 'failed' ? (
        <ErrorNote>
          <p>{state.text}</p>
          <button type="button" className="btn alt" onClick={load}>
            Try again
          </button>
        </ErrorNote>
      ) : null}
      {state.kind === 'shown' ? (
        <>
          <PhotoGallery photos={state.photos} />
          <p className="muted sm">
            Links to the photos last 5 minutes.{' '}
            <button type="button" className="btn alt" onClick={load}>
              Load again
            </button>
          </p>
        </>
      ) : null}
    </section>
  );
}

/** WET-01: the kept photos of one dip. */
export async function loadDipPhotos(
  dipId: string,
  documents: typeof api.documents = api.documents,
): Promise<DocumentItem[]> {
  return (await documents('dip_photo', dipId)).documents;
}

/**
 * WET-01, NFR-22: the photo of a dip beside its figure on the Tanks page. It loads only when asked for,
 * through a short-lived link, and opens full size in a new tab.
 */
export function DipPhoto({
  dipId,
  label,
  documents = api.documents,
}: {
  dipId: string;
  /** "opening dip" or "closing dip", for the button's name. */
  label: string;
  documents?: typeof api.documents;
}) {
  const [state, setState] = useState<
    | { kind: 'closed' }
    | { kind: 'loading' }
    | { kind: 'failed'; text: string }
    | { kind: 'shown'; items: DocumentItem[] }
  >({ kind: 'closed' });
  const load = async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'shown', items: await loadDipPhotos(dipId, documents) });
    } catch (failure) {
      setState({ kind: 'failed', text: errorText(failure) });
    }
  };
  if (state.kind === 'shown')
    return (
      <span className="dip-photo no-print">
        {state.items.map((item) => (
          <a key={item.id} href={item.url} target="_blank" rel="noreferrer">
            {/* The link is short-lived and signed: it is shown as it is, not through Next's optimiser. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={item.url} alt={`Photo of the ${label}`} width={64} loading="lazy" />
          </a>
        ))}
      </span>
    );
  return (
    <span className="dip-photo no-print">
      <button
        type="button"
        className="btn alt sm"
        aria-label={`See the photo of the ${label}`}
        disabled={state.kind === 'loading'}
        onClick={load}
      >
        {state.kind === 'loading' ? 'Loading…' : 'Photo'}
      </button>
      {state.kind === 'failed' ? <span className="sm error-text block">{state.text}</span> : null}
    </span>
  );
}
