import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NearExpiryList, ReorderList, ReorderRow } from '@dip-ledger/contracts';
import { NearExpiryTable, NearExpiryWindow, ReorderTable } from '../components/stock-alerts';
import { nearExpiryDaysOf, reorderText } from '../lib/stock-alerts';
import { stockApi } from '../lib/stock-api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);

const water = (more: Partial<ReorderRow> = {}): ReorderRow => ({
  productId: uuid(11),
  productName: 'Eva water 75cl',
  unit: 'bottle',
  onHandMilli: '3000',
  reorderLevelMilli: '12000',
  targetLevelMilli: '24000',
  incomingMilli: '0',
  packName: 'Pack of 12',
  packFactorMilli: '12000',
  suggestedPacks: '2',
  suggestedBaseMilli: '24000',
  lastSupplierId: uuid(30),
  lastSupplierName: 'Eva Distributors',
  ...more,
});

describe('the reorder list', () => {
  it('INV-08 suggests whole packs from the last receipt, or the base unit when none', () => {
    expect(reorderText(water())).toBe('2 × Pack of 12 (24 bottles)');
    expect(
      reorderText(
        water({
          unit: 'loaf',
          packName: 'loaf',
          packFactorMilli: '1000',
          suggestedPacks: '10',
          suggestedBaseMilli: '10000',
        }),
      ),
    ).toBe('10 loaves');
  });

  it('INV-08 shows the items, says how many are left out while counted, and shows no cost', () => {
    const list: ReorderList = { stationId: STATION, rows: [water()], beingCounted: 2 };
    const html = renderToStaticMarkup(<ReorderTable list={list} />);
    expect(html).toContain('Eva water 75cl');
    expect(html).toContain('2 × Pack of 12 (24 bottles)');
    expect(html).toContain('Eva Distributors');
    expect(html).toContain('2 items are being counted');
    expect(html).not.toContain('On the way here');
    expect(html).not.toContain('₦');
    const empty = renderToStaticMarkup(
      <ReorderTable list={{ stationId: STATION, rows: [], beingCounted: 0 }} />,
    );
    expect(empty).toContain('No item is at or below its reorder level');
  });

  it('INV-08 shows goods on the way here when any are', () => {
    const list: ReorderList = {
      stationId: STATION,
      rows: [water({ incomingMilli: '6000' })],
      beingCounted: 0,
    };
    const html = renderToStaticMarkup(<ReorderTable list={list} />);
    expect(html).toContain('On the way here');
    expect(html).toContain('6 bottles');
  });
});

describe('near expiry', () => {
  it('INV-09 lists batches with their expiry and marks the expired ones', () => {
    const list: NearExpiryList = {
      stationId: STATION,
      today: '2026-12-30',
      days: 30,
      rows: [
        {
          productId: uuid(11),
          productName: 'Eva water 75cl',
          unit: 'bottle',
          batchNo: 'B-1',
          expiresOn: '2026-12-29',
          remainingMilli: '4000',
          expired: true,
        },
        {
          productId: uuid(12),
          productName: 'Yoghurt',
          unit: 'cup',
          batchNo: null,
          expiresOn: '2027-01-10',
          remainingMilli: '6000',
          expired: false,
        },
      ],
    };
    const html = renderToStaticMarkup(<NearExpiryTable list={list} />);
    expect(html).toContain('B-1');
    expect(html).toContain('Tuesday 29 December 2026');
    // Each row is shown once in the table and once in the phone layout; only B-1 has expired.
    expect(html.match(/>Expired</g)?.length).toBe(html.match(/B-1/g)?.length);
    expect(html).toContain('Yoghurt');
    expect(html).toContain('4 bottles');
    const empty = renderToStaticMarkup(<NearExpiryTable list={{ ...list, rows: [] }} />);
    expect(empty).toContain('No batch in stock expires within 30 days.');
  });

  it('INV-09 only someone with company settings may change the window, in whole days 1 to 365', () => {
    const shown = renderToStaticMarkup(
      <NearExpiryWindow days={30} mayChange onChange={async () => true} />,
    );
    expect(shown).toContain('30 days.');
    expect(shown).toContain('Change the window');
    const read = renderToStaticMarkup(
      <NearExpiryWindow days={30} mayChange={false} onChange={async () => true} />,
    );
    expect(read).not.toContain('Change the window');
    expect(nearExpiryDaysOf(' 45 ')).toBe(45);
    expect(() => nearExpiryDaysOf('0')).toThrow('from 1 to 365');
    expect(() => nearExpiryDaysOf('366')).toThrow();
    expect(() => nearExpiryDaysOf('2.5')).toThrow();
  });

  it('INV-08, INV-09 the calls go to the reorder, near-expiry and settings routes', async () => {
    const calls: string[] = [];
    const json = async <T,>(method: string, path: string, body?: unknown): Promise<T> => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      return {} as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.reorder(STATION);
    await api.nearExpiry(STATION);
    await api.alertSettings();
    await api.setAlertSettings(45);
    expect(calls).toEqual([
      `GET /mart/reorder?stationId=${STATION}`,
      `GET /mart/near-expiry?stationId=${STATION}`,
      'GET /mart/stock-alert-settings',
      'PATCH /mart/stock-alert-settings {"nearExpiryDays":45}',
    ]);
  });
});
