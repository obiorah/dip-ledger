// PLT-14, PLT-07: the trading day, receipts and the idle time on the Settings page.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DaySettingsForm } from '../components/DaySettings';
import { createApi } from '../lib/api';
import { barredPage, menuFor } from '../lib/session';
import type { Me } from '../lib/api';
import type { CompanyDetails } from '../lib/setup';

const details: CompanyDetails = {
  name: 'Obi Fuels',
  address: null,
  rcNumber: null,
  tin: null,
  logoUrl: null,
  tradingDayStart: '06:00',
  nextDayStart: null,
  tradingDays: '06:00',
  currencyDisplay: 'code',
  receiptFooter: 'Thank you, come again',
  deviceIdleMinutes: 12,
};
const form = (more: Partial<CompanyDetails> = {}) =>
  renderToStaticMarkup(
    <DaySettingsForm details={{ ...details, ...more }} onSubmit={() => undefined} />,
  );

it('PLT-14 PLT-07 the owner sets day start, currency, receipt footer and idle time', () => {
  const html = form();
  expect(html).toContain('type="time"');
  expect(html).toContain('value="06:00"');
  expect(html).toContain('<option value="code" selected="">NGN 1,250.00</option>');
  expect(html).toContain('Thank you, come again</textarea>');
  expect(html).toMatch(/type="number"[^>]*min="1"[^>]*max="240"[^>]*value="12"/);
});

it('PLT-14 beside the day start it says when a new one counts, and which is to come', () => {
  expect(form()).toContain(
    'A new time counts from the next trading day. Today keeps its start, and no old record moves to another day.',
  );
  const coming = form({ nextDayStart: { from: '2027-01-03', start: '08:00' } });
  expect(coming).toContain('value="08:00"');
  expect(coming).toContain('Now 06:00; 08:00 from Sunday 3 January 2027.');
});

it('ROLE-02 a storekeeper has no Mart page, and no permission’s name is shown to anyone', async () => {
  const keeper: Me = {
    user: { id: 'u', name: 'Musa', email: null },
    activeTenantId: 't',
    membershipId: 'm',
    businesses: [],
    roles: [{ role: 'storekeeper', stationId: 's' }],
    permissions: { 'reports.station.view': ['s'], 'purchase.order.create': ['s'] },
  };
  expect(barredPage(keeper, '/mart')?.label).toBe('Mart');
  const shown = menuFor(keeper, '/').groups.flatMap(({ items }) => items.map(({ href }) => href));
  expect(shown).toContain('/stock');
  expect(shown).not.toContain('/mart');
  const api = createApi('http://api.test', async () =>
    Response.json(
      { code: 'PERMISSION_DENIED', message: 'Missing permission station.setup' },
      { status: 403 },
    ),
  );
  await expect(api.stations()).rejects.toThrow('You do not have permission to do that.');
});
