import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DocumentItem } from '@dip-ledger/contracts';
import { MAX_PHOTO_BYTES } from '@dip-ledger/domain';
import { createApi, type Fetch } from '../lib/api';
import {
  checkedPhoto,
  PHOTO_TOO_LARGE,
  PHOTO_UNREADABLE,
  storeTerminalPhoto,
  type PhotoSender,
} from '../lib/photo';
import {
  DipPhoto,
  loadDipPhotos,
  loadShiftPhotos,
  PhotoGallery,
  photoCaption,
} from '../components/shift-photos';

const SHIFT = '00000000-0000-4000-8000-000000000001';
const TERMINAL = '00000000-0000-4000-8000-000000000002';
const NOZZLE = '00000000-0000-4000-8000-000000000003';
const PHOTO = '00000000-0000-4000-8000-000000000004';
const input = {
  id: PHOTO,
  docType: 'terminal_summary' as const,
  entityId: TERMINAL,
  nozzleId: null,
  contentType: 'image/jpeg' as const,
  sizeBytes: 3,
};
const item = (more: Partial<DocumentItem> = {}): DocumentItem => ({
  id: PHOTO,
  docType: 'terminal_summary',
  entityId: TERMINAL,
  nozzleId: null,
  sizeBytes: '3',
  storedAt: '2026-12-27T09:00:00Z',
  url: 'http://files.test/signed?x=1',
  ...more,
});
const names = {
  nozzles: [{ nozzleId: NOZZLE, label: 'Pump 1 A' }],
  terminals: [{ id: TERMINAL, label: 'POS 1' }],
};

describe('NFR-22 photos in the back office', () => {
  it('NFR-22 SHF-13 sends a slip photo to its upload link with the signed headers, then says it is stored', async () => {
    const fetch = vi.fn<Fetch>(async (url) =>
      String(url).endsWith('/documents/uploads')
        ? Response.json({
            status: 'upload',
            uploadUrl: 'http://files.test/put',
            headers: { 'content-type': 'image/jpeg', 'content-length': '3' },
          })
        : new Response(null, { status: url === 'http://files.test/put' ? 200 : 204 }),
    );
    const photo = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' });
    await createApi('http://api.test', fetch).storeDocument(input, photo);
    const calls = fetch.mock.calls.map(([url, init]) => [url, init?.method]);
    expect(calls).toEqual([
      ['http://api.test/documents/uploads', 'POST'],
      ['http://files.test/put', 'PUT'],
      ['http://api.test/documents/stored', 'POST'],
    ]);
    expect(fetch.mock.calls[1]![1]).toMatchObject({
      headers: { 'content-type': 'image/jpeg', 'content-length': '3' },
      body: photo,
    });
    expect(JSON.parse(fetch.mock.calls[2]![1]!.body as string)).toEqual(input);
  });

  it('NFR-22 a photo already kept is not sent again, and a failed upload is said', async () => {
    const kept = vi.fn<Fetch>(async (url) =>
      String(url).endsWith('/uploads')
        ? Response.json({ status: 'stored' })
        : new Response(null, { status: 204 }),
    );
    await createApi('http://api.test', kept).storeDocument(input, new Blob(['abc']));
    expect(kept.mock.calls.map(([url]) => url)).toEqual([
      'http://api.test/documents/uploads',
      'http://api.test/documents/stored',
    ]);

    const failing = vi.fn<Fetch>(async (url) =>
      String(url).endsWith('/uploads')
        ? Response.json({ status: 'upload', uploadUrl: 'http://files.test/put', headers: {} })
        : new Response(null, { status: 403 }),
    );
    await expect(
      createApi('http://api.test', failing).storeDocument(input, new Blob(['abc'])),
    ).rejects.toThrow('The photo could not be uploaded.');
    expect(failing).toHaveBeenCalledTimes(2);
  });

  it('NFR-22 refuses an empty photo and one still above the limit once made smaller', () => {
    expect(checkedPhoto(null)).toEqual({ problem: PHOTO_UNREADABLE });
    expect(checkedPhoto(new Blob([]))).toEqual({ problem: PHOTO_UNREADABLE });
    expect(checkedPhoto(new Blob([new Uint8Array(MAX_PHOTO_BYTES + 1)]))).toEqual({
      problem: PHOTO_TOO_LARGE,
    });
    const fine = new Blob([new Uint8Array(10)]);
    expect(checkedPhoto(fine)).toEqual({ blob: fine });
  });

  it('SHF-13 keeps the compressed slip photo with the total just saved, under a new id', async () => {
    const storeDocument = vi.fn<PhotoSender['storeDocument']>(async () => undefined);
    const small = new Blob([new Uint8Array(3)], { type: 'image/jpeg' });
    await storeTerminalPhoto(
      { storeDocument },
      TERMINAL,
      new File(['original'], 'slip.png'),
      async () => ({ blob: small }),
      () => PHOTO,
    );
    expect(storeDocument).toHaveBeenCalledWith(input, small);

    await expect(
      storeTerminalPhoto({ storeDocument }, TERMINAL, new File(['x'], 'notes.txt'), async () => ({
        problem: PHOTO_UNREADABLE,
      })),
    ).rejects.toThrow(PHOTO_UNREADABLE);
    expect(storeDocument).toHaveBeenCalledTimes(1);
  });

  it('SHF-01 SHF-13 asks for the meter photos of the shift and the slips of its terminals', async () => {
    const documents = vi.fn(async (docType: DocumentItem['docType'], entityId: string) => ({
      documents:
        docType === 'meter_photo'
          ? [item({ id: 'm', docType, entityId, nozzleId: NOZZLE })]
          : [item({ entityId })],
    }));
    const photos = await loadShiftPhotos(
      SHIFT,
      { nozzles: names.nozzles, terminals: [...names.terminals, { label: 'Older server' }] },
      documents,
    );
    expect(documents.mock.calls).toEqual([
      ['meter_photo', SHIFT],
      ['terminal_summary', TERMINAL],
    ]);
    expect(photos.map((photo) => photo.caption)).toEqual([
      'Opening meter, Pump 1 A',
      'Slip of POS 1',
    ]);

    documents.mockClear();
    await loadShiftPhotos(null, names, documents);
    expect(documents.mock.calls).toEqual([['terminal_summary', TERMINAL]]);
  });

  it('NFR-22 shows each photo through its short-lived link, and says when there are none', () => {
    expect(photoCaption(item({ docType: 'meter_photo', nozzleId: 'gone' }), names)).toBe(
      'Opening meter, a nozzle no longer listed',
    );
    const html = renderToStaticMarkup(
      <PhotoGallery photos={[{ item: item(), caption: 'Slip of POS 1' }]} />,
    );
    expect(html).toContain('href="http://files.test/signed?x=1"');
    expect(html).toContain('alt="Slip of POS 1"');
    expect(renderToStaticMarkup(<PhotoGallery photos={[]} />)).toContain(
      'No photos were kept with this shift.',
    );
  });

  it('WET-01 loads the photo of a dip only when asked', async () => {
    const documents = vi.fn(async (docType: DocumentItem['docType'], entityId: string) => ({
      documents: [item({ id: 'd', docType, entityId, nozzleId: null })],
    }));
    const html = renderToStaticMarkup(
      <DipPhoto dipId={SHIFT} label="closing dip" documents={documents} />,
    );
    // Nothing is asked for until the button is pressed.
    expect(html).toContain('aria-label="See the photo of the closing dip"');
    expect(documents).not.toHaveBeenCalled();
    expect((await loadDipPhotos(SHIFT, documents)).map((each) => each.id)).toEqual(['d']);
    expect(documents).toHaveBeenCalledWith('dip_photo', SHIFT);
    expect(photoCaption(item({ docType: 'dip_photo', nozzleId: null }), names)).toBe('Dipstick');
  });
});
