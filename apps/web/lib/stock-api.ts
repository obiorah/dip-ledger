// INV-02, INV-11: the back office's calls for suppliers and purchase orders. createApi (api.ts) gives them
// its `json` and `call`.
import type {
  PurchaseOrderInput,
  PurchaseOrderRow,
  PurchaseOrderStatus,
  SupplierInput,
  StockItemOption,
  SupplierRow,
} from '@dip-ledger/contracts';

type Json = <T>(method: string, path: string, body?: unknown) => Promise<T>;
type Call = (method: string, path: string, body?: unknown) => Promise<Response>;

export function stockApi(json: Json, call: Call) {
  return {
    suppliers: (archived = false) =>
      json<SupplierRow[]>('GET', `/mart/suppliers${archived ? '?archived=true' : ''}`),
    createSupplier: (input: SupplierInput) => json<SupplierRow>('POST', '/mart/suppliers', input),
    updateSupplier: (id: string, input: SupplierInput) =>
      json<SupplierRow>('PUT', `/mart/suppliers/${id}`, input),
    archiveSupplier: (id: string, archived: boolean) =>
      json<SupplierRow>('POST', `/mart/suppliers/${id}/archive`, { archived }),
    items: (stationId: string) =>
      json<StockItemOption[]>(
        'GET',
        `/mart/stock-items?stationId=${encodeURIComponent(stationId)}`,
      ),
    orders: (stationId: string, status?: PurchaseOrderStatus) =>
      json<PurchaseOrderRow[]>(
        'GET',
        `/mart/purchase-orders?${new URLSearchParams({ stationId, ...(status ? { status } : {}) }).toString()}`,
      ),
    order: (id: string) => json<PurchaseOrderRow>('GET', `/mart/purchase-orders/${id}`),
    createOrder: (input: PurchaseOrderInput) =>
      json<PurchaseOrderRow>('POST', '/mart/purchase-orders', input),
    sendOrder: (id: string, email: string | null) =>
      json<PurchaseOrderRow>('POST', `/mart/purchase-orders/${id}/send`, { email }),
    cancelOrder: (id: string, reason: string) =>
      json<PurchaseOrderRow>('POST', `/mart/purchase-orders/${id}/cancel`, { reason }),
    orderPdf: async (id: string) => (await call('GET', `/mart/purchase-orders/${id}/pdf`)).blob(),
  };
}
