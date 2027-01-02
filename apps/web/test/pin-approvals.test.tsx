import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { PinApprovalItem } from '@dip-ledger/contracts';
import { NotMeForm, PinApprovalsTable } from '../components/pin-approvals';

const item: PinApprovalItem = {
  id: 'a1',
  kind: 'shop_void',
  about: 'Receipt KJ-01-000123',
  amountKobo: '335000',
  askedByName: 'Musa Bello',
  stationName: 'Kaduna Road',
  deviceName: 'Phone 1',
  approvedAt: '2027-01-02T09:00:00.000Z',
  receivedAt: '2027-01-02T09:01:00.000Z',
  notMe: null,
};

it('POS-09 the list says what, how much, who asked, where and when, with "This was not me"', () => {
  const html = renderToStaticMarkup(<PinApprovalsTable items={[item]} onNotMe={() => {}} />);
  for (const text of [
    'Shop sale voided',
    'Receipt KJ-01-000123',
    '₦3,350.00',
    'Musa Bello',
    'Kaduna Road, Phone 1',
    'This was not me',
  ])
    expect(html).toContain(text);
});

it('POS-09 one the manager denied shows that, and can not be denied again', () => {
  const denied = { ...item, notMe: { at: '2027-01-02T10:00:00.000Z', note: 'At home' } };
  const html = renderToStaticMarkup(<PinApprovalsTable items={[denied]} onNotMe={() => {}} />);
  expect(html).toContain('You said it was not you');
  expect(html).toContain('At home');
  expect(html).not.toContain('This was not me');
});

it('POS-09 before "This was not me" the page says what it does', () => {
  const html = renderToStaticMarkup(
    <NotMeForm item={item} onSubmit={() => {}} onCancel={() => {}} />,
  );
  expect(html).toContain('The owner is told and the record is marked');
  expect(html).toContain('No money or stock changes');
});
