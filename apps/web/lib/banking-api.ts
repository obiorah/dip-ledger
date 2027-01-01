// RPT-09: the back office's calls for the bank pages. createApi (api.ts) gives them its `json`.
import type {
  BankAccount,
  BankAccountInput,
  BankMatchInput,
  BankPeriodQuery,
  BankStatement,
  LodgementInput,
  LodgementsPage,
  LodgementStartInput,
  LodgementsQuery,
  StatementImportInput,
  StatementPreview,
  StatementPreviewInput,
  TransferMatching,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export function bankingApi(json: Json) {
  return {
    accounts: () => json<BankAccount[]>('GET', '/bank/accounts'),
    addAccount: (input: BankAccountInput) => json<BankAccount>('POST', '/bank/accounts', input),
    archiveAccount: (id: string, archived: boolean) =>
      json<BankAccount>('PATCH', `/bank/accounts/${id}`, { archived }),
    lodgements: ({ from, to, stationId }: LodgementsQuery) => {
      const query = new URLSearchParams({ from, to });
      if (stationId) query.set('stationId', stationId);
      return json<LodgementsPage>('GET', `/bank/lodgements?${query.toString()}`);
    },
    lodge: (input: LodgementInput) => json<void>('POST', '/bank/lodgements', input),
    reverseLodgement: (id: string, reason: string) =>
      json<void>('POST', `/bank/lodgements/${id}/reversal`, { reason }),
    setLodgementStart: (input: LodgementStartInput) =>
      json<void>('PUT', '/bank/lodgements/start', input),
    statements: () => json<BankStatement[]>('GET', '/bank/statements'),
    previewStatement: (input: StatementPreviewInput) =>
      json<StatementPreview>('POST', '/bank/statements/preview', input),
    importStatement: (input: StatementImportInput) =>
      json<BankStatement>('POST', '/bank/statements', input),
    reverseStatement: (id: string, reason: string) =>
      json<void>('POST', `/bank/statements/${id}/reversal`, { reason }),
    matches: ({ from, to }: BankPeriodQuery) =>
      json<TransferMatching>(
        'GET',
        `/bank/matches?${new URLSearchParams({ from, to }).toString()}`,
      ),
    match: (pairs: BankMatchInput['pairs']) => json<void>('POST', '/bank/matches', { pairs }),
    undoMatch: (id: string) => json<void>('POST', `/bank/matches/${id}/undo`),
  };
}
