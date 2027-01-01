// INV-02 to INV-12: the back office's calls for suppliers, purchase orders, goods received, counts and
// what is owed to suppliers. createApi (api.ts) gives them
// its `json` and `call`.
import type {
  GoodsReceiptInput,
  NearExpiryList,
  ReorderList,
  StockAlertSettings,
  GoodsReceiptRow,
  GoodsReceiptStatus,
  PurchaseOrderInput,
  PurchaseOrderRow,
  PurchaseOrderStatus,
  StockCountDetail,
  StockCountEntryInput,
  StockCountRow,
  StockCountStartInput,
  StockAdjustmentLimitRow,
  StockTransferArrivalInput,
  StockTransferTakeBackInput,
  StockTransferInput,
  StockTransferRow,
  StockTransferStatus,
  StockWriteOffInput,
  StockWriteOffRow,
  StockWriteOffStatus,
  SupplierBalanceRow,
  SupplierInput,
  SupplierInvoiceInput,
  SupplierPaymentInput,
  SupplierStatement,
  StockMovements,
  StockValuation,
  ReceiptToInvoice,
  StockItemOption,
  StockLevelRow,
  SupplierPriceRow,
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
    // INV-01, BR-MRT-01: stock on hand, with the average cost for supplier.manage only.
    levels: (stationId: string) =>
      json<StockLevelRow[]>('GET', `/mart/stock?stationId=${encodeURIComponent(stationId)}`),
    supplierPrices: (supplierId: string) =>
      json<SupplierPriceRow[]>('GET', `/mart/suppliers/${supplierId}/prices`),
    receipts: (stationId: string, status?: GoodsReceiptStatus) =>
      json<GoodsReceiptRow[]>(
        'GET',
        `/mart/goods-receipts?${new URLSearchParams({ stationId, ...(status ? { status } : {}) }).toString()}`,
      ),
    receiptsToApprove: (stationId: string) =>
      json<GoodsReceiptRow[]>(
        'GET',
        `/mart/goods-receipts/to-approve?${new URLSearchParams({ stationId }).toString()}`,
      ),
    createReceipt: (input: GoodsReceiptInput) =>
      json<GoodsReceiptRow>('POST', '/mart/goods-receipts', input),
    decideReceipt: (id: string, decision: 'approve' | 'reject', note: string) =>
      json<GoodsReceiptRow>('POST', `/mart/goods-receipts/${id}/decide`, { decision, note }),
    reverseReceipt: (id: string, reason: string) =>
      json<GoodsReceiptRow>('POST', `/mart/goods-receipts/${id}/reverse`, { reason }),
    // INV-05, INV-06: stock counts.
    /** INV-05: the categories a cycle count may cover (open to whoever counts). */
    countCategories: () =>
      json<{ id: string; name: string }[]>('GET', '/mart/stock-counts/categories'),
    counts: (stationId: string) =>
      json<StockCountRow[]>(
        'GET',
        `/mart/stock-counts?${new URLSearchParams({ stationId }).toString()}`,
      ),
    countsToApprove: (stationId: string) =>
      json<StockCountRow[]>(
        'GET',
        `/mart/stock-counts/to-approve?${new URLSearchParams({ stationId }).toString()}`,
      ),
    count: (id: string, review = false) =>
      json<StockCountDetail>('GET', `/mart/stock-counts/${id}${review ? '/review' : ''}`),
    startCount: (input: Partial<StockCountStartInput> & { stationId: string }) =>
      json<StockCountDetail>('POST', '/mart/stock-counts', input),
    enterCount: (id: string, entries: StockCountEntryInput[]) =>
      json<StockCountDetail>('POST', `/mart/stock-counts/${id}/entries`, { entries }),
    submitCount: (id: string) =>
      json<StockCountDetail>('POST', `/mart/stock-counts/${id}/submit`, {}),
    decideCount: (id: string, decision: 'approve' | 'reject', note: string) =>
      json<StockCountDetail>('POST', `/mart/stock-counts/${id}/decide`, { decision, note }),
    cancelCount: (id: string, reason: string) =>
      json<StockCountDetail>('POST', `/mart/stock-counts/${id}/cancel`, { reason }),
    // INV-06, INV-07: write-offs and the station's adjustment limit.
    writeOffs: (stationId: string, status?: StockWriteOffStatus) =>
      json<StockWriteOffRow[]>(
        'GET',
        `/mart/write-offs?${new URLSearchParams(status ? { stationId, status } : { stationId }).toString()}`,
      ),
    writeOffsToApprove: (stationId: string) =>
      json<StockWriteOffRow[]>(
        'GET',
        `/mart/write-offs/to-approve?${new URLSearchParams({ stationId }).toString()}`,
      ),
    writeOff: (id: string, review = false) =>
      json<StockWriteOffRow>('GET', `/mart/write-offs/${id}${review ? '/review' : ''}`),
    requestWriteOff: (input: StockWriteOffInput) =>
      json<StockWriteOffRow>('POST', '/mart/write-offs', input),
    decideWriteOff: (id: string, decision: 'approve' | 'reject', note: string) =>
      json<StockWriteOffRow>('POST', `/mart/write-offs/${id}/decide`, { decision, note }),
    adjustmentLimit: (stationId: string) =>
      json<StockAdjustmentLimitRow>(
        'GET',
        `/mart/adjustment-limit?${new URLSearchParams({ stationId }).toString()}`,
      ),
    setAdjustmentLimit: (stationId: string, limitKobo: string) =>
      json<StockAdjustmentLimitRow>('PUT', '/mart/adjustment-limit', { stationId, limitKobo }),
    // INV-10: transfers between stations.
    transfers: (stationId: string, status?: StockTransferStatus) =>
      json<StockTransferRow[]>(
        'GET',
        `/mart/transfers?${new URLSearchParams(status ? { stationId, status } : { stationId }).toString()}`,
      ),
    transferDestinations: (stationId: string) =>
      json<{ id: string; name: string }[]>(
        'GET',
        `/mart/transfers/destinations?${new URLSearchParams({ stationId }).toString()}`,
      ),
    transfer: (id: string) => json<StockTransferRow>('GET', `/mart/transfers/${id}`),
    sendTransfer: (input: StockTransferInput) =>
      json<StockTransferRow>('POST', '/mart/transfers', input),
    recordArrival: (id: string, input: StockTransferArrivalInput) =>
      json<StockTransferRow>('POST', `/mart/transfers/${id}/arrival`, input),
    // INV-10 (CTO, 1 Jan 2027): a transfer sent by mistake, taken back by its sender while on the way.
    takeBackTransfer: (id: string, input: StockTransferTakeBackInput) =>
      json<StockTransferRow>('POST', `/mart/transfers/${id}/take-back`, input),
    // INV-08, INV-09: what to reorder, batches near expiry, and the near-expiry window.
    reorder: (stationId: string) =>
      json<ReorderList>('GET', `/mart/reorder?${new URLSearchParams({ stationId }).toString()}`),
    nearExpiry: (stationId: string) =>
      json<NearExpiryList>(
        'GET',
        `/mart/near-expiry?${new URLSearchParams({ stationId }).toString()}`,
      ),
    alertSettings: () => json<StockAlertSettings>('GET', '/mart/stock-alert-settings'),
    setAlertSettings: (nearExpiryDays: number) =>
      json<StockAlertSettings>('PATCH', '/mart/stock-alert-settings', { nearExpiryDays }),
    // INV-12: supplier invoices, payments, the statement and every supplier's balance (supplier.manage).
    supplierBalances: () => json<SupplierBalanceRow[]>('GET', '/mart/supplier-balances'),
    supplierStatement: (supplierId: string) =>
      json<SupplierStatement>('GET', `/mart/suppliers/${supplierId}/statement`),
    receiptsToInvoice: (supplierId: string) =>
      json<ReceiptToInvoice[]>('GET', `/mart/suppliers/${supplierId}/receipts-to-invoice`),
    recordSupplierInvoice: (supplierId: string, input: SupplierInvoiceInput) =>
      json<SupplierStatement>('POST', `/mart/suppliers/${supplierId}/invoices`, input),
    recordSupplierPayment: (supplierId: string, input: SupplierPaymentInput) =>
      json<SupplierStatement>('POST', `/mart/suppliers/${supplierId}/payments`, input),
    voidSupplierInvoice: (invoiceId: string, reason: string) =>
      json<SupplierStatement>('POST', `/mart/supplier-invoices/${invoiceId}/void`, { reason }),
    reverseSupplierPayment: (paymentId: string, reason: string) =>
      json<SupplierStatement>('POST', `/mart/supplier-payments/${paymentId}/reverse`, { reason }),
    // INV-13: the valuation at the end of a trading day (supplier.manage); INV-01: an item's movements.
    valuation: (stationId: string, day?: string) =>
      json<StockValuation>(
        'GET',
        `/mart/valuation?${new URLSearchParams({ stationId, ...(day ? { day } : {}) }).toString()}`,
      ),
    movements: (productId: string, stationId: string) =>
      json<StockMovements>(
        'GET',
        `/mart/stock/${productId}/movements?${new URLSearchParams({ stationId }).toString()}`,
      ),
  };
}
