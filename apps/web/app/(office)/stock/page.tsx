'use client';

import { Suspense, useCallback, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import type { SupplierRow } from '@dip-ledger/contracts';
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
import { Card, Loading, LoadError, Switch } from '../../../components/ui';
import { Outcome, saveFile, useData } from '../../../components/useData';
import { useTabParam } from '../../../components/useTabParam';
import { can } from '../../../lib/session';

type Tab = 'orders' | 'suppliers';
const TABS: readonly Tab[] = ['orders', 'suppliers'];
const TAB_LABEL: Record<Tab, string> = { orders: 'Orders', suppliers: 'Suppliers' };

/** INV-02, INV-11: the shop's purchase orders and its suppliers. */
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
  const setStation = (value: string) => {
    const next = new URLSearchParams(params.toString());
    next.set('station', value);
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
          {tab === 'orders' && stations.length > 1 ? (
            <label className="filter-field">
              <span>Station</span>
              <select
                className="field"
                value={stationId}
                onChange={(event) => setStation(event.target.value)}
              >
                {stations.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
      </div>
      {tab === 'suppliers' ? (
        <Suppliers mayManage={can(me, 'supplier.manage')} />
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
      ) : null}
    </>
  );
}
