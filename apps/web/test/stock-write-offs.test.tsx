import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  NotificationItem,
  StockAdjustmentLimitRow,
  StockWriteOffRow,
} from '@dip-ledger/contracts';
import {
  AdjustmentLimitCard,
  WriteOffPanel,
  WriteOffSetup,
  WriteOffTable,
} from '../components/stock-write-offs';
import { pageFor } from '../components/notifications';
import { NO_WRITE_OFF, limitKoboOf, writeOffInputOf } from '../lib/stock-write-offs';
import { stockApi } from '../lib/stock-api';
import type { Me } from '../lib/api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(1);
const WATER = uuid(11);

const row = (more: Partial<StockWriteOffRow> = {}): StockWriteOffRow => ({
  id: uuid(60),
  stationId: STATION,
  stationName: 'Ikeja',
  productId: WATER,
  productName: 'Table water 75cl',
  unit: 'bottle',
  quantityMilli: '3000',
  reason: 'damaged',
  note: null,
  fromReturn: false,
  status: 'pending_approval',
  requestedAt: '2026-12-30T09:00:00Z',
  requestedBy: 'u1',
  requestedByName: 'Chidi',
  decidedAt: null,
  decidedByName: null,
  decisionNote: null,
  valueKobo: null,
  costMissing: false,
  photoId: null,
  mayDecide: false,
  ...more,
});
const limit = (more: Partial<StockAdjustmentLimitRow> = {}): StockAdjustmentLimitRow => ({
  stationId: STATION,
  limitKobo: '2000000',
  set: false,
  effectiveFrom: null,
  setByName: null,
  ...more,
});
const noop = async () => true;

describe('asking for a write-off', () => {
  it('INV-07 the form becomes a write-off in the base unit; "Other" needs a note; nothing is not a quantity', () => {
    const form = { productId: WATER, quantity: '2.5', reason: 'expired' as const, note: ' old ' };
    expect(writeOffInputOf(STATION, form, 'bottle', () => uuid(70))).toEqual({
      id: uuid(70),
      stationId: STATION,
      productId: WATER,
      quantityMilli: '2500',
      reason: 'expired',
      note: 'old',
    });
    expect(() => writeOffInputOf(STATION, NO_WRITE_OFF, 'bottle', () => uuid(70))).toThrow(
      'Choose the item.',
    );
    expect(() =>
      writeOffInputOf(STATION, { ...form, quantity: '0' }, 'bottle', () => uuid(70)),
    ).toThrow('bottle');
    expect(() =>
      writeOffInputOf(STATION, { ...form, reason: 'other', note: '' }, 'bottle', () => uuid(70)),
    ).toThrow('Say what happened.');
  });

  it('INV-06 INV-07 the form says which write-offs wait, with the station’s own limit', () => {
    const html = renderToStaticMarkup(
      <WriteOffSetup
        stationId={STATION}
        items={[
          { id: WATER, name: 'Table water 75cl', unit: 'bottle', trackExpiry: false, packs: [] },
        ]}
        limit={limit({ limitKobo: '3000000', set: true })}
        onRequest={noop}
      />,
    );
    expect(html).toContain('₦30,000.00');
    expect(html).toContain('Theft');
    expect(html).toContain('Used at the station');
  });
});

describe('the write-offs list and panel', () => {
  it('INV-07 BR-MRT-01 the value shows only when the server sends it; a missing cost shows to all', () => {
    const plain = renderToStaticMarkup(
      <WriteOffTable rows={[row()]} openId={null} onOpen={() => undefined} />,
    );
    expect(plain).not.toContain('Value');
    const valued = renderToStaticMarkup(
      <WriteOffTable
        rows={[row({ valueKobo: '45000' }), row({ id: uuid(61), costMissing: true })]}
        openId={null}
        onOpen={() => undefined}
      />,
    );
    expect(valued).toContain('₦450.00');
    expect(valued).toContain('Cost missing');
  });

  it('INV-07 ROLE-03 approve and reject only for a decider; others are told who decides', () => {
    const decider = renderToStaticMarkup(
      <WriteOffPanel
        writeOff={row({ mayDecide: true })}
        onClose={() => undefined}
        onDecide={noop}
      />,
    );
    expect(decider).toContain('Approve: take it off stock');
    expect(decider).toContain('Reject: stock stays as it is');
    const asker = renderToStaticMarkup(
      <WriteOffPanel writeOff={row()} onClose={() => undefined} onDecide={noop} />,
    );
    expect(asker).not.toContain('Approve:');
    expect(asker).toContain('Someone who did not ask for it');
  });

  it('INV-07 POS-09 a damaged return says it never came back into stock', () => {
    const html = renderToStaticMarkup(
      <WriteOffPanel
        writeOff={row({ fromReturn: true, status: 'posted', decidedAt: '2026-12-30T10:00:00Z' })}
        onClose={() => undefined}
        onDecide={noop}
      />,
    );
    expect(html).toContain('returned damaged at the till');
    expect(html).toContain('takes nothing off the shelves');
  });

  it('INV-07 the photo of the goods taken on the phone is offered when there is one', () => {
    const panel = (photoId: string | null) =>
      renderToStaticMarkup(
        <WriteOffPanel writeOff={row({ photoId })} onClose={() => undefined} onDecide={noop} />,
      );
    expect(panel(uuid(70))).toContain('See the photo');
    expect(panel(null)).not.toContain('See the photo');
  });
});

describe('the station’s adjustment limit', () => {
  it('INV-06 an owner changes it in naira; approvers only see it', () => {
    expect(limitKoboOf('30,000')).toBe('3000000');
    expect(() => limitKoboOf('0')).toThrow('more than nothing');
    const owner = renderToStaticMarkup(
      <AdjustmentLimitCard limit={limit()} mayChange onChange={noop} />,
    );
    expect(owner).toContain('₦20,000.00');
    expect(owner).toContain('the standard limit');
    expect(owner).toContain('Change the limit');
    const manager = renderToStaticMarkup(
      <AdjustmentLimitCard
        limit={limit({ limitKobo: '3000000', set: true, setByName: 'Ngozi' })}
        mayChange={false}
        onChange={noop}
      />,
    );
    expect(manager).toContain('₦30,000.00');
    expect(manager).toContain('by Ngozi');
    expect(manager).not.toContain('Change the limit');
  });
});

describe('the write-offs reach the API', () => {
  it('INV-06 INV-07 the write-offs, those to approve and the limit are asked for at the chosen station', async () => {
    const calls: string[] = [];
    const json = async <T,>(method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      return [] as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.writeOffs(STATION);
    await api.writeOffsToApprove(STATION);
    await api.writeOff(uuid(60), true);
    await api.decideWriteOff(uuid(60), 'reject', 'Not broken');
    await api.adjustmentLimit(STATION);
    await api.setAdjustmentLimit(STATION, '3000000');
    expect(calls).toEqual([
      `GET /mart/write-offs?stationId=${STATION}`,
      `GET /mart/write-offs/to-approve?stationId=${STATION}`,
      `GET /mart/write-offs/${uuid(60)}/review`,
      `POST /mart/write-offs/${uuid(60)}/decide {"decision":"reject","note":"Not broken"}`,
      `GET /mart/adjustment-limit?stationId=${STATION}`,
      `PUT /mart/adjustment-limit {"stationId":"${STATION}","limitKobo":"3000000"}`,
    ]);
  });

  it('INV-07 a write-off’s notification opens it on Shop stock’s write-offs', () => {
    const me: Me = {
      user: { id: 'u', name: 'Adaeze', email: null },
      activeTenantId: 't',
      membershipId: 'm',
      businesses: [],
      roles: [],
      permissions: { 'stock.adjustment.approve': 'all' },
    };
    const notification = {
      id: 'n1',
      type: 'approval_requested',
      title: 'Write-off to approve',
      body: '',
      detail: null,
      stationId: STATION,
      entityType: 'stock_write_off',
      entityId: uuid(60),
      tradingDay: null,
      createdAt: '2026-12-30T09:00:00Z',
      readAt: null,
    } as unknown as NotificationItem;
    expect(pageFor(me, notification)).toBe(
      `/stock?tab=write-offs&station=${STATION}&writeOff=${uuid(60)}`,
    );
    expect(pageFor({ ...me, permissions: {} }, notification)).toBeNull();
  });
});
