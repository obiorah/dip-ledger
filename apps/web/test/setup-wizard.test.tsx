import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SETUP_STEPS, type SetupProgress } from '@dip-ledger/domain';
import { BusinessForm } from '../components/BusinessForm';
import { ChecklistCard, SETUP_GUIDE } from '../components/setup-checklist';

const progress = (done: readonly string[], dismissed: readonly string[] = []): SetupProgress => ({
  open: SETUP_STEPS.some((key) => !done.includes(key) && !dismissed.includes(key)),
  steps: SETUP_STEPS.map((key) => ({
    key,
    done: done.includes(key),
    dismissed: dismissed.includes(key),
    missing: done.includes(key) ? null : `missing ${key}`,
    videoUrl: null,
  })),
});

it('ONB-04 Home lists every step, what is missing, and continues at the first one open', () => {
  const html = renderToStaticMarkup(
    <ChecklistCard progress={progress(['business'], ['stations'])} />,
  );
  for (const { title } of Object.values(SETUP_GUIDE)) expect(html).toContain(title);
  expect(html).toContain('2 of 9 steps done');
  expect(html).toMatch(/class="btn" href="\/setup\?step=tanks"/);
  expect(html).toContain('missing tanks');
  expect(html).not.toContain('missing stations');
});

it('ONB-04 the checklist is gone once every step is done or put away, and before it has loaded', () => {
  expect(renderToStaticMarkup(<ChecklistCard progress={null} />)).toBe('');
  expect(
    renderToStaticMarkup(
      <ChecklistCard
        progress={progress(
          SETUP_STEPS.filter((key) => key !== 'catalogue'),
          ['catalogue'],
        )}
      />,
    ),
  ).toBe('');
});

it('ONB-04 every step has a guide in words', () => {
  for (const key of SETUP_STEPS) expect(SETUP_GUIDE[key].guide.length).toBeGreaterThan(0);
});

it('ONB-03 the business step asks for the RC number, TIN, address and logo', () => {
  const html = renderToStaticMarkup(
    <BusinessForm
      details={{
        name: 'Obi Fuels',
        address: null,
        rcNumber: 'RC 1',
        tin: null,
        logoUrl: null,
        tradingDayStart: '06:00',
        nextDayStart: null,
        tradingDays: '06:00',
        currencyDisplay: 'symbol',
        receiptFooter: null,
        deviceIdleMinutes: 5,
      }}
      onSubmit={() => undefined}
    />,
  );
  for (const label of ['Name of the business', 'RC number', 'TIN', 'Address', 'Logo'])
    expect(html).toContain(label);
  expect(html).toContain('value="RC 1"');
});

it('ONB-03 a new business goes from sign-up to the wizard', () => {
  expect(readFileSync('app/sign-up/page.tsx', 'utf8')).toContain("router.replace('/setup')");
});
