// RPT-07: what the report page says before there is anything to report. Drawn once, without a browser, so what it
// would load is given to it.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import ReportPage from '../app/(office)/reports/[key]/page';

const office = vi.hoisted(() => ({ stations: [] as { id: string; name: string }[] }));

vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  use: () => ({ key: 'payment-mix' }),
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: () => undefined }),
  usePathname: () => '/reports/payment-mix',
}));
vi.mock('../components/BackOffice', () => ({
  useOffice: () => ({ me: { permissions: {} }, tradingDayStart: '06:00', ...office }),
}));

it('RPT-07 a business without a station is told to add one, not that its role is too small', () => {
  const page = () => renderToStaticMarkup(<ReportPage params={Promise.resolve({ key: '' })} />);
  expect(page()).toContain('Add a station first');
  office.stations = [{ id: 'a', name: 'Ikeja' }];
  expect(page()).not.toContain('Add a station first');
});
