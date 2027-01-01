// WET-03 to WET-12: the back office's calls for tanks and deliveries. createApi (api.ts) gives them its `json`.
import type {
  DeliveryClaimDecisionInput,
  DeliveryCostInput,
  DeliveryList,
  ToleranceInput,
  ToleranceList,
  WetStockDay,
  WetStockToday,
  WetStockTrend,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export function wetStockApi(json: Json) {
  return {
    reconciliation: (stationId: string, tradingDay: string) =>
      json<WetStockDay>(
        'GET',
        `/wet-stock/reconciliation?${new URLSearchParams({ stationId, tradingDay }).toString()}`,
      ),
    today: (tradingDay: string, stationId?: string) =>
      json<WetStockToday>(
        'GET',
        `/wet-stock/today?${new URLSearchParams({ tradingDay, ...(stationId ? { stationId } : {}) }).toString()}`,
      ),
    trend: (stationId: string, to: string) =>
      json<WetStockTrend>(
        'GET',
        `/wet-stock/trend?${new URLSearchParams({ stationId, to }).toString()}`,
      ),
    tolerances: () => json<ToleranceList>('GET', '/wet-stock/tolerances'),
    setTolerance: (input: ToleranceInput) => json<void>('POST', '/wet-stock/tolerances', input),
    deliveries: (stationId: string, from: string, to: string) =>
      json<DeliveryList>(
        'GET',
        `/deliveries?${new URLSearchParams({ stationId, from, to }).toString()}`,
      ),
    enterCost: (deliveryId: string, input: DeliveryCostInput) =>
      json<void>('POST', `/deliveries/${deliveryId}/costs`, input),
    decideClaim: (claimId: string, input: DeliveryClaimDecisionInput) =>
      json<void>('POST', `/deliveries/claims/${claimId}/decision`, input),
  };
}
