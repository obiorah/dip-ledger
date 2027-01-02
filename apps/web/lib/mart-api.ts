// POS-02, POS-06, POS-11: the back office's calls for the mart. createApi (api.ts) gives them its `json`.
import type {
  PromotionInput,
  PromotionRow,
  QuickKeySet,
  QuickKeysInput,
  TillDecisionInput,
  TillDetail,
  TillSettings,
  TillSummary,
  TillTerminalBody,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export function martApi(json: Json) {
  return {
    quickKeys: (stationId: string) =>
      json<QuickKeySet>('GET', `/mart/quick-keys?stationId=${encodeURIComponent(stationId)}`),
    setQuickKeys: (input: QuickKeysInput) => json<QuickKeySet>('PUT', '/mart/quick-keys', input),
    settings: () => json<TillSettings>('GET', '/mart/settings'),
    updateSettings: (input: TillSettings) => json<TillSettings>('PATCH', '/mart/settings', input),
    tills: (stationId: string, tradingDay: string) =>
      json<TillSummary[]>(
        'GET',
        `/mart/tills?${new URLSearchParams({ stationId, tradingDay }).toString()}`,
      ),
    till: (tillId: string) => json<TillDetail>('GET', `/mart/tills/${tillId}`),
    /** PRD-GAPS No. 112: the end-of-day total of a card terminal the till used. */
    tillTerminal: (tillId: string, input: TillTerminalBody) =>
      json<void>('POST', `/mart/tills/${tillId}/terminals`, input),
    decideTill: (tillId: string, input: TillDecisionInput) =>
      json<void>('POST', `/mart/tills/${tillId}/decision`, input),
    promotions: (stationId: string) =>
      json<PromotionRow[]>('GET', `/mart/promotions?stationId=${encodeURIComponent(stationId)}`),
    createPromotion: (input: PromotionInput) =>
      json<PromotionRow>('POST', '/mart/promotions', input),
    stopPromotion: (promotionId: string) =>
      json<PromotionRow>('POST', `/mart/promotions/${promotionId}/stop`),
  };
}
