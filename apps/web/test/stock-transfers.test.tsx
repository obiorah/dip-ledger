import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { NotificationItem, StockLevelRow, StockTransferRow } from '@dip-ledger/contracts';
import {
  OnTheWayHere,
  TransferPanel,
  TransferSetup,
  TransferTable,
} from '../components/stock-transfers';
import { StockLevelTable } from '../components/stock-receipts';
import { pageFor } from '../components/notifications';
import {
  NO_TRANSFER,
  arrivalDiffers,
  arrivalInputOf,
  arrivalQuestions,
  transferInputOf,
} from '../lib/stock-transfers';
import { stockApi } from '../lib/stock-api';
import type { Me } from '../lib/api';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const HERE = uuid(1);
const IKEJA = uuid(2);
const WATER = uuid(11);
const BREAD = uuid(12);
const LINE = uuid(21);

const row = (more: Partial<StockTransferRow> = {}): StockTransferRow => ({
  id: uuid(60),
  fromStationId: IKEJA,
  fromStationName: 'Ikeja',
  toStationId: HERE,
  toStationName: 'Lekki',
  status: 'sent',
  note: null,
  sentAt: '2026-12-30T09:00:00Z',
  sentByName: 'Chidi',
  arrivedAt: null,
  receivedByName: null,
  arrivalNote: null,
  lines: [
    {
      id: LINE,
      productId: WATER,
      productName: 'Table water 75cl',
      unit: 'bottle',
      quantityMilli: '24000',
      receivedMilli: null,
    },
  ],
  mayReceive: false,
  mayTakeBack: false,
  takenBackAt: null,
  takenBackByName: null,
  takeBackReason: null,
  ...more,
});
const noop = async () => true;
const unit = () => 'bottle';

describe('sending shop stock to another station', () => {
  it('INV-10 the form becomes a transfer in base units; empty lines are dropped', () => {
    const form = {
      toStationId: IKEJA,
      note: ' weekend ',
      lines: [
        { productId: WATER, quantity: '2.5' },
        { productId: '', quantity: '' },
      ],
    };
    expect(transferInputOf(HERE, form, unit, () => uuid(70))).toEqual({
      id: uuid(70),
      stationId: HERE,
      toStationId: IKEJA,
      note: 'weekend',
      lines: [{ productId: WATER, quantityMilli: '2500' }],
    });
  });

  it('INV-10 refuses no station, this station, no item, an item twice and nothing sent', () => {
    const id = () => uuid(70);
    expect(() => transferInputOf(HERE, NO_TRANSFER, unit, id)).toThrow('Choose the station');
    expect(() => transferInputOf(HERE, { ...NO_TRANSFER, toStationId: HERE }, unit, id)).toThrow(
      'another station',
    );
    expect(() => transferInputOf(HERE, { ...NO_TRANSFER, toStationId: IKEJA }, unit, id)).toThrow(
      'at least one item',
    );
    const twice = {
      toStationId: IKEJA,
      note: '',
      lines: [
        { productId: WATER, quantity: '1' },
        { productId: WATER, quantity: '2' },
      ],
    };
    expect(() => transferInputOf(HERE, twice, unit, id)).toThrow('twice');
    expect(() =>
      transferInputOf(
        HERE,
        { toStationId: IKEJA, note: '', lines: [{ productId: BREAD, quantity: '0' }] },
        unit,
        id,
      ),
    ).toThrow('more than nothing');
  });

  it('INV-10 the form offers the other stations, and says when there is none', () => {
    const items = [
      { id: WATER, name: 'Table water 75cl', unit: 'bottle', trackExpiry: false, packs: [] },
    ];
    const html = renderToStaticMarkup(
      <TransferSetup
        stationId={HERE}
        destinations={[{ id: IKEJA, name: 'Ikeja' }]}
        items={items}
        onSend={noop}
      />,
    );
    expect(html).toContain('Ikeja');
    expect(html).toContain('Send the stock');
    const none = renderToStaticMarkup(
      <TransferSetup stationId={HERE} destinations={[]} items={items} onSend={noop} />,
    );
    expect(none).toContain('no other open station');
  });
});

describe('goods on the way and their arrival', () => {
  it('INV-10 the list names the other station from either end, with no cost', () => {
    const html = renderToStaticMarkup(
      <TransferTable
        rows={[
          row({ mayReceive: true }),
          row({ id: uuid(61), fromStationId: HERE, toStationId: IKEJA, toStationName: 'Ikeja' }),
        ]}
        stationId={HERE}
        openId={null}
        onOpen={() => undefined}
      />,
    );
    expect(html).toContain('From Ikeja');
    expect(html).toContain('To Ikeja');
    expect(html).toContain('Record arrival');
    expect(html).toContain('24 bottles');
    expect(html).not.toContain('₦');
  });

  it('INV-10 the receiver records what arrived, prefilled with what was sent; a difference warns', () => {
    const transfer = row({ mayReceive: true });
    expect(arrivalInputOf(transfer, { [LINE]: '22' }, ' two broke ', () => uuid(80))).toEqual({
      id: uuid(80),
      note: 'two broke',
      lines: [{ lineId: LINE, receivedMilli: '22000' }],
    });
    expect(arrivalInputOf(transfer, { [LINE]: '0' }, '', () => uuid(80)).lines).toEqual([
      { lineId: LINE, receivedMilli: '0' },
    ]);
    expect(() => arrivalInputOf(transfer, { [LINE]: '' }, '', () => uuid(80))).toThrow(
      'or 0 if none did',
    );
    expect(arrivalDiffers(transfer, { [LINE]: '24' })).toBe(false);
    expect(arrivalDiffers(transfer, { [LINE]: '22' })).toBe(true);
    const html = renderToStaticMarkup(
      <TransferPanel transfer={transfer} onClose={() => undefined} onArrive={noop} />,
    );
    expect(html).toContain('value="24"');
    expect(html).toContain('Save what arrived');
  });

  it('INV-10 more than was sent, or nothing, is asked about once with both figures; less is not', () => {
    const transfer = row({
      mayReceive: true,
      lines: [{ ...row().lines[0]!, unit: 'bottle', quantityMilli: '1000' }],
    });
    expect(arrivalQuestions(transfer, { [LINE]: '900' })).toEqual([
      'Table water 75cl: 1 bottle was sent. Record 900 as arrived?',
    ]);
    expect(arrivalQuestions(transfer, { [LINE]: '0' })).toEqual([
      'Table water 75cl: 1 bottle was sent. Record 0 as arrived?',
    ]);
    expect(arrivalQuestions(row(), { [LINE]: '22' })).toEqual([]);
    expect(arrivalQuestions(row(), { [LINE]: '24' })).toEqual([]);
  });

  it('INV-10 the sender sees it on the way; once arrived, both see what came', () => {
    const sender = renderToStaticMarkup(
      <TransferPanel transfer={row()} onClose={() => undefined} onArrive={noop} />,
    );
    expect(sender).not.toContain('Save what arrived');
    expect(sender).toContain('The receiving station records its arrival');
    const arrived = renderToStaticMarkup(
      <TransferPanel
        transfer={row({
          status: 'received_with_differences',
          arrivedAt: '2026-12-30T11:00:00Z',
          receivedByName: 'Ngozi',
          lines: [{ ...row().lines[0]!, receivedMilli: '22000' }],
        })}
        onClose={() => undefined}
        onArrive={noop}
      />,
    );
    expect(arrived).toContain('Arrived with differences');
    expect(arrived).toContain('arrived 22 bottles');
    expect(arrived).toContain('recorded by Ngozi');
  });

  it('INV-10 the sender may take back a transfer on the way, with why; once taken back, it says who and why', () => {
    const sender = (more: Partial<StockTransferRow>) =>
      renderToStaticMarkup(
        <TransferPanel
          transfer={row({ fromStationId: HERE, toStationId: IKEJA, ...more })}
          onClose={() => undefined}
          onArrive={noop}
          onTakeBack={noop}
        />,
      );
    expect(sender({ mayTakeBack: true })).toContain('Take the stock back');
    expect(sender({ mayTakeBack: true })).toContain('Why is it taken back?');
    expect(sender({})).not.toContain('Take the stock back');
    // Someone who may act at both stations, such as the owner, gets both forms.
    const both = sender({ mayTakeBack: true, mayReceive: true });
    expect(both).toContain('Save what arrived');
    expect(both).toContain('Take the stock back');
    const back = sender({
      status: 'taken_back',
      takenBackAt: '2026-12-30T10:00:00Z',
      takenBackByName: 'Chidi',
      takeBackReason: 'Wrong station',
    });
    expect(back).toContain('Taken back');
    expect(back).toContain('by Chidi: Wrong station');
    expect(back).not.toContain('Take the stock back');
    expect(back).not.toContain('The receiving station records its arrival');
  });

  it('INV-10 goods on the way show on the stock levels and on the counts, not to be counted', () => {
    const level = (more: Partial<StockLevelRow>): StockLevelRow => ({
      productId: WATER,
      productName: 'Table water 75cl',
      unit: 'bottle',
      onHandMilli: '10000',
      beingCounted: false,
      averageMillikobo: null,
      costMissing: false,
      incomingMilli: '0',
      outgoingMilli: '0',
      ...more,
    });
    const levels = renderToStaticMarkup(
      <StockLevelTable
        rows={[level({ incomingMilli: '24000', outgoingMilli: '5000' })]}
        showsCost={false}
      />,
    );
    expect(levels).toContain('On the way');
    expect(levels).toContain('24 bottles in, 5 bottles out');
    expect(
      renderToStaticMarkup(<StockLevelTable rows={[level({})]} showsCost={false} />),
    ).not.toContain('On the way');
    const counts = renderToStaticMarkup(
      <OnTheWayHere rows={[row(), row({ id: uuid(62), toStationId: IKEJA })]} stationId={HERE} />,
    );
    expect(counts).toContain('Do not count them');
    expect(counts.match(/From Ikeja/g)).toHaveLength(1);
    expect(renderToStaticMarkup(<OnTheWayHere rows={[]} stationId={HERE} />)).toBe('');
  });
});

describe('transfers reach the API', () => {
  it('INV-10 the transfers, destinations, sending and arrival are asked for at the right paths', async () => {
    const calls: string[] = [];
    const json = async <T,>(method: string, path: string, body?: unknown) => {
      calls.push(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}`);
      return [] as T;
    };
    const api = stockApi(json, async () => new Response());
    await api.transfers(HERE, 'sent');
    await api.transferDestinations(HERE);
    await api.transfer(uuid(60));
    await api.recordArrival(uuid(60), { id: uuid(80), note: '', lines: [] });
    await api.takeBackTransfer(uuid(60), { reason: 'Wrong station' });
    expect(calls).toEqual([
      `GET /mart/transfers?stationId=${HERE}&status=sent`,
      `GET /mart/transfers/destinations?stationId=${HERE}`,
      `GET /mart/transfers/${uuid(60)}`,
      `POST /mart/transfers/${uuid(60)}/arrival {"id":"${uuid(80)}","note":"","lines":[]}`,
      `POST /mart/transfers/${uuid(60)}/take-back {"reason":"Wrong station"}`,
    ]);
  });

  it('INV-10 a transfer’s difference opens it on Shop stock’s transfers', () => {
    const me: Me = {
      user: { id: 'u', name: 'Adaeze', email: null },
      activeTenantId: 't',
      membershipId: 'm',
      businesses: [],
      roles: [],
      permissions: { 'stock.transfer': 'all' },
    };
    const notification = {
      id: 'n1',
      type: 'stock_transfer_difference',
      title: 'Transfer arrived with differences',
      body: '',
      detail: null,
      stationId: HERE,
      entityType: 'stock_transfer',
      entityId: uuid(60),
      tradingDay: null,
      createdAt: '2026-12-30T11:00:00Z',
      readAt: null,
    } as unknown as NotificationItem;
    expect(pageFor(me, notification)).toBe(
      `/stock?tab=transfers&station=${HERE}&transfer=${uuid(60)}`,
    );
    expect(pageFor({ ...me, permissions: {} }, notification)).toBeNull();
  });
});
