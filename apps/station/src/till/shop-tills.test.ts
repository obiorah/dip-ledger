// PRD-GAPS No. 112 (ADR 0038): the shop tills' card terminals on the phone, and the card check across pumps and shop.
import {
  dayCard,
  shiftCard,
  shopTillCards,
  type ReportState,
  type TerminalState,
} from '../sync/reports';
import { needsYou } from '../sync/needs-you';
import { localDb } from '../testing/local-db';
import { readShopTills, rememberShopTills, type ShopTill } from './shop-tills';

jest.mock('@powersync/react-native', () => jest.requireActual('../testing/powersync-shim'));
const { schema } = jest.requireActual<typeof import('../sync/powersync')>('../sync/powersync');

const DAY = '2026-12-27';
const at = (hour: number) => new Date(`2026-12-27T${String(hour).padStart(2, '0')}:00:00.000Z`);

describe('the shop tills on the phone', () => {
  it('RPT-09 keeps what the sync token said, and a till counted here is there at once', async () => {
    const local = localDb(schema);
    local.put('till_sessions', 'a', { cashier_name: 'Bola', trading_day: DAY, status: 'closed' });
    local.put('shop_tills', 'a', {
      trading_day: DAY,
      card_kobo: '240000',
      terminals: JSON.stringify([
        { label: 'POS 3', totalKobo: '250000', enteredAt: at(9).toISOString() },
      ]),
    });
    local.put('till_sessions', 'b', { cashier_name: 'Chidi', opened_at: at(8).toISOString() });
    local.put('mart_sales', 's', {
      till_session_id: 'b',
      payments: JSON.stringify([{ method: 'card', amount_kobo: '120000' }]),
    });
    local.put('mart_sales', 'v', {
      till_session_id: 'b',
      payments: JSON.stringify([{ method: 'card', amount_kobo: '990000' }]),
    });
    local.put('mart_sale_voids', 'x', { sale_id: 'v' });
    local.put('till_closings', 'c', {
      till_session_id: 'b',
      attempt: 1,
      closed_at: at(10).toISOString(),
      terminals: JSON.stringify([{ label: 'POS 4', total_kobo: '110000' }]),
    });
    expect(await readShopTills(local.db, '06:00')).toEqual([
      {
        tillId: 'a',
        tradingDay: DAY,
        cashierName: 'Bola',
        cardKobo: 240_000n,
        terminals: [{ label: 'POS 3', totalKobo: 250_000n, enteredAt: at(9) }],
      },
      {
        tillId: 'b',
        tradingDay: DAY,
        cashierName: 'Chidi',
        cardKobo: 120_000n,
        terminals: [{ label: 'POS 4', totalKobo: 110_000n, enteredAt: at(10) }],
      },
    ]);
  });

  it('RPT-09 an older server, which says nothing of shop tills, changes nothing', async () => {
    const ran: string[] = [];
    const tx = { execute: async (sql: string) => void ran.push(sql) };
    await rememberShopTills(tx, undefined);
    expect(ran).toEqual([]);
    await rememberShopTills(tx, [{ tillId: 'a', tradingDay: DAY, cardKobo: '1', terminals: [] }]);
    expect(ran).toHaveLength(2);
  });
});

describe('BR-SHF-09 the card check on the phone, pumps and shop together', () => {
  const report = {
    shiftId: 'shift',
    attendantName: 'Tunde',
    tradingDay: DAY,
    status: 'closed',
    counts: [{ cardKobo: 950_000n }],
  } as unknown as ReportState;
  const own = (label: string, totalKobo: bigint): TerminalState => ({
    label,
    totalKobo,
    enteredAt: at(8),
    shiftId: 'shift',
    tradingDay: DAY,
  });
  const till = (label: string, totalKobo: bigint): ShopTill => ({
    tillId: 'till',
    tradingDay: DAY,
    cashierName: 'Bola',
    cardKobo: 120_000n,
    terminals: [{ label, totalKobo, enteredAt: at(10) }],
  });
  const needs = (terminals: TerminalState[], shopTills: ShopTill[]) =>
    needsYou({
      userId: 'm',
      manages: true,
      isOwner: false,
      shifts: [],
      attention: 0,
      inbox: [],
      reports: [report],
      terminals,
      shopTills,
      today: DAY,
    });

  it('RPT-09 a shared terminal is checked once for the day, with one alert and no difference at both (PRD-GAPS 112)', () => {
    const entries = [own('POS 1', 950_000n)];
    const shop = [till('pos 1', 970_000n)];
    expect(dayCard(DAY, [report], entries, shop)).toMatchObject({
      terminals: [{ label: 'pos 1' }],
      cardSalesKobo: 1_070_000n,
      differenceKobo: -100_000n,
      withShop: true,
      inShifts: false,
    });
    expect(shiftCard(report, entries, shop)).toMatchObject({ differenceKobo: null, basis: 'day' });
    expect(shopTillCards(DAY, [report], entries, shop)[0]!.card).toMatchObject({
      differenceKobo: null,
      basis: 'day',
    });
    expect(needs(entries, shop)).toEqual([
      { kind: 'card', differenceKobo: -100_000n, shiftId: null, name: null },
    ]);
  });

  it('RPT-09 a till on its own terminal has its own difference and alert; without a total it has none (PRD-GAPS 112)', () => {
    const entries = [own('POS 1', 950_000n)];
    const shop = [till('POS 3', 190_000n)];
    expect(dayCard(DAY, [report], entries, shop)).toMatchObject({
      inShifts: true,
      withShop: false,
    });
    expect(needs(entries, shop)).toEqual([
      { kind: 'tillCard', differenceKobo: 70_000n, tillId: 'till', name: 'Bola' },
    ]);
    const without = [{ ...shop[0]!, terminals: [] }];
    expect(shopTillCards(DAY, [report], entries, without)[0]!.card).toMatchObject({
      differenceKobo: null,
      basis: null,
    });
    expect(needs(entries, without)).toEqual([]);
  });
});
