import type { InboxItem } from './notifications';
import { needsYou } from './needs-you';
import type { ReportState, TerminalState } from './reports';
import type { CountState, ShiftState } from './shifts';

const DAY = '2026-12-26';
const AT = new Date('2026-12-26T09:00:00.000Z');
const ME = 'manager-1';

const count = (over: Partial<CountState> = {}): CountState => ({
  id: 'count-1',
  expectedSalesKobo: 1_000_000n,
  pettyCashKobo: 0n,
  cardKobo: 200_000n,
  transferKobo: 0n,
  expectedCashKobo: 800_000n,
  declaredCashKobo: 785_000n,
  varianceKobo: -15_000n,
  band: 'manager',
  createdBy: 'attendant-1',
  declaredAt: AT,
  decision: null,
  ...over,
});
const waiting = (id: string, over: Partial<CountState> = {}, attendantId = 'attendant-1') =>
  ({
    id,
    status: 'pending_approval',
    attendantId,
    attendantName: 'Musa Bello',
    attendantRole: 'attendant',
    mode: 'totals',
    openedAt: AT,
    nozzleIds: [],
    openingMeters: {},
    counts: [count(over)],
    sales: [],
    readings: [],
    tests: [],
    resets: [],
  }) satisfies ShiftState;
const alert = (id: string, type: InboxItem['type'], read = false): InboxItem => ({
  id,
  userId: ME,
  type,
  entityId: 'shift-x',
  held: false,
  createdAt: AT.toISOString(),
  read,
  title: 'Opening meter does not match',
  body: 'A nozzle opened on a different meter.',
  detail: '',
});
const report = (shiftId: string): ReportState => ({
  shiftId,
  attendantName: 'Musa Bello',
  attendantRole: 'attendant',
  status: 'closed',
  version: 1,
  tradingDay: DAY,
  openedAt: AT,
  closedAt: AT,
  latePriceReading: false,
  nozzles: [],
  counts: [count()],
});
const terminal = (totalKobo: bigint, shiftId: string | null): TerminalState => ({
  label: shiftId ? `POS ${shiftId}` : 'POS day',
  totalKobo,
  enteredAt: AT,
  shiftId,
  tradingDay: DAY,
});

const needs = (over: Partial<Parameters<typeof needsYou>[0]> = {}) =>
  needsYou({
    userId: ME,
    manages: true,
    isOwner: false,
    shifts: [],
    attention: 0,
    inbox: [],
    reports: [],
    terminals: [],
    today: DAY,
    ...over,
  });
const kinds = (items: ReturnType<typeof needsYou>) => items.map((item) => item.kind);

describe('NFR-16 what needs you on Home', () => {
  it('NFR-16 nothing waits: an empty list', () => {
    expect(needs()).toEqual([]);
  });

  it('NFR-16 SHF-12 SHF-11 recounts come first, then decisions, then refused changes, then meter alerts', () => {
    const sentBack = count({
      decision: { approved: false, comment: 'Count again', byName: 'Tunde' },
    });
    const items = needs({
      shifts: [waiting('decide-1'), waiting('recount-1', sentBack)],
      attention: 2,
      inbox: [
        alert('a-1', 'meter_anomaly'),
        alert('a-2', 'meter_anomaly', true),
        alert('a-3', 'long_shift'),
      ],
    });
    expect(kinds(items)).toEqual(['recount', 'decide', 'refused', 'meter']);
    expect(items[2]).toEqual({ kind: 'refused', count: 2 });
  });

  it('NFR-16 BR-SHF-08 a difference above the manager limit waits for the owner, not this manager', () => {
    const big = waiting('owner-1', { band: 'owner' });
    expect(needs({ shifts: [big] })).toEqual([]);
    expect(kinds(needs({ shifts: [big], isOwner: true }))).toEqual(['decide']);
  });

  it('NFR-16 BR-SHF-08 nobody decides their own shift or their own count', () => {
    expect(needs({ shifts: [waiting('mine', {}, ME)] })).toEqual([]);
    expect(needs({ shifts: [waiting('counted', { createdBy: ME })] })).toEqual([]);
  });

  it('NFR-16 SHF-12 an attendant sees no recount or decision, but does see refused changes', () => {
    const sentBack = count({ decision: { approved: false, comment: '', byName: null } });
    const items = needs({
      manages: false,
      shifts: [waiting('decide-1'), waiting('recount-1', sentBack)],
      attention: 1,
    });
    expect(kinds(items)).toEqual(['refused']);
  });

  it('NFR-16 BR-SHF-09 a card difference over ₦500 today shows for a manager, the day and the shift', () => {
    const items = needs({
      reports: [report('shift-1'), report('shift-2')],
      // The day's terminal took ₦2,000 less than shift-2's card sales; shift-1 has its own terminal.
      terminals: [terminal(0n, null), terminal(260_000n, 'shift-1')],
    });
    expect(items).toEqual([
      { kind: 'card', differenceKobo: -200_000n, shiftId: null, name: null },
      { kind: 'card', differenceKobo: 60_000n, shiftId: 'shift-1', name: 'Musa Bello' },
    ]);
    expect(
      needs({ manages: false, reports: [report('shift-1')], terminals: [terminal(0n, null)] }),
    ).toEqual([]);
  });

  it('NFR-16 BR-SHF-09 ₦500 exactly is no alert', () => {
    expect(
      needs({ reports: [report('shift-1')], terminals: [terminal(250_000n, 'shift-1')] }),
    ).toEqual([]);
  });
});
