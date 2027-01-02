import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { BusinessExport } from '@dip-ledger/contracts';
import { AllRecordsView } from '../components/all-records';

const html = (...exports: Partial<BusinessExport>[]) =>
  renderToStaticMarkup(
    <AllRecordsView
      exports={exports.map((one, n) => ({
        id: String(n),
        requestedBy: 'Amaka Obi',
        requestedAt: '2027-01-02T08:00:00Z',
        status: 'pending',
        expiresAt: null,
        ...one,
      }))}
      act={() => Promise.resolve(true)}
    />,
  );

it('NFR-08 an owner can have all records made into a file, one at a time', () => {
  expect(html()).toContain('Make the file');
  expect(html({})).toContain('Being made');
  expect(html({})).not.toContain('Make the file');
});

it('NFR-08 offers a ready file until its last day, and says when one was deleted', () => {
  const page = html(
    { status: 'ready', expiresAt: '2027-01-09T08:00:00Z' },
    { status: 'expired', expiresAt: '2027-01-01T08:00:00Z' },
  );
  expect(page).toContain('2 Jan 2027, 9:00 am, Amaka Obi: Ready until 9 Jan 2027, 9:00 am.');
  expect(page.split('Download').length - 1).toBe(1);
  expect(page).toContain('Deleted after 7 days.');
});
