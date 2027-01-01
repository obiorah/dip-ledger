import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { StationLicence } from '@dip-ledger/contracts';
import { LicenceView, licenceProblem } from '../components/licence';

const html = (over: Partial<StationLicence>) =>
  renderToStaticMarkup(
    <LicenceView
      stationId="s1"
      act={() => Promise.resolve(true)}
      licence={{
        status: 'unverified',
        reason: null,
        uploadedAt: null,
        decidedAt: null,
        mayUpload: true,
        ...over,
      }}
    />,
  );

it('ONB-06 says where the licence stands, and that nothing waits for it', () => {
  expect(html({})).toContain('You can use everything meanwhile');
  const rejected = html({ status: 'rejected', reason: 'It has expired' });
  expect(rejected).toContain('It has expired. Send another file.');
  expect(rejected).toContain('type="file"');
  expect(html({ status: 'pending', uploadedAt: '2027-01-02T09:00:00Z' })).toContain(
    'We email you when it is checked',
  );
  expect(html({ status: 'verified', mayUpload: false })).not.toContain('type="file"');
});

it('ONB-06 stops a file that is too large or of another kind before it is sent', () => {
  expect(licenceProblem({ type: 'application/pdf', size: 10 * 1024 * 1024 })).toBeNull();
  expect(licenceProblem({ type: 'application/pdf', size: 10 * 1024 * 1024 + 1 })).toMatch(/10 MB/);
  expect(licenceProblem({ type: 'image/heic', size: 5 })).toMatch(/PDF/);
});
