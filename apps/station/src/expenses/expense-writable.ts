// EXP1-01: what the expense screen writes on the device (spread into sync/writable.ts). The server takes the
// contracts' columns (@dip-ledger/contracts expenses.ts); the rest only show the record until it syncs, and
// the server sets its own.

export const EXPENSE_WRITABLE: Readonly<Record<string, readonly string[]>> = {
  expenses: [
    'category_id',
    'amount_kobo',
    'payee',
    'source',
    'shift_id',
    'till_session_id',
    'spent_on',
    'note',
    'made_at',
    'trading_day',
    'limit_kobo',
  ],
};

export const EXPENSE_SHOWN_UNTIL_SYNCED: Readonly<Record<string, readonly string[]>> = {
  // EXP1-02: the limit is the phone's preview; the server takes the one in force when it was made.
  expenses: ['made_at', 'trading_day', 'limit_kobo'],
};
