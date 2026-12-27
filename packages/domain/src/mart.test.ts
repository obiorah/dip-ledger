import { describe, expect, it } from 'vitest';
import { notificationText } from './notifications.js';
import {
  amountDueKobo,
  baseQuantityMilli,
  packPriceKobo,
  buyXGetYFreeMilli,
  changeKobo,
  DEFAULT_TILL_THRESHOLDS,
  discountNeedsManager,
  fuelSaleEarnsFreeItem,
  isSellableQuantity,
  lineVatRateBp,
  nextReceiptSeq,
  paymentsSettle,
  percentDiscountKobo,
  promotionRunning,
  quantityStepMilli,
  receiptNumber,
  refundNeedsManager,
  returnRefund,
  saleDiscountNeedsManager,
  shareDiscount,
  tillExpectedCashKobo,
  tillTotals,
  tillVariance,
  vatInclusiveKobo,
  vatRateAt,
  type Promotion,
} from './mart.js';

describe('VAT (BR-MRT-06, POS-13)', () => {
  it.each([
    ['₦1,075.00 holds exactly ₦75.00', 107_500n, 7_500n],
    ['₦500.00: 3,488.37 kobo rounds down', 50_000n, 3_488n],
    ['₦100.00: 697.67 kobo rounds up', 10_000n, 698n],
    ['a refund rounds as its sale does', -10_000n, -698n],
    ['nothing', 0n, 0n],
  ])('BR-MRT-06 VAT inside a VAT-inclusive price at 7.5%%: %s', (_name, amount, vat) => {
    expect(vatInclusiveKobo(amount, 750)).toBe(vat);
  });

  it('BR-MRT-06 zero-rated and exempt items carry no VAT', () => {
    expect(lineVatRateBp('standard', 750)).toBe(750);
    expect(lineVatRateBp('zero_rated', 750)).toBe(0);
    expect(lineVatRateBp('exempt', 750)).toBe(0);
    expect(vatInclusiveKobo(10_000n, 0)).toBe(0n);
  });

  it('BR-MRT-06 the rate in force is the latest one already effective, 7.5% before any', () => {
    const rates = [
      { rateBp: 750, effectiveAt: new Date('2020-02-01T00:00:00Z') },
      { rateBp: 1000, effectiveAt: new Date('2027-01-01T00:00:00Z') },
    ];
    expect(vatRateAt([], new Date('2026-12-26T12:00:00Z'))).toBe(750);
    expect(vatRateAt(rates, new Date('2026-12-31T23:59:59Z'))).toBe(750);
    expect(vatRateAt(rates, new Date('2027-01-01T00:00:00Z'))).toBe(1000);
  });
});

describe('units and quantities (BR-MRT-02, BR-MRT-03, POS-03)', () => {
  it('BR-MRT-02 a quantity in packs is held in the base unit', () => {
    // 1.5 cartons of 12 bottles is 18 bottles.
    expect(baseQuantityMilli(1_500n, 12_000n)).toBe(18_000n);
    // 0.1 L sold from the base unit.
    expect(baseQuantityMilli(100n, 1_000n)).toBe(100n);
    // A returned pack moves stock back.
    expect(baseQuantityMilli(-2_000n, 6_000n)).toBe(-12_000n);
  });

  it('BR-MWH-02 a pack with no price of its own sells at the base price times its factor', () => {
    // A carton of 12 at ₦350 a bottle.
    expect(packPriceKobo(null, 350_00n, 12_000n)).toBe(4_200_00n);
    // Its own price wins.
    expect(packPriceKobo(4_000_00n, 350_00n, 12_000n)).toBe(4_000_00n);
    // A 0.5 kg bag of a ₦1,333.33 kg item: half-up.
    expect(packPriceKobo(null, 1_333_33n, 500n)).toBe(666_67n);
    expect(packPriceKobo(null, null, 12_000n)).toBeNull();
  });

  it('POS-03 BR-MRT-03 open-drum lubricant sells in litres to 0.1 L; packs and pieces in whole ones', () => {
    expect(quantityStepMilli('litre', 1_000n)).toBe(100n);
    expect(quantityStepMilli('Litre', 1_000n)).toBe(100n);
    expect(quantityStepMilli('litre', 208_000n)).toBe(1_000n);
    expect(quantityStepMilli('piece', 1_000n)).toBe(1_000n);
    expect(isSellableQuantity(2_300n, 100n)).toBe(true);
    expect(isSellableQuantity(2_350n, 100n)).toBe(false);
    expect(isSellableQuantity(1_500n, 1_000n)).toBe(false);
    expect(isSellableQuantity(0n, 1_000n)).toBe(false);
  });
});

describe('sale totals and discounts (POS-03, POS-05, POS-06, POS-13)', () => {
  it('POS-06 a sale discount is shared over the lines exactly, largest remainder first', () => {
    expect(shareDiscount([70_000n, 115_000n, 30_000n], 1_000n)).toEqual([326n, 535n, 139n]);
    // A tie goes to the earlier line.
    expect(shareDiscount([100n, 100n, 100n], 2n)).toEqual([1n, 1n, 0n]);
    expect(shareDiscount([100n], 0n)).toEqual([0n]);
    expect(() => shareDiscount([100n], 101n)).toThrow(RangeError);
  });

  it('POS-13 BR-MRT-06 worked example: three lines, a line discount, a sale discount, one exempt item', () => {
    const totals = tillTotals(
      [
        // 2 × ₦350.00
        {
          quantityMilli: 2_000n,
          unitPriceKobo: 35_000n,
          lineDiscountKobo: 0n,
          vatStatus: 'standard',
        },
        // 1 × ₦1,200.00 less ₦50.00
        {
          quantityMilli: 1_000n,
          unitPriceKobo: 120_000n,
          lineDiscountKobo: 5_000n,
          vatStatus: 'standard',
        },
        // 3 × ₦100.00, exempt
        {
          quantityMilli: 3_000n,
          unitPriceKobo: 10_000n,
          lineDiscountKobo: 0n,
          vatStatus: 'exempt',
        },
      ],
      1_000n, // ₦10.00 off the sale
      750,
    );
    expect(totals.lines).toEqual([
      {
        grossKobo: 70_000n,
        lineDiscountKobo: 0n,
        saleDiscountKobo: 326n,
        netKobo: 69_674n,
        vatRateBp: 750,
        vatKobo: 4_861n,
      },
      {
        grossKobo: 120_000n,
        lineDiscountKobo: 5_000n,
        saleDiscountKobo: 535n,
        netKobo: 114_465n,
        vatRateBp: 750,
        vatKobo: 7_986n,
      },
      {
        grossKobo: 30_000n,
        lineDiscountKobo: 0n,
        saleDiscountKobo: 139n,
        netKobo: 29_861n,
        vatRateBp: 0,
        vatKobo: 0n,
      },
    ]);
    expect(totals.grossKobo).toBe(220_000n);
    expect(totals.discountKobo).toBe(6_000n);
    expect(totals.totalKobo).toBe(214_000n);
    expect(totals.vatKobo).toBe(12_847n);
  });

  it('POS-03 a line in thousandths is rounded once: 2.3 L at ₦4,150.00 is ₦9,545.00', () => {
    const totals = tillTotals(
      [
        {
          quantityMilli: 2_300n,
          unitPriceKobo: 415_000n,
          lineDiscountKobo: 0n,
          vatStatus: 'standard',
        },
      ],
      0n,
      750,
    );
    expect(totals.totalKobo).toBe(954_500n);
    // 954,500 × 750 ÷ 10,750 = 66,593.02
    expect(totals.vatKobo).toBe(66_593n);
  });

  it('POS-06 a line discount above the line is refused', () => {
    expect(() =>
      tillTotals(
        [
          {
            quantityMilli: 1_000n,
            unitPriceKobo: 100n,
            lineDiscountKobo: 101n,
            vatStatus: 'standard',
          },
        ],
        0n,
        750,
      ),
    ).toThrow(RangeError);
  });

  it("POS-06 a discount above the cashier's limit needs a manager; the default limit 0% means any does", () => {
    expect(discountNeedsManager(0n, 10_000n, 0)).toBe(false);
    expect(discountNeedsManager(1n, 10_000n, 0)).toBe(true);
    // 5%: exactly 5% is within it.
    expect(discountNeedsManager(500n, 10_000n, 500)).toBe(false);
    expect(discountNeedsManager(501n, 10_000n, 500)).toBe(true);
    expect(percentDiscountKobo(33_333n, 1_000)).toBe(3_333n);
    expect(percentDiscountKobo(5n, 1_000)).toBe(1n);
  });

  it("POS-06 a sale's line and sale discounts are each held to the limit of what they come off", () => {
    // Two lines of ₦100.00; a 5% limit.
    const lines = (first: bigint, second = 0n) => [
      {
        quantityMilli: 1000n,
        unitPriceKobo: 10_000n,
        lineDiscountKobo: first,
        vatStatus: 'standard' as const,
      },
      {
        quantityMilli: 1000n,
        unitPriceKobo: 10_000n,
        lineDiscountKobo: second,
        vatStatus: 'exempt' as const,
      },
    ];
    expect(saleDiscountNeedsManager(lines(0n), 0n, 0)).toBe(false);
    expect(saleDiscountNeedsManager(lines(500n), 0n, 500)).toBe(false);
    expect(saleDiscountNeedsManager(lines(501n), 0n, 500)).toBe(true);
    // ₦10.00 off ₦200.00 is 5%.
    expect(saleDiscountNeedsManager(lines(0n), 1_000n, 500)).toBe(false);
    // After ₦5.00 off a line, ₦10.00 off the ₦195.00 left is above 5%.
    expect(saleDiscountNeedsManager(lines(500n), 1_000n, 500)).toBe(true);
    expect(saleDiscountNeedsManager(lines(0n), 1n, 0)).toBe(true);
  });

  it('POS-05 a sale completes only when the payments add up to its total; cash shows its change', () => {
    const payments = [
      { method: 'cash' as const, amountKobo: 100_000n, tenderedKobo: 100_000n },
      { method: 'card' as const, amountKobo: 114_000n },
    ];
    expect(amountDueKobo(214_000n, payments)).toBe(0n);
    expect(paymentsSettle(214_000n, payments)).toBe(true);
    expect(paymentsSettle(214_000n, payments.slice(0, 1))).toBe(false);
    expect(amountDueKobo(214_000n, payments.slice(0, 1))).toBe(114_000n);
    expect(paymentsSettle(100n, [])).toBe(false);
    expect(changeKobo({ method: 'cash', amountKobo: 14_000n, tenderedKobo: 20_000n })).toBe(6_000n);
    expect(changeKobo({ method: 'cash', amountKobo: 14_000n, tenderedKobo: 10_000n })).toBeNull();
    expect(changeKobo({ method: 'card', amountKobo: 14_000n })).toBe(0n);
  });

  it('POS-06 a ₦0 sale of free items alone needs no payment; ₦0 paid on any other total does not settle it', () => {
    expect(paymentsSettle(0n, [])).toBe(true);
    expect(paymentsSettle(1n, [])).toBe(false);
    expect(paymentsSettle(0n, [{ method: 'cash', amountKobo: 100n, tenderedKobo: 100n }])).toBe(
      false,
    );
  });
});

describe('receipt numbers (POS-08)', () => {
  it('POS-08 a receipt number is station code, device code and sequence', () => {
    expect(receiptNumber('SA1B2C3D', 7, 42)).toBe('SA1B2C3D-7-42');
    expect(() => receiptNumber('SA1B2C3D', 0, 1)).toThrow(RangeError);
    expect(() => receiptNumber('SA1B2C3D', 1, 0)).toThrow(RangeError);
  });

  it("POS-08 the next sequence is one past the device's own count or the server's, whichever is higher", () => {
    expect(nextReceiptSeq(null, null)).toBe(1);
    expect(nextReceiptSeq(5, null)).toBe(6);
    expect(nextReceiptSeq(null, 12)).toBe(13);
    expect(nextReceiptSeq(5, 12)).toBe(13);
    expect(nextReceiptSeq(20, 12)).toBe(21);
  });

  it('POS-08 two offline devices at one station never make the same number', () => {
    const made = new Set<string>();
    for (const device of [3, 4])
      for (let last: number | null = null, i = 0; i < 50; i += 1) {
        const seq = nextReceiptSeq(last, null);
        made.add(receiptNumber('SA1B2C3D', device, seq));
        last = seq;
      }
    expect(made.size).toBe(100);
  });
});

describe('returns (POS-09)', () => {
  const line = { quantityMilli: 3_000n, netKobo: 29_861n, vatKobo: 2_083n, returnedMilli: 0n };

  it('POS-09 a line returned in parts refunds exactly what it cost', () => {
    const first = returnRefund(line, 1_000n)!;
    const second = returnRefund({ ...line, returnedMilli: 1_000n }, 1_000n)!;
    const third = returnRefund({ ...line, returnedMilli: 2_000n }, 1_000n)!;
    expect([first.refundKobo, second.refundKobo, third.refundKobo]).toEqual([
      9_954n,
      9_953n,
      9_954n,
    ]);
    expect(first.refundKobo + second.refundKobo + third.refundKobo).toBe(29_861n);
    expect(first.vatKobo + second.vatKobo + third.vatKobo).toBe(2_083n);
  });

  it('POS-09 more than was sold, or nothing, cannot be returned', () => {
    expect(returnRefund(line, 3_001n)).toBeNull();
    expect(returnRefund({ ...line, returnedMilli: 2_500n }, 1_000n)).toBeNull();
    expect(returnRefund(line, 0n)).toBeNull();
  });

  it("POS-09 a refund above the cashier's return limit needs a manager; at ₦0 every one does", () => {
    expect(refundNeedsManager(1n, 0n)).toBe(true);
    expect(refundNeedsManager(500_00n, 500_00n)).toBe(false);
    expect(refundNeedsManager(500_01n, 500_00n)).toBe(true);
  });
});

describe('till close (POS-11, BR-MRT-04)', () => {
  const cash = {
    cashSalesKobo: 4_520_000n,
    cashRefundsKobo: 120_000n,
    pettyCashKobo: 0n,
    openingFloatKobo: 500_000n,
  };

  it('BR-MRT-04 expected cash = cash sales − cash refunds − petty cash + float', () => {
    expect(tillExpectedCashKobo(cash)).toBe(4_900_000n);
    expect(tillExpectedCashKobo({ ...cash, pettyCashKobo: 50_000n })).toBe(4_850_000n);
  });

  it("POS-11 BR-MRT-04 the difference falls in the shifts' bands, by the till's own limits", () => {
    expect(tillVariance(4_850_000n, cash, DEFAULT_TILL_THRESHOLDS)).toEqual({
      expectedKobo: 4_900_000n,
      varianceKobo: -50_000n,
      band: 'automatic',
    });
    expect(tillVariance(4_700_000n, cash, DEFAULT_TILL_THRESHOLDS).band).toBe('manager');
    expect(tillVariance(3_800_000n, cash, DEFAULT_TILL_THRESHOLDS).band).toBe('owner');
    // Separately configurable: a till with tighter limits.
    expect(tillVariance(4_850_000n, cash, { tier1Kobo: 10_000n, tier2Kobo: 40_000n }).band).toBe(
      'owner',
    );
  });
});

describe('promotions (POS-06)', () => {
  const buy3Get1: Promotion = {
    kind: 'buy_x_get_y',
    productId: 'p1',
    buyQuantityMilli: 3_000n,
    freeProductId: 'p1',
    freeQuantityMilli: 1_000n,
    minFuelKobo: null,
    startsAt: new Date('2026-12-20T00:00:00Z'),
    endsAt: new Date('2027-01-01T00:00:00Z'),
    cancelledAt: null,
  };

  it('POS-06 buy-X-get-Y earns the free item for each whole X bought', () => {
    expect(buyXGetYFreeMilli(buy3Get1, 2_000n)).toBe(0n);
    expect(buyXGetYFreeMilli(buy3Get1, 7_000n)).toBe(2_000n);
  });

  it('POS-06 a promotion runs from its start to its end, unless stopped', () => {
    expect(promotionRunning(buy3Get1, new Date('2026-12-19T23:59:59Z'))).toBe(false);
    expect(promotionRunning(buy3Get1, new Date('2026-12-26T00:00:00Z'))).toBe(true);
    expect(promotionRunning(buy3Get1, new Date('2027-01-01T00:00:00Z'))).toBe(false);
    expect(
      promotionRunning(
        { ...buy3Get1, cancelledAt: new Date('2026-12-25T00:00:00Z') },
        new Date('2026-12-26T00:00:00Z'),
      ),
    ).toBe(false);
  });

  it('POS-06 a free item is not a discount the cashier gives: it needs no manager', () => {
    const free = {
      quantityMilli: 1000n,
      unitPriceKobo: 25_000n,
      lineDiscountKobo: 25_000n,
      vatStatus: 'standard' as const,
      free: true,
    };
    const bought = { ...free, quantityMilli: 3000n, lineDiscountKobo: 0n, free: false };
    expect(saleDiscountNeedsManager([bought, free], 0n, 0)).toBe(false);
    expect(saleDiscountNeedsManager([bought, { ...free, free: false }], 0n, 0)).toBe(true);
    // It costs nothing, so it takes no share of a sale discount and carries no VAT.
    const totals = tillTotals([bought, free], 1_000n, 750);
    expect(totals.lines[1]).toMatchObject({ saleDiscountKobo: 0n, netKobo: 0n, vatKobo: 0n });
    expect(totals.totalKobo).toBe(74_000n);
  });

  it('POS-06 a free item with fuel needs a fuel sale above ₦N; exactly ₦N is not enough', () => {
    const withFuel: Promotion = {
      ...buy3Get1,
      kind: 'fuel_free_item',
      productId: null,
      buyQuantityMilli: null,
      minFuelKobo: 1_000_000n,
    };
    expect(fuelSaleEarnsFreeItem(withFuel, 1_000_000n)).toBe(false);
    expect(fuelSaleEarnsFreeItem(withFuel, 1_000_001n)).toBe(true);
    expect(fuelSaleEarnsFreeItem(buy3Get1, 5_000_000n)).toBe(false);
  });
});

describe('till notifications', () => {
  it('POS-11 NOT-03 a till difference is told about as a till, with no amount or name in the push text', () => {
    const asked = notificationText('approval_requested', {
      record: 'till',
      person: 'Ada Obi',
      varianceKobo: '-250000',
      station: 'Lekki',
    });
    expect(asked).toEqual({
      title: 'Till difference to approve',
      body: 'A counted till at Lekki waits for your decision.',
      detail: 'Ada Obi’s till is short by ₦2,500.00.',
    });
    expect(notificationText('variance_above_tier2', { record: 'till' }).title).toBe(
      'Large till difference',
    );
    expect(
      notificationText('approval_decided', {
        record: 'till',
        decision: 'reject',
        decidedBy: 'Bayo',
        comment: 'Count again',
        varianceKobo: '500',
      }),
    ).toEqual({
      title: 'Till sent back for a recount',
      body: 'The cash of a till must be counted again.',
      detail: 'The till is over by ₦5.00. Bayo wrote: Count again',
    });
  });
});
