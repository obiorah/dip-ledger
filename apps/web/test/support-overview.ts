import type { OverviewFigures } from '@dip-ledger/contracts';

/** RPT-01: a day's other figures where nothing was sold, and what a test sets. */
export const dayFigures = (more: Partial<OverviewFigures> = {}): OverviewFigures => ({
  fuelRecorded: true,
  shopKobo: '0',
  cashDifferenceKobo: null,
  countedTills: 0,
  waitingTills: 0,
  cardDifferenceKobo: null,
  wetStock: { varianceMilli: null, missing: 0, otherUnits: [] },
  expenses: { approvedKobo: '0', pendingKobo: '0' },
  toLodgeKobo: '0',
  alerts: [],
  ...more,
});
