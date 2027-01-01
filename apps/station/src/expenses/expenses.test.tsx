import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { RECEIPT_MAX_BYTES } from '@dip-ledger/domain';
import {
  qualitiesFor,
  RECEIPT_PHOTO,
  RECORD_PHOTO,
  type PhotoCameraComponent,
} from '../photos/PhotoCamera';
import { photoOf } from '../photos/photo-store';
import { MessageHost } from '../ui';
import { ExpenseScreen, sourcesFor, type NewExpense, type OpenShift } from './ExpenseScreen';
import { EMPTY_EXPENSES, type ExpenseSnapshot, type ExpenseState } from './expense-store';
import { expectTouchTargets } from '../testing/touch';

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const tap = (control: Parameters<typeof fireEvent.press>[0]) => {
  expectTouchTargets();
  return fireEvent.press(control);
};

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const STATION = uuid(3);
const KEMI = uuid(4);
const TUNDE = uuid(5);
const DIESEL = uuid(10);
const SHIFT = uuid(20);
const OTHER_SHIFT = uuid(21);
const TILL = uuid(30);
// 10:00 in Lagos on 29 Dec: trading day 2026-12-29 with the 06:00 start.
const NOW = Date.parse('2026-12-29T09:00:00Z');

const snapshot = (overrides: Partial<ExpenseSnapshot> = {}): ExpenseSnapshot => ({
  ...EMPTY_EXPENSES,
  stationId: STATION,
  categories: [
    { id: DIESEL, name: 'Generator diesel', kind: 'operational' },
    { id: uuid(11), name: 'Cleaning', kind: 'operational' },
  ],
  tills: [{ id: TILL, cashierId: TUNDE, cashierName: 'Tunde Bakare', shiftId: null }],
  ...overrides,
});
const shifts: OpenShift[] = [
  { id: SHIFT, attendantId: KEMI, attendantName: 'Kemi Adebayo' },
  { id: OTHER_SHIFT, attendantId: TUNDE, attendantName: 'Tunde Bakare' },
];

async function expenseScreen(
  given: ExpenseSnapshot,
  {
    manages = false,
    userId = KEMI,
    Camera,
  }: { manages?: boolean; userId?: string; Camera?: PhotoCameraComponent } = {},
) {
  const saved: NewExpense[] = [];
  await render(
    <>
      <ExpenseScreen
        snapshot={given}
        shifts={shifts}
        userId={userId}
        manages={manages}
        tradingDayStart="06:00"
        clockOffsetMs={0}
        now={() => NOW}
        onSave={async (expense) => {
          saved.push(expense);
        }}
        onBack={() => {}}
        Camera={Camera}
      />
      <MessageHost />
    </>,
  );
  return saved;
}

async function fill(amount: string) {
  await tap(screen.getByRole('button', { name: 'Record an expense' }));
  await tap(screen.getByText('Generator diesel'));
  await fireEvent.changeText(screen.getByLabelText('Amount (₦)'), amount);
  await fireEvent.changeText(screen.getByLabelText('Paid to'), 'Tunde Fuels');
}

describe('recording an expense on the phone', () => {
  it('EXP1-01 EXP1-03 records a generator-diesel expense from the attendant’s own shift cash', async () => {
    const saved = await expenseScreen(snapshot());
    await fill('15000');
    await tap(screen.getByText('My shift cash'));
    await tap(screen.getByRole('button', { name: 'Save expense' }));
    expect(saved).toEqual([
      {
        categoryId: DIESEL,
        amountKobo: 1_500_000n,
        payee: 'Tunde Fuels',
        source: 'shift_cash',
        shiftId: SHIFT,
        tillSessionId: null,
        spentOn: '2026-12-29',
        note: null,
        limitKobo: 2_000_000n,
        photo: null,
      },
    ]);
  });

  it('EXP1-02 previews "approved" within the limit and "waits" above it, by the limit in force now', async () => {
    await expenseScreen(
      snapshot({
        settings: [
          {
            effectiveFrom: new Date('2026-12-01T00:00:00Z'),
            autoApproveLimitKobo: 1_000_000n,
            approverId: null,
          },
          // Not yet in force: it starts tomorrow.
          {
            effectiveFrom: new Date('2026-12-30T00:00:00Z'),
            autoApproveLimitKobo: 5_000_000n,
            approverId: null,
          },
        ],
      }),
    );
    await fill('10000');
    expect(screen.getByText('Within the ₦10,000.00 limit: approved when it is sent.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Amount (₦)'), '10000.01');
    expect(screen.getByText('Above the ₦10,000.00 limit: it waits for approval.')).toBeTruthy();
  });

  it('EXP1-01 ROLE-02 an attendant or cashier pays only from their own open shift or till', () => {
    const tills = snapshot().tills;
    expect(sourcesFor({ userId: KEMI, manages: false, shifts, tills }).map((s) => s.key)).toEqual([
      `shift:${SHIFT}`,
    ]);
    expect(sourcesFor({ userId: TUNDE, manages: false, shifts, tills }).map((s) => s.key)).toEqual([
      `shift:${OTHER_SHIFT}`,
      `till:${TILL}`,
    ]);
    expect(
      sourcesFor({ userId: uuid(9), manages: true, shifts, tills }).map((s) => s.source),
    ).toEqual(['shift_cash', 'shift_cash', 'till_cash', 'bank_transfer', 'card']);
  });

  it('EXP1-01 two open shifts or tills that read alike also say when each opened (walk, 30 Dec)', () => {
    const twice: OpenShift[] = [
      {
        id: SHIFT,
        attendantId: KEMI,
        attendantName: 'Kemi Adebayo',
        openedAt: new Date('2026-12-28T05:05:00Z'),
      },
      {
        id: OTHER_SHIFT,
        attendantId: KEMI,
        attendantName: 'Kemi Adebayo',
        openedAt: new Date('2026-12-29T05:10:00Z'),
      },
      {
        id: uuid(22),
        attendantId: TUNDE,
        attendantName: 'Tunde Bakare',
        openedAt: new Date('2026-12-29T05:15:00Z'),
      },
    ];
    const tills = snapshot().tills;
    expect(
      sourcesFor({ userId: uuid(9), manages: true, shifts: twice, tills }).map((s) => s.title),
    ).toEqual([
      'Shift cash of Kemi Adebayo, opened 28 Dec, 6:05 am',
      'Shift cash of Kemi Adebayo, opened 29 Dec, 6:10 am',
      'Shift cash of Tunde Bakare',
      'Till cash of Tunde Bakare',
      'Bank transfer',
      'Card',
    ]);
    expect(
      sourcesFor({ userId: KEMI, manages: false, shifts: twice, tills }).map((s) => s.title),
    ).toEqual(['My shift cash, opened 28 Dec, 6:05 am', 'My shift cash, opened 29 Dec, 6:10 am']);
  });

  it('EXP1-01 a cashier saves from their own till cash; without an open one it says to open it first', async () => {
    const saved = await expenseScreen(snapshot(), { userId: TUNDE });
    await fill('2500');
    await tap(screen.getByText('My till cash'));
    await tap(screen.getByRole('button', { name: 'Save expense' }));
    expect(saved).toEqual([
      expect.objectContaining({ source: 'till_cash', tillSessionId: TILL, shiftId: null }),
    ]);
  });

  it('EXP1-01 a person with no open shift or till can’t choose a source and can’t save', async () => {
    const saved = await expenseScreen(snapshot({ tills: [] }), { userId: uuid(9) });
    await fill('2500');
    expect(screen.getByText(/Open your shift or till first/)).toBeTruthy();
    await tap(screen.getByRole('button', { name: 'Save expense' }));
    expect(saved).toEqual([]);
  });

  it('EXP1-06 takes an optional receipt photo and saves it with the expense', async () => {
    const taken = { content: '/9j/4AAQSkZJRg==', sizeBytes: 10 };
    const sizes: unknown[] = [];
    const Camera: PhotoCameraComponent = ({ title, onTaken, size }) => {
      sizes.push(size);
      return (
        <>
          <Text>{title}</Text>
          <Text onPress={() => onTaken(taken)}>Snap</Text>
        </>
      );
    };
    const saved = await expenseScreen(snapshot(), { manages: true, Camera });
    await fill('3000');
    await tap(screen.getByText('Bank transfer'));
    await tap(screen.getByRole('button', { name: 'Add a photo of the receipt' }));
    await tap(screen.getByText('Snap'));
    await tap(screen.getByRole('button', { name: 'Save expense' }));
    expect(saved).toEqual([expect.objectContaining({ source: 'bank_transfer', photo: taken })]);
    expect(sizes).toContain(RECEIPT_PHOTO);
  });

  it('EXP1-06 a receipt is kept under 300 KB on the phone, at a lower quality first', () => {
    expect(RECEIPT_PHOTO.maxBytes).toBe(RECEIPT_MAX_BYTES);
    expect(RECEIPT_PHOTO.longestSide).toBeLessThan(RECORD_PHOTO.longestSide);
    expect(qualitiesFor(RECEIPT_PHOTO)[0]).toBeLessThan(qualitiesFor(RECORD_PHOTO)[0]!);
    // 300,000 bytes is 400,000 base64 characters: one byte over the receipt's limit, well under a record's.
    const big = '/9j/4AAQ' + 'A'.repeat(400_000 - 8);
    expect(photoOf(big, RECEIPT_MAX_BYTES)).toBe('too-large');
    expect(photoOf(big)).not.toBe('too-large');
  });

  it('EXP1-01 says so on a device without its station yet, rather than failing', async () => {
    await expenseScreen({ ...EMPTY_EXPENSES });
    expect(screen.getByText(/no local database yet/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record an expense' })).toBeNull();
  });

  it('EXP1-02 EXP1-04 lists the station’s expenses with their state, and those not sent yet', async () => {
    const expense = (overrides: Partial<ExpenseState>): ExpenseState => ({
      id: uuid(50),
      categoryName: 'Generator diesel',
      amountKobo: 1_500_000n,
      payee: 'Tunde Fuels',
      shiftId: null,
      tillSessionId: null,
      source: 'shift_cash',
      spentOn: '2026-12-29',
      madeAt: '2026-12-29T08:00:00.000Z',
      createdBy: KEMI,
      status: 'approved',
      automatic: true,
      pending: false,
      ...overrides,
    });
    await expenseScreen(
      snapshot({
        expenses: [
          expense({}),
          expense({ id: uuid(51), status: 'pending', automatic: false, pending: true }),
          expense({ id: uuid(52), status: 'rejected', automatic: false }),
        ],
      }),
    );
    expect(screen.getByText('Approved at once')).toBeTruthy();
    expect(screen.getByText('Waiting')).toBeTruthy();
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.getByText('Rejected')).toBeTruthy();
  });
});
