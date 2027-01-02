'use client';

import '../../wet-stock.css';
import { Suspense, useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  GOODS_RECEIPTS_LISTED,
  type GoodsReceiptRow,
  type StockAdjustmentLimitRow,
  type StockCountRow,
  type StockLevelRow,
  type StockTransferRow,
  type StockWriteOffRow,
  type SupplierRow,
} from '@dip-ledger/contracts';
import { formatNaira } from '@dip-ledger/domain';
import { PageHead } from '../../../components/PageHead';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  OrderPanel,
  OrderSetup,
  OrderTable,
  SupplierSetup,
  SupplierTable,
} from '../../../components/stock';
import {
  ReceiptPanel,
  ReceiptSetup,
  ReceiptTable,
  StockLevelTable,
  SupplierPrices,
} from '../../../components/stock-receipts';
import { COST_MISSING, CostFilter } from '../../../components/CostFilter';
import { CountPanel, CountSetup, CountTable } from '../../../components/stock-counts';
import {
  AdjustmentLimitCard,
  WriteOffPanel,
  WriteOffSetup,
  WriteOffTable,
} from '../../../components/stock-write-offs';
import { NearExpiryTable, NearExpiryWindow, ReorderTable } from '../../../components/stock-alerts';
import { SupplierMoney } from '../../../components/supplier-money';
import { MovementsCard, StockValueCard } from '../../../components/stock-valuation';
import {
  OnTheWayHere,
  TransferPanel,
  TransferSetup,
  TransferTable,
} from '../../../components/stock-transfers';
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, saveFile, useData } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';
import { can } from '../../../lib/session';
import { Writes, useViewOnly } from '../../../components/plan-access';

type Tab =
  'orders' | 'receipts' | 'stock' | 'reorder' | 'counts' | 'write-offs' | 'transfers' | 'suppliers';
const TABS: readonly Tab[] = [
  'orders',
  'receipts',
  'stock',
  'reorder',
  'counts',
  'write-offs',
  'transfers',
  'suppliers',
];
const TAB_LABEL: Record<Tab, string> = {
  orders: 'Orders',
  receipts: 'Goods received',
  stock: 'Stock',
  reorder: 'Reorder',
  counts: 'Counts',
  'write-offs': 'Write-offs',
  transfers: 'Transfers',
  suppliers: 'Suppliers',
};
/** Tabs for one station at a time. */
const AT_STATION: readonly Tab[] = [
  'orders',
  'receipts',
  'stock',
  'reorder',
  'counts',
  'write-offs',
  'transfers',
];

/** INV-01 to INV-13: the shop's stock and its value, orders, goods received, reorder list, near expiry, counts, write-offs, transfers and suppliers. */
export default function StockPage() {
  // W150: without purchase.order.create, the back office shows its no-access state instead of this page.
  return (
    <Suspense
      fallback={
        <>
          <PageHead title="Shop stock" />
          <Card>
            <Loading lines={6} label="Loading the shop stock" />
          </Card>
        </>
      }
    >
      <Stock />
    </Suspense>
  );
}

function Stock() {
  const { me, stations } = useOffice();
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const [tab, openTab] = useTabParam(TABS);
  const asked = params.get('station');
  const stationId = stations.find((each) => each.id === asked)?.id ?? stations[0]?.id ?? '';
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    router.replace(`${path}?${next.toString()}`, { scroll: false });
  };
  return (
    <>
      <PageHead title="Shop stock" />
      <div className="head filters no-print">
        <Switch
          label="Show"
          value={tab}
          onChange={openTab}
          options={TABS.map((each) => ({ value: each, label: TAB_LABEL[each] }))}
        />
        <div className="actions">
          {AT_STATION.includes(tab) && stations.length > 1 ? (
            <label className="filter-field">
              <span>Station</span>
              <select
                className="field"
                value={stationId}
                onChange={(event) => setParam('station', event.target.value)}
              >
                {stations.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {tab === 'stock' && stationId && can(me, 'supplier.manage', stationId) ? (
            <CostFilter value={params.get('cost')} onChange={(value) => setParam('cost', value)} />
          ) : null}
        </div>
      </div>
      {tab === 'suppliers' ? (
        <Suppliers mayManage={can(me, 'supplier.manage')} />
      ) : !stationId ? (
        <Card>
          <p className="muted">Add a station first: the shop&apos;s stock is kept at a station.</p>
        </Card>
      ) : tab === 'stock' ? (
        <Levels
          key={stationId}
          stationId={stationId}
          showsCost={can(me, 'supplier.manage', stationId)}
          costMissing={params.get('cost') === COST_MISSING}
        />
      ) : tab === 'reorder' ? (
        <Reorder
          key={stationId}
          stationId={stationId}
          maySetWindow={can(me, 'company.settings.manage', stationId)}
        />
      ) : tab === 'counts' ? (
        can(me, 'stock.count', stationId) || can(me, 'stock.adjustment.approve', stationId) ? (
          <Counts
            key={stationId}
            stationId={stationId}
            mayCount={can(me, 'stock.count', stationId)}
            mayApprove={can(me, 'stock.adjustment.approve', stationId)}
            mayTransfer={can(me, 'stock.transfer', stationId)}
          />
        ) : (
          <Card>
            <p className="muted">Stock is counted by the station&apos;s storekeeper and manager.</p>
          </Card>
        )
      ) : tab === 'write-offs' ? (
        can(me, 'stock.writeoff.request', stationId) ||
        can(me, 'stock.adjustment.approve', stationId) ? (
          <WriteOffs
            key={stationId}
            stationId={stationId}
            mayRequest={can(me, 'stock.writeoff.request', stationId)}
            mayApprove={can(me, 'stock.adjustment.approve', stationId)}
            maySetLimit={can(me, 'company.settings.manage', stationId)}
          />
        ) : (
          <Card>
            <p className="muted">
              Goods are written off by the station&apos;s storekeeper and manager.
            </p>
          </Card>
        )
      ) : tab === 'transfers' ? (
        can(me, 'stock.transfer', stationId) ? (
          <Transfers key={stationId} stationId={stationId} />
        ) : (
          <Card>
            <p className="muted">
              Shop stock is sent between stations by their storekeepers and managers.
            </p>
          </Card>
        )
      ) : tab === 'receipts' ? (
        can(me, 'goods.receive', stationId) ? (
          <Receipts
            key={stationId}
            stationId={stationId}
            myUserId={me?.user?.id ?? null}
            mayApprove={can(me, 'stock.adjustment.approve', stationId)}
          />
        ) : (
          <Card>
            <p className="muted">
              Goods are received by the station&apos;s storekeeper and manager.
            </p>
          </Card>
        )
      ) : stationId ? (
        <Orders key={stationId} stationId={stationId} />
      ) : (
        <Card>
          <p className="muted">Add a station first: orders are delivered to a station.</p>
        </Card>
      )}
    </>
  );
}

function Orders({ stationId }: { stationId: string }) {
  const load = useCallback(async () => {
    const [orders, suppliers, items] = await Promise.all([
      api.stock.orders(stationId),
      api.stock.suppliers(),
      api.stock.items(stationId),
    ]);
    return { orders, suppliers, items };
  }, [stationId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = data?.orders.find((each) => each.id === openId) ?? null;
  const supplierEmail = open
    ? (data?.suppliers.find((each) => each.id === open.supplierId)?.email ?? null)
    : null;
  return (
    <>
      <Outcome message={message} />
      <Card title="Orders">
        {data ? (
          <OrderTable rows={data.orders} openId={openId} onOpen={(row) => setOpenId(row.id)} />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The orders could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the orders" />
        )}
      </Card>
      {data ? (
        <Writes>
          <OrderSetup
            stationId={stationId}
            suppliers={data.suppliers}
            items={data.items}
            onCreate={(input) =>
              act(async () => {
                const made = await api.stock.createOrder(input);
                setOpenId(made.id);
              }, 'Order made. It is a draft until you send it.')
            }
          />
        </Writes>
      ) : null}
      <OrderPanel
        key={openId ?? 'none'}
        order={open}
        supplierEmail={supplierEmail}
        onClose={() => setOpenId(null)}
        onSend={(email) =>
          act(
            async () => api.stock.sendOrder(open!.id, email),
            email ? `The order is being emailed to ${email}.` : 'The order is marked sent.',
          )
        }
        onCancel={(reason) =>
          act(async () => api.stock.cancelOrder(open!.id, reason), 'The order is cancelled.')
        }
        onPdf={async () => saveFile(`${open!.number}.pdf`, await api.stock.orderPdf(open!.id))}
      />
    </>
  );
}

/** The items that never came in at a price, those that moved first: a catalogue can hold thousands that never did. */
const withoutCost = (rows: readonly StockLevelRow[]) => {
  const missing = rows.filter((row) => row.costMissing);
  return [
    ...missing.filter((row) => row.onHandMilli !== '0'),
    ...missing.filter((row) => row.onHandMilli === '0'),
  ];
};

/** INV-01, BR-MRT-01: the station's stock on hand; the average cost with supplier.manage only. */
function Levels({
  stationId,
  showsCost,
  costMissing,
}: {
  stationId: string;
  showsCost: boolean;
  /** Only the items that never came in at a price. */
  costMissing: boolean;
}) {
  const load = useCallback(() => api.stock.levels(stationId), [stationId]);
  const { data, loadFailed, reload } = useData(load);
  const [movesOf, setMovesOf] = useState<string | null>(null);
  return (
    <>
      <Card
        title="Stock on hand"
        sub={
          showsCost
            ? 'Average cost of one base unit, with VAT, from the goods received.'
            : 'Counted in each item’s base unit.'
        }
      >
        {data ? (
          <StockLevelTable
            key={String(costMissing)}
            rows={costMissing && showsCost ? withoutCost(data) : data}
            empty={costMissing && showsCost ? 'No item is without a cost.' : undefined}
            showsCost={showsCost}
            openId={movesOf}
            onMovements={(row) => setMovesOf(row.productId)}
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The stock could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the stock" />
        )}
      </Card>
      {movesOf ? (
        <MovementsCard
          key={movesOf}
          stationId={stationId}
          productId={movesOf}
          onClose={() => setMovesOf(null)}
        />
      ) : null}
      {/* INV-13: what the stock is worth, now or at the end of a past day: costs, so supplier.manage. */}
      {showsCost ? <StockValueCard stationId={stationId} /> : null}
    </>
  );
}

/** INV-03, INV-04: goods received at the station, the form, and those waiting for a decision. */
const RECEIPTS_FIRST = 50;

function Receipts({
  stationId,
  myUserId,
  mayApprove,
}: {
  stationId: string;
  myUserId: string | null;
  mayApprove: boolean;
}) {
  // Each comes with its lines: 300 receipts of a busy shop are 6 MB (ADR 0028).
  const [listed, setListed] = useState(RECEIPTS_FIRST);
  const load = useCallback(async () => {
    const [receipts, waiting, orders, suppliers, items] = await Promise.all([
      api.stock.receipts(stationId, listed),
      // INV-04: the receipts above 10% waiting at this station, for someone who may approve them here.
      mayApprove ? api.stock.receiptsToApprove(stationId) : Promise.resolve<GoodsReceiptRow[]>([]),
      api.stock.orders(stationId),
      api.stock.suppliers(),
      api.stock.items(stationId),
    ]);
    return {
      receipts,
      waiting,
      open: orders.filter((each) => each.status === 'sent' || each.status === 'partly_received'),
      suppliers,
      items,
    };
  }, [stationId, mayApprove, listed]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [openId, setOpenId] = useState<string | null>(null);
  const open =
    data?.receipts.find((each) => each.id === openId) ??
    data?.waiting.find((each) => each.id === openId) ??
    null;
  return (
    <>
      <Outcome message={message} />
      {data && data.waiting.length > 0 ? (
        <Card title="Waiting for your approval" sub="More than 10% above their order.">
          <ReceiptTable
            rows={data.waiting}
            openId={openId}
            onOpen={(row) => setOpenId(row.id)}
            showStation
            empty="Nothing waits for your approval."
          />
        </Card>
      ) : null}
      <Card title="Goods received">
        {data ? (
          <>
            <ReceiptTable
              rows={data.receipts}
              openId={openId}
              onOpen={(row) => setOpenId(row.id)}
            />
            {listed < GOODS_RECEIPTS_LISTED && data.receipts.length === listed ? (
              <button
                type="button"
                className="btn alt"
                onClick={() => setListed(GOODS_RECEIPTS_LISTED)}
              >
                Show older
              </button>
            ) : null}
          </>
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The goods received could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the goods received" />
        )}
      </Card>
      {data ? (
        <Writes>
          <ReceiptSetup
            stationId={stationId}
            orders={data.open}
            suppliers={data.suppliers}
            items={data.items}
            onCreate={(input) =>
              act(async () => {
                const made = await api.stock.createReceipt(input);
                setOpenId(made.id);
              }, 'Goods received saved.')
            }
          />
        </Writes>
      ) : null}
      <ReceiptPanel
        key={openId ?? 'none'}
        receipt={open}
        myUserId={myUserId}
        mayApprove={open ? mayApprove || open.stationId !== stationId : false}
        onClose={() => setOpenId(null)}
        onDecide={(decision, note) =>
          act(
            async () => api.stock.decideReceipt(open!.id, decision, note),
            decision === 'approve'
              ? 'Approved: the goods are in stock.'
              : 'Rejected: the goods go back.',
          )
        }
        onReverse={(reason) =>
          act(async () => api.stock.reverseReceipt(open!.id, reason), 'The receipt is reversed.')
        }
      />
    </>
  );
}

/** INV-05, INV-06: the station's counts, those waiting for this person's decision, and the start form. */
function Counts({
  stationId,
  mayCount,
  mayApprove,
  mayTransfer,
}: {
  stationId: string;
  mayCount: boolean;
  mayApprove: boolean;
  mayTransfer: boolean;
}) {
  const viewOnly = useViewOnly();

  const params = useSearchParams();
  const load = useCallback(async () => {
    const [counts, waiting, categories, items, limit, onTheWay] = await Promise.all([
      mayCount ? api.stock.counts(stationId) : Promise.resolve<StockCountRow[]>([]),
      mayApprove ? api.stock.countsToApprove(stationId) : Promise.resolve<StockCountRow[]>([]),
      mayCount ? api.stock.countCategories() : Promise.resolve([]),
      mayCount ? api.stock.items(stationId) : Promise.resolve([]),
      // INV-06 (CTO, 29 Dec): the station's own limit, for whoever approves.
      mayApprove
        ? api.stock.adjustmentLimit(stationId)
        : Promise.resolve<StockAdjustmentLimitRow | null>(null),
      // INV-10 (CTO, 29 Dec): goods on the way here are not counted.
      mayTransfer
        ? api.stock.transfers(stationId, 'sent')
        : Promise.resolve<StockTransferRow[]>([]),
    ]);
    return {
      onTheWay,
      counts,
      waiting: waiting.filter((each) => each.mayDecide),
      categories,
      items,
      limit,
    };
  }, [stationId, mayCount, mayApprove, mayTransfer]);
  const { data, act, message, loadFailed, reload } = useData(load);
  // A notification opens the count it is about.
  const [openId, setOpenId] = useState<string | null>(params.get('count'));
  const loadOne = useCallback(
    async () => (openId ? api.stock.count(openId, !mayCount) : null),
    [openId, mayCount],
  );
  const one = useData(loadOne);
  const open = one.data && one.data.id === openId ? one.data : null;
  const change = async (action: () => Promise<unknown>, done: string) => {
    const ok = await one.act(action, done);
    if (ok) reload();
    return ok;
  };
  return (
    <>
      <Outcome message={message} />
      <Outcome message={one.message} />
      {data && data.waiting.length > 0 ? (
        <Card
          title="Waiting for your approval"
          sub={`Differences worth more than ${
            data.limit ? `₦${formatNaira(BigInt(data.limit.limitKobo))}` : 'the station’s limit'
          } without their signs, or an item without a cost.`}
        >
          <CountTable
            rows={data.waiting}
            openId={openId}
            onOpen={(row) => setOpenId(row.id)}
            empty="Nothing waits for your approval."
          />
        </Card>
      ) : null}
      {mayCount && data ? <OnTheWayHere rows={data.onTheWay} stationId={stationId} /> : null}
      {mayCount ? (
        <Card title="Counts">
          {data ? (
            <CountTable rows={data.counts} openId={openId} onOpen={(row) => setOpenId(row.id)} />
          ) : loadFailed ? (
            <LoadError onRetry={reload}>The counts could not be loaded.</LoadError>
          ) : (
            <Loading lines={6} label="Loading the counts" />
          )}
        </Card>
      ) : data && data.waiting.length === 0 ? (
        <Card>
          <p className="muted">No count waits for your approval here.</p>
        </Card>
      ) : null}
      {mayCount && data ? (
        <Writes>
          <CountSetup
            stationId={stationId}
            categories={data.categories}
            items={data.items}
            onStart={(input) =>
              act(async () => {
                const made = await api.stock.startCount(input);
                setOpenId(made.id);
              }, 'Count started. Type or scan what is on the shelves.')
            }
          />
        </Writes>
      ) : null}
      <CountPanel
        key={openId ?? 'none'}
        count={open}
        mayCount={mayCount && !viewOnly}
        onClose={() => setOpenId(null)}
        onEnter={(entries) =>
          change(async () => api.stock.enterCount(openId!, entries), 'Figures saved.')
        }
        onSubmit={() => change(async () => api.stock.submitCount(openId!), 'Counting finished.')}
        onDecide={(decision, note) =>
          change(
            async () => api.stock.decideCount(openId!, decision, note),
            decision === 'approve'
              ? 'Approved: the differences are posted.'
              : 'Rejected: stock stays as it was.',
          )
        }
        onCancel={(reason) =>
          change(async () => api.stock.cancelCount(openId!, reason), 'The count is cancelled.')
        }
      />
    </>
  );
}

/** INV-06, INV-07: the station's write-offs, those waiting for this person's decision, the form and the limit. */
/** INV-08: what to reorder; INV-09: batches near expiry and the tenant's window. */
function Reorder({ stationId, maySetWindow }: { stationId: string; maySetWindow: boolean }) {
  const viewOnly = useViewOnly();

  const load = useCallback(async () => {
    const [reorder, nearExpiry] = await Promise.all([
      api.stock.reorder(stationId),
      api.stock.nearExpiry(stationId),
    ]);
    return { reorder, nearExpiry };
  }, [stationId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  if (!data)
    return (
      <Card>
        {loadFailed ? (
          <LoadError onRetry={reload}>The reorder list could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the reorder list" />
        )}
      </Card>
    );
  return (
    <>
      <Outcome message={message} />
      <Card
        title="To reorder"
        sub="Items at or below their reorder level, with whole packs to bring them to twice that level."
      >
        <ReorderTable list={data.reorder} />
      </Card>
      <Card
        title="Near expiry"
        sub={`Batches in stock that expire within ${data.nearExpiry.days} days, first to expire first.`}
      >
        <NearExpiryTable list={data.nearExpiry} />
      </Card>
      <NearExpiryWindow
        days={data.nearExpiry.days}
        mayChange={maySetWindow && !viewOnly}
        onChange={(days) =>
          act(
            async () => api.stock.setAlertSettings(days),
            'The near-expiry window is changed for every station.',
          )
        }
      />
    </>
  );
}

function WriteOffs({
  stationId,
  mayRequest,
  mayApprove,
  maySetLimit,
}: {
  stationId: string;
  mayRequest: boolean;
  mayApprove: boolean;
  maySetLimit: boolean;
}) {
  const viewOnly = useViewOnly();

  const params = useSearchParams();
  const load = useCallback(async () => {
    const [writeOffs, waiting, items, limit] = await Promise.all([
      mayRequest ? api.stock.writeOffs(stationId) : Promise.resolve<StockWriteOffRow[]>([]),
      mayApprove
        ? api.stock.writeOffsToApprove(stationId)
        : Promise.resolve<StockWriteOffRow[]>([]),
      mayRequest ? api.stock.items(stationId) : Promise.resolve([]),
      mayApprove
        ? api.stock.adjustmentLimit(stationId)
        : Promise.resolve<StockAdjustmentLimitRow | null>(null),
    ]);
    return { writeOffs, waiting: waiting.filter((each) => each.mayDecide), items, limit };
  }, [stationId, mayRequest, mayApprove]);
  const { data, act, message, loadFailed, reload } = useData(load);
  // A notification opens the write-off it is about.
  const [openId, setOpenId] = useState<string | null>(params.get('writeOff'));
  const loadOne = useCallback(
    async () => (openId ? api.stock.writeOff(openId, !mayRequest) : null),
    [openId, mayRequest],
  );
  const one = useData(loadOne);
  const open = one.data && one.data.id === openId ? one.data : null;
  return (
    <>
      <Outcome message={message} />
      <Outcome message={one.message} />
      {data && data.waiting.length > 0 ? (
        <Card title="Waiting for your approval">
          <WriteOffTable
            rows={data.waiting}
            openId={openId}
            onOpen={(row) => setOpenId(row.id)}
            empty="Nothing waits for your approval."
          />
        </Card>
      ) : null}
      {mayRequest ? (
        <Card title="Write-offs">
          {data ? (
            <WriteOffTable
              rows={data.writeOffs}
              openId={openId}
              onOpen={(row) => setOpenId(row.id)}
            />
          ) : loadFailed ? (
            <LoadError onRetry={reload}>The write-offs could not be loaded.</LoadError>
          ) : (
            <Loading lines={6} label="Loading the write-offs" />
          )}
        </Card>
      ) : data && data.waiting.length === 0 ? (
        <Card>
          <p className="muted">No write-off waits for your approval here.</p>
        </Card>
      ) : null}
      {mayRequest && data ? (
        <Writes>
          <WriteOffSetup
            stationId={stationId}
            items={data.items}
            limit={data.limit}
            onRequest={(input) =>
              act(async () => {
                const made = await api.stock.requestWriteOff(input);
                setOpenId(made.id);
              }, 'Write-off saved.')
            }
          />
        </Writes>
      ) : null}
      {data?.limit ? (
        <AdjustmentLimitCard
          limit={data.limit}
          mayChange={maySetLimit && !viewOnly}
          onChange={(limitKobo) =>
            act(
              async () => api.stock.setAdjustmentLimit(stationId, limitKobo),
              'The limit is changed. Counts and write-offs submitted from now on use it.',
            )
          }
        />
      ) : null}
      <WriteOffPanel
        key={openId ?? 'none'}
        writeOff={open}
        onClose={() => setOpenId(null)}
        onDecide={async (decision, note) => {
          const ok = await one.act(
            async () => api.stock.decideWriteOff(openId!, decision, note),
            decision === 'approve'
              ? 'Approved: the goods are taken off stock.'
              : 'Rejected: stock stays as it was.',
          );
          if (ok) reload();
          return ok;
        }}
      />
    </>
  );
}

/** INV-10: shop stock sent to and from the station, the send form, and a transfer's panel. */
function Transfers({ stationId }: { stationId: string }) {
  const params = useSearchParams();
  const load = useCallback(async () => {
    const [transfers, destinations, items] = await Promise.all([
      api.stock.transfers(stationId),
      api.stock.transferDestinations(stationId),
      api.stock.items(stationId),
    ]);
    return { transfers, destinations, items };
  }, [stationId]);
  const { data, act, message, loadFailed, reload } = useData(load);
  // A notification opens the transfer it is about.
  const [openId, setOpenId] = useState<string | null>(params.get('transfer'));
  const open = data?.transfers.find((each) => each.id === openId) ?? null;
  const onTheWay = data?.transfers.filter((each) => each.status === 'sent') ?? [];
  const done = data?.transfers.filter((each) => each.status !== 'sent') ?? [];
  return (
    <>
      <Outcome message={message} />
      <Card title="On the way" sub="Out of the sender's stock and not yet in the receiver's.">
        {data ? (
          <TransferTable
            rows={onTheWay}
            stationId={stationId}
            openId={openId}
            onOpen={(row) => setOpenId(row.id)}
            empty="Nothing is on the way to or from this station."
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The transfers could not be loaded.</LoadError>
        ) : (
          <Loading lines={4} label="Loading the transfers" />
        )}
      </Card>
      {data && done.length > 0 ? (
        <Card
          title={
            done.some((each) => each.status === 'taken_back') ? 'Arrived or taken back' : 'Arrived'
          }
        >
          <TransferTable
            rows={done}
            stationId={stationId}
            openId={openId}
            onOpen={(row) => setOpenId(row.id)}
          />
        </Card>
      ) : null}
      {data ? (
        <Writes>
          <TransferSetup
            stationId={stationId}
            destinations={data.destinations}
            items={data.items}
            onSend={(input) =>
              act(async () => {
                await api.stock.sendTransfer(input);
              }, 'Stock sent. It has left this station.')
            }
          />
        </Writes>
      ) : null}
      <TransferPanel
        key={open ? `${open.id}:${open.status}` : 'none'}
        transfer={open}
        onClose={() => setOpenId(null)}
        onArrive={(input) =>
          act(async () => {
            await api.stock.recordArrival(open!.id, input);
          }, 'Arrival saved. The stock is now at this station.')
        }
        onTakeBack={(input) =>
          act(async () => {
            await api.stock.takeBackTransfer(open!.id, input);
          }, 'Taken back. The stock is at this station again.')
        }
      />
    </>
  );
}

function Suppliers({ mayManage }: { mayManage: boolean }) {
  const [archived, setArchived] = useState(false);
  const load = useCallback(() => api.stock.suppliers(archived), [archived]);
  const { data, act, message, loadFailed, reload } = useData(load);
  const [editing, setEditing] = useState<SupplierRow | null>(null);
  return (
    <>
      <Outcome message={message} />
      <Card
        title={archived ? 'Archived suppliers' : 'Suppliers'}
        actions={
          <Switch
            label="Which suppliers"
            value={archived ? 'archived' : 'current'}
            onChange={(value) => setArchived(value === 'archived')}
            options={[
              { value: 'current', label: 'Current' },
              { value: 'archived', label: 'Archived' },
            ]}
          />
        }
      >
        {data ? (
          <SupplierTable
            rows={data}
            mayManage={mayManage}
            openId={editing?.id ?? null}
            onChange={setEditing}
            onArchive={(row) =>
              void act(
                async () => api.stock.archiveSupplier(row.id, !row.archivedAt),
                row.archivedAt ? `${row.name} is back.` : `${row.name} is archived.`,
              )
            }
          />
        ) : loadFailed ? (
          <LoadError onRetry={reload}>The suppliers could not be loaded.</LoadError>
        ) : (
          <Loading lines={6} label="Loading the suppliers" />
        )}
        {!mayManage ? (
          <p className="sm muted">
            Payment terms and bank details are kept by the owner and the accountant.
          </p>
        ) : null}
      </Card>
      {mayManage ? (
        <Writes>
          <SupplierSetup
            key={editing?.id ?? 'new'}
            row={editing}
            onDone={() => setEditing(null)}
            onSave={(input) =>
              editing
                ? act(async () => api.stock.updateSupplier(editing.id, input), 'Supplier saved.')
                : act(async () => api.stock.createSupplier(input), 'Supplier added.')
            }
          />
        </Writes>
      ) : null}
      {mayManage && data ? (
        <SupplierPrices suppliers={data} load={(id) => api.stock.supplierPrices(id)} />
      ) : null}
      {/* INV-12: balances, statements, invoices and payments: supplier.manage only. */}
      {mayManage && data && !archived ? <SupplierMoney suppliers={data} /> : null}
    </>
  );
}
