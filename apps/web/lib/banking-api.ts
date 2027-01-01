// RPT-09: the back office's calls for the bank pages. createApi (api.ts) gives them its `json`.
import type {
  BankAccount,
  BankAccountInput,
  LodgementInput,
  LodgementsPage,
  LodgementsQuery,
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
  };
}
