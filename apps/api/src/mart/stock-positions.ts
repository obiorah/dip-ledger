import {
  alias,
  and,
  eq,
  goodsReceiptLines,
  inArray,
  sql,
  stockCountLines,
  stockEntryPositions,
  stockLedger,
  stockPositions,
  stockTransferArrivalLines,
  stockTransferArrivals,
  stockTransferLines,
  type SQL,
  type TenantTx,
} from '@dip-ledger/db';
import {
  stockSteps,
  stockTieRank,
  type StockEntryType,
  type StockEvent,
  type StockPosition,
  type StockSending,
  type StockStep,
} from '@dip-ledger/domain';

/**
 * ADR 0023: the running position of shop stock. The ledger is the only truth; `stock_positions` (now) and
 * `stock_entry_positions` (after every entry) hold what replaying it gives, so that nothing is replayed to
 * read a figure. The maths is `stockSteps` in packages/domain, the same for one new entry and for a whole
 * ledger.
 */

/** One item at one station. */
export interface ItemPlace {
  stationId: string;
  productId: string;
}

type Head = typeof stockPositions.$inferSelect;
/** The items of a posting, held until its transaction ends. Made by `lockItems`, used by `workIn`. */
export type LockedItems = Map<string, Head[]>;

/** Many rows as one parameter. */
const json = (rows: readonly object[]) =>
  JSON.stringify(rows, (_, value: unknown) => (typeof value === 'bigint' ? String(value) : value));

/** Items worked out whole at a time, so that a big catalogue is not held in memory at once. */
const WHOLE_AT_ONCE = 500;

const NO_STOCK: StockPosition = { onHandMilli: 0n, averageMillikobo: null };

/**
 * Takes the positions of these items, at every station of the business, for the rest of the transaction:
 * postings of the same item wait for each other, so neither is lost. The items its drums were opened into come
 * along (ADR 0037): a late cost of a drum is theirs too. At every station, because a late
 * entry here can change what a transfer brought there. Always in the same order, so two postings never
 * wait for each other both ways.
 */
export async function lockItems(
  tx: TenantTx,
  tenantId: string,
  places: readonly ItemPlace[],
): Promise<LockedItems> {
  await tx.execute(sql`
    INSERT INTO stock_positions (tenant_id, station_id, product_id, stale)
    SELECT DISTINCT ${tenantId}::uuid, "stationId", "productId", false
      FROM jsonb_to_recordset(${json(places)}::jsonb) AS place("stationId" uuid, "productId" uuid)
     ORDER BY "productId", "stationId"
    ON CONFLICT DO NOTHING`);
  return held(tx, [...new Set(places.map((place) => place.productId))]);
}

async function held(tx: TenantTx, productIds: readonly string[]): Promise<LockedItems> {
  const heads = await tx
    .select()
    .from(stockPositions)
    .where(
      sql`${stockPositions.productId} IN (
        SELECT item::uuid FROM jsonb_array_elements_text(${JSON.stringify(productIds)}::jsonb) AS item
        UNION
        SELECT o.into_product_id FROM jsonb_array_elements_text(${JSON.stringify(productIds)}::jsonb) AS item
          JOIN stock_drum_openings o ON o.tenant_id = ${TENANT} AND o.product_id = item::uuid)`,
    )
    .orderBy(stockPositions.productId, stockPositions.stationId)
    .for('update');
  const locked: LockedItems = new Map();
  for (const head of heads)
    locked.set(head.productId, [...(locked.get(head.productId) ?? []), head]);
  return locked;
}

/**
 * Works entries just added to the ledger into the positions, in the same transaction. `locked` is from
 * before they were added. An entry later than everything known of its item is added on. Anything else (a late
 * entry, a late cost, a reversal) replays the item at its station from that moment on, and at every station
 * when the item left in a transfer since, as it arrived there at a cost that may have changed. What an opened drum
 * brings is worked in after the drum, whose value it takes; and when the value of a drum opened earlier changes, the
 * item it was opened into follows (BR-MRT-03, ADR 0037).
 */
export async function workIn(
  tx: TenantTx,
  locked: LockedItems,
  entries: readonly NewEntry[],
): Promise<void> {
  const fromDrums = entries.filter((entry) => entry.entryType === 'drum_in');
  const rest = entries.filter((entry) => entry.entryType !== 'drum_in');
  const replayed = await workInNow(tx, locked, rest);
  if (fromDrums.length > 0) {
    const both = new Set(rest.map((entry) => entry.productId));
    const again = fromDrums.map((entry) => entry.productId).filter((id) => both.has(id));
    const heads = again.length > 0 ? new Map([...locked, ...(await held(tx, again))]) : locked;
    replayed.push(...(await workInNow(tx, heads, fromDrums)));
  }
  await settleDrums(tx, replayed);
}

/** A chain of drums opened into each other is never this long: the setup refuses more than one step. */
const MOST_STEPS = 50;

/**
 * BR-MRT-03, ADR 0037: after these items were replayed: wherever an opened drum is no longer worth what its litres
 * came in at, the item it was opened into is replayed from that moment.
 */
async function settleDrums(tx: TenantTx, productIds: readonly string[]): Promise<void> {
  let from = [...new Set(productIds)];
  for (let step = 0; from.length > 0; step += 1) {
    if (step === MOST_STEPS) throw new Error('Drums are opened into each other in a circle');
    const { rows } = await tx.execute<{
      id: string;
      station_id: string;
      product_id: string;
      at: string;
      quantity: string;
    }>(sql`
      SELECT into_entry.id, into_entry.station_id, into_entry.product_id, into_entry.quantity_milli AS quantity,
             (extract(epoch FROM into_entry.occurred_at) * 1000)::bigint AS at
        FROM jsonb_array_elements_text(${JSON.stringify(from)}::jsonb) AS item
        JOIN stock_drum_openings o ON o.tenant_id = ${TENANT} AND o.product_id = item::uuid
        JOIN stock_ledger out_entry ON out_entry.tenant_id = o.tenant_id AND out_entry.entry_type = 'drum_out'
                                   AND out_entry.source_id = o.id
        JOIN stock_entry_positions was_out ON was_out.entry_id = out_entry.id
        JOIN stock_ledger into_entry ON into_entry.tenant_id = o.tenant_id AND into_entry.entry_type = 'drum_in'
                                    AND into_entry.source_id = o.id
        JOIN stock_entry_positions was_in ON was_in.entry_id = into_entry.id
       WHERE was_in.value_kobo IS DISTINCT FROM -was_out.value_kobo`);
    if (rows.length === 0) return;
    const entries = rows.map((row) => ({
      id: row.id,
      stationId: row.station_id,
      productId: row.product_id,
      entryType: 'drum_in',
      occurredAt: new Date(Number(row.at)),
      quantityMilli: BigInt(row.quantity),
    }));
    from = [...new Set(entries.map((entry) => entry.productId))];
    await workInNow(tx, await held(tx, from), entries);
  }
}

/** Works entries in and gives the items whose earlier entries were replayed with them. */
async function workInNow(
  tx: TenantTx,
  locked: LockedItems,
  entries: readonly NewEntry[],
): Promise<string[]> {
  if (entries.length === 0) return [];
  const added = new Map<string, StockEvent[]>();
  for (const { productId, event } of await asEvents(tx, entries))
    added.set(productId, [...(added.get(productId) ?? []), event]);
  const whole: string[] = [];
  const work: ItemWork[] = [];
  for (const [productId, events] of added) {
    const heads = locked.get(productId) ?? [];
    if (heads.some((head) => head.stale)) {
      whole.push(productId);
      continue;
    }
    const own = new Set(events.map((event) => event.stationId));
    const from = new Date(Math.min(...events.map((event) => event.at.getTime())));
    const inOrder = heads.every(
      (head) => !own.has(head.stationId) || !head.lastCountsAt || head.lastCountsAt < from,
    );
    work.push({ productId, heads, own, from, inOrder, events, stations: new Map() });
  }
  await loadLater(tx, work);
  await loadStarts(tx, work);
  const sendings = await loadSendings(tx, work);
  const steps = work.map((item) => ({
    productId: item.productId,
    steps: stockSteps(item.events, {
      stations: item.stations,
      sendings: sendings.get(item.productId),
    }),
  }));
  if (steps.length > 0) await write(tx, steps);
  if (whole.length > 0) await workOutWhole(tx, whole);
  return work.filter((item) => !item.inOrder).map((item) => item.productId);
}

/** An entry as it was just added to the ledger. */
export interface NewEntry extends ItemPlace {
  id: string;
  entryType: string;
  occurredAt: Date;
  quantityMilli: bigint;
}

/** The entries whose cost or order comes from another record; the rest need nothing looked up. */
const LOOKED_UP: ReadonlySet<string> = new Set<StockEntryType>([
  'receipt',
  'opening',
  'transfer_out',
  'transfer_in',
  'transfer_back',
  'drum_in',
  'reversal',
]);

async function asEvents(
  tx: TenantTx,
  entries: readonly NewEntry[],
): Promise<{ productId: string; event: StockEvent }[]> {
  const lookedUp = entries.filter((entry) => LOOKED_UP.has(entry.entryType));
  const plain = entries.filter((entry) => !LOOKED_UP.has(entry.entryType));
  return [
    ...plain.map((entry) => ({
      productId: entry.productId,
      event: {
        id: entry.id,
        stationId: entry.stationId,
        type: entry.entryType as StockEntryType,
        at: entry.occurredAt,
        quantityMilli: entry.quantityMilli,
      },
    })),
    ...(lookedUp.length === 0
      ? []
      : await ledgerEvents(
          tx,
          inArray(
            stockLedger.id,
            lookedUp.map((entry) => entry.id),
          ),
        )),
  ];
}

interface ItemWork {
  productId: string;
  heads: Head[];
  /** The stations the new entries are at. */
  own: Set<string>;
  /** Everything of the item that counts from this moment on is replayed. */
  from: Date;
  inOrder: boolean;
  events: StockEvent[];
  /** The positions just before `from`. */
  stations: Map<string, StockPosition>;
}

/** For items whose new entries are not the latest: the entries already worked in that count from then on. */
async function loadLater(tx: TenantTx, work: readonly ItemWork[]): Promise<void> {
  const late = work.filter((item) => !item.inOrder);
  const byProduct = new Map(late.map((item) => [item.productId, item]));
  const load = async (places: { productId: string; stationId: string; from: Date }[]) => {
    if (places.length === 0) return;
    const rows = await ledgerEvents(
      tx,
      sql`${stockLedger.id} IN (
        SELECT p.entry_id FROM jsonb_to_recordset(${json(places)}::jsonb)
                 AS place("productId" uuid, "stationId" uuid, "from" timestamptz)
          JOIN stock_entry_positions p
            ON p.product_id = place."productId" AND p.station_id = place."stationId"
           AND p.counts_at >= place."from")`,
    );
    for (const row of rows) {
      const { events } = byProduct.get(row.productId)!;
      // An opened drum worked in again (ADR 0037) is there already.
      if (row.event.type !== 'drum_in' || !events.some((event) => event.id === row.event.id))
        events.push(row.event);
    }
  };
  await load(
    late.flatMap(({ productId, own, from }) =>
      [...own].map((stationId) => ({ productId, stationId, from })),
    ),
  );
  // INV-10: what was sent since may have left at another cost, so the other stations are replayed too.
  await load(
    late
      .filter((item) => item.events.some((event) => event.type === 'transfer_out'))
      .flatMap((item) => {
        const others = item.heads.filter((head) => !item.own.has(head.stationId));
        for (const head of others) item.own.add(head.stationId);
        return others.map(({ stationId }) => ({
          productId: item.productId,
          stationId,
          from: item.from,
        }));
      }),
  );
}

async function loadStarts(tx: TenantTx, work: readonly ItemWork[]): Promise<void> {
  for (const item of work)
    if (item.inOrder) for (const head of item.heads) item.stations.set(head.stationId, head);
  const late = work.filter((item) => !item.inOrder);
  if (late.length === 0) return;
  // Just before the moment: timestamps here are whole milliseconds.
  const moments = late.flatMap((item) =>
    [...item.own].map((stationId) => ({
      productId: item.productId,
      stationId,
      at: new Date(item.from.getTime() - 1),
    })),
  );
  const found = await lastUpTo(tx, moments);
  const byProduct = new Map(late.map((item) => [item.productId, item]));
  for (const [n, moment] of moments.entries())
    byProduct.get(moment.productId)!.stations.set(moment.stationId, found[n]!);
}

/** INV-10: the sendings that the entries' arrivals and take backs refer to and the entries do not hold. */
async function loadSendings(
  tx: TenantTx,
  work: readonly ItemWork[],
): Promise<Map<string, Map<string, StockSending>>> {
  const wanted = work.flatMap(({ productId, events }) => {
    const sent = new Set(
      events.filter((event) => event.type === 'transfer_out').map((event) => event.transferId),
    );
    return events
      .filter((event) => event.transferId && !sent.has(event.transferId))
      .map((event) => ({ productId, transferId: event.transferId! }));
  });
  const sendings = new Map<string, Map<string, StockSending>>();
  if (wanted.length === 0) return sendings;
  const { rows } = await tx.execute<{
    product_id: string;
    transfer_id: string;
    at: string;
    cost: string | null;
  }>(sql`
    SELECT line.product_id, line.transfer_id, (extract(epoch FROM p.counts_at) * 1000)::bigint AS at,
           p.unit_cost_millikobo AS cost
      FROM (SELECT DISTINCT * FROM jsonb_to_recordset(${json(wanted)}::jsonb)
              AS w("productId" uuid, "transferId" uuid)) w
      JOIN stock_transfer_lines line
        ON line.transfer_id = w."transferId" AND line.product_id = w."productId"
      JOIN stock_ledger sent ON sent.entry_type = 'transfer_out' AND sent.source_id = line.id
      JOIN stock_entry_positions p ON p.entry_id = sent.id`);
  for (const row of rows) {
    const own = sendings.get(row.product_id) ?? new Map<string, StockSending>();
    own.set(row.transfer_id, {
      at: new Date(Number(row.at)),
      costMillikobo: row.cost === null ? null : BigInt(row.cost),
    });
    sendings.set(row.product_id, own);
  }
  return sendings;
}

/** Writes what the steps give, changing only the rows that differ. Gives how many did. */
async function write(
  tx: TenantTx,
  items: readonly { productId: string; steps: readonly StockStep[] }[],
): Promise<number> {
  const rows = items.flatMap(({ productId, steps }) =>
    steps.map((step) => ({
      entry_id: step.event.id,
      station_id: step.event.stationId,
      product_id: productId,
      counts_at: step.countsAt,
      tie_rank: stockTieRank(step.event.type),
      on_hand_milli: step.after.onHandMilli,
      average_millikobo: step.after.averageMillikobo,
      unit_cost_millikobo: step.unitCostMillikobo,
      happened: step.happened,
      value_kobo: step.valueKobo,
      revalued_kobo: step.revaluedKobo,
    })),
  );
  if (rows.length === 0) return 0;
  const last = new Map(rows.map((row) => [`${row.product_id}:${row.station_id}`, row]));
  const entries = await tx.execute(sql`
    INSERT INTO stock_entry_positions AS p (entry_id, tenant_id, station_id, product_id, counts_at, tie_rank,
           on_hand_milli, average_millikobo, unit_cost_millikobo, happened, value_kobo, revalued_kobo)
    SELECT entry_id, ${TENANT}, station_id, product_id, counts_at, tie_rank,
           on_hand_milli, average_millikobo, unit_cost_millikobo, happened, value_kobo, revalued_kobo
      FROM jsonb_to_recordset(${json(rows)}::jsonb) AS r(entry_id uuid, station_id uuid, product_id uuid,
           counts_at timestamptz, tie_rank smallint, on_hand_milli bigint, average_millikobo bigint,
           unit_cost_millikobo bigint, happened boolean, value_kobo bigint, revalued_kobo bigint)
    ON CONFLICT (entry_id) DO UPDATE SET counts_at = excluded.counts_at, tie_rank = excluded.tie_rank,
           on_hand_milli = excluded.on_hand_milli, average_millikobo = excluded.average_millikobo,
           unit_cost_millikobo = excluded.unit_cost_millikobo, happened = excluded.happened,
           value_kobo = excluded.value_kobo, revalued_kobo = excluded.revalued_kobo
     WHERE (p.counts_at, p.tie_rank, p.on_hand_milli, p.average_millikobo, p.unit_cost_millikobo, p.happened,
            p.value_kobo, p.revalued_kobo)
           IS DISTINCT FROM (excluded.counts_at, excluded.tie_rank, excluded.on_hand_milli,
            excluded.average_millikobo, excluded.unit_cost_millikobo, excluded.happened,
            excluded.value_kobo, excluded.revalued_kobo)`);
  const { rows: heads } = await tx.execute<{ moved: boolean }>(sql`
    UPDATE stock_positions h
       SET on_hand_milli = r.on_hand_milli, average_millikobo = r.average_millikobo,
           last_entry_id = r.entry_id, last_counts_at = r.counts_at, stale = false
      FROM jsonb_to_recordset(${json([...last.values()])}::jsonb) AS r(entry_id uuid, station_id uuid,
           product_id uuid, counts_at timestamptz, on_hand_milli bigint, average_millikobo bigint),
           stock_positions was
     WHERE h.tenant_id = ${TENANT} AND h.station_id = r.station_id AND h.product_id = r.product_id
       AND was.tenant_id = h.tenant_id AND was.station_id = h.station_id AND was.product_id = h.product_id
       AND (h.stale OR (h.on_hand_milli, h.average_millikobo, h.last_entry_id, h.last_counts_at)
             IS DISTINCT FROM (r.on_hand_milli, r.average_millikobo, r.entry_id, r.counts_at))
    RETURNING (was.on_hand_milli, was.average_millikobo, was.last_entry_id)
              IS DISTINCT FROM (h.on_hand_milli, h.average_millikobo, h.last_entry_id) AS moved`);
  return (entries.rowCount ?? 0) + heads.filter((head) => head.moved).length;
}

const TENANT = sql`nullif(current_setting('app.tenant_id', true), '')::uuid`;

/**
 * Works items out from their whole ledger, at every station: `pnpm stock:rebuild`, and for an item marked
 * stale. Gives how many stored figures were not what the ledger says.
 */
export async function workOutWhole(tx: TenantTx, productIds: readonly string[]): Promise<number> {
  let changed = 0;
  const ids = [...new Set(productIds)].sort();
  for (let from = 0; from < ids.length; from += WHOLE_AT_ONCE) {
    const some = ids.slice(from, from + WHOLE_AT_ONCE);
    await held(tx, some);
    const events = new Map<string, StockEvent[]>();
    for (const row of await ledgerEvents(tx, inArray(stockLedger.productId, some))) {
      const own = events.get(row.productId);
      if (own) own.push(row.event);
      else events.set(row.productId, [row.event]);
    }
    changed += await write(
      tx,
      [...events].map(([productId, own]) => ({ productId, steps: stockSteps(own) })),
    );
  }
  // Here the items come in any order, so litres may have been worked out before their drum.
  await settleDrums(tx, ids);
  return changed;
}

/** Works out the items of a station that an entry reached some other way than `postStock`. Almost always none. */
export async function freshen(
  tx: TenantTx,
  stationId: string,
  productIds?: readonly string[],
): Promise<void> {
  const stale = await tx
    .select({ productId: stockPositions.productId })
    .from(stockPositions)
    .where(
      and(
        eq(stockPositions.stationId, stationId),
        eq(stockPositions.stale, true),
        productIds ? inArray(stockPositions.productId, [...productIds]) : undefined,
      ),
    );
  if (stale.length > 0)
    await workOutWhole(
      tx,
      stale.map((row) => row.productId),
    );
}

/**
 * INV-01, INV-13: the station's position in each item that ever moved there, now or at a moment
 * (inclusive). An item left out had no stock and no cost: `positionOf` gives that.
 */
export async function positionsAt(
  tx: TenantTx,
  stationId: string,
  options: { until?: Date; productIds?: readonly string[] } = {},
): Promise<Map<string, StockPosition>> {
  await freshen(tx, stationId, options.productIds);
  const heads = await tx
    .select()
    .from(stockPositions)
    .where(
      and(
        eq(stockPositions.stationId, stationId),
        options.productIds ? inArray(stockPositions.productId, [...options.productIds]) : undefined,
      ),
    );
  const positions = new Map<string, StockPosition>();
  const later: Head[] = [];
  const { until } = options;
  for (const head of heads)
    if (until && head.lastCountsAt && head.lastCountsAt > until) later.push(head);
    else positions.set(head.productId, positionIn(head));
  if (until && later.length > 0) {
    const then = await lastUpTo(
      tx,
      later.map(({ productId }) => ({ productId, stationId, at: until })),
    );
    for (const [n, head] of later.entries()) positions.set(head.productId, then[n]!);
  }
  return positions;
}

const positionIn = ({ onHandMilli, averageMillikobo }: StockPosition): StockPosition => ({
  onHandMilli,
  averageMillikobo,
});

/** The position of an item from `positionsAt`: no stock and no cost when it never moved there. */
export const positionOf = (positions: ReadonlyMap<string, StockPosition>, productId: string) =>
  positions.get(productId) ?? NO_STOCK;

/** BR-MRT-05: items of a station each at moments of their own, as a count needs: gives a look-up. */
export async function positionsAtMoments(
  tx: TenantTx,
  stationId: string,
  moments: readonly { productId: string; at: Date }[],
): Promise<(productId: string, at: Date) => StockPosition> {
  const key = (productId: string, at: Date) => `${productId}:${at.getTime()}`;
  const wanted = [...new Map(moments.map((one) => [key(one.productId, one.at), one])).values()];
  const found = new Map<string, StockPosition>();
  if (wanted.length > 0) {
    await freshen(tx, stationId, [...new Set(wanted.map((one) => one.productId))]);
    const positions = await lastUpTo(
      tx,
      wanted.map((one) => ({ ...one, stationId })),
    );
    for (const [n, one] of wanted.entries()) found.set(key(one.productId, one.at), positions[n]!);
  }
  return (productId, at) => {
    const position = found.get(key(productId, at));
    if (!position) throw new Error('This moment was not asked for');
    return position;
  };
}

/** For each place and moment, in order: the position after the last entry that counts up to then. */
async function lastUpTo(
  tx: TenantTx,
  moments: readonly (ItemPlace & { at: Date })[],
): Promise<StockPosition[]> {
  const { rows } = await tx.execute<{ on_hand: string | null; average: string | null }>(sql`
    SELECT p.on_hand_milli AS on_hand, p.average_millikobo AS average
      FROM ROWS FROM (jsonb_to_recordset(${json(moments)}::jsonb)
                      AS ("productId" uuid, "stationId" uuid, "at" timestamptz)) WITH ORDINALITY
             AS m("productId", "stationId", "at", n)
      LEFT JOIN LATERAL (
        SELECT e.on_hand_milli, e.average_millikobo FROM stock_entry_positions e
         WHERE e.tenant_id = ${TENANT} AND e.station_id = m."stationId" AND e.product_id = m."productId"
           AND e.counts_at <= m."at"
         ORDER BY e.counts_at DESC, e.tie_rank DESC, e.entry_id DESC LIMIT 1) p ON true
     ORDER BY m.n`);
  return rows.map((row) => ({
    onHandMilli: row.on_hand === null ? 0n : BigInt(row.on_hand),
    averageMillikobo: row.average === null ? null : BigInt(row.average),
  }));
}

/**
 * Stock-ledger entries as the replay takes them: a receipt with the cost of one base unit from its line,
 * opening stock with the cost typed on its count line (BR-MRT-01), a reversal with the entry it reverses, a
 * transfer's sending, arrival and take back with the transfer (INV-10), and the litres of an opened drum with what
 * the drum was worth as it was opened (BR-MRT-03).
 */
export async function ledgerEvents(
  tx: TenantTx,
  where: SQL | undefined,
): Promise<{ productId: string; event: StockEvent }[]> {
  const drum = alias(stockLedger, 'drum');
  const rows = await tx
    .select({
      id: stockLedger.id,
      stationId: stockLedger.stationId,
      productId: stockLedger.productId,
      type: stockLedger.entryType,
      at: stockLedger.occurredAt,
      quantityMilli: stockLedger.quantityMilli,
      reversesId: stockLedger.reversesId,
      costMillikobo: goodsReceiptLines.costMillikobo,
      openingCostMillikobo: stockCountLines.costMillikobo,
      sentTransferId: stockTransferLines.transferId,
      arrivedTransferId: stockTransferArrivals.transferId,
      drumValueKobo: stockEntryPositions.valueKobo,
    })
    .from(stockLedger)
    .leftJoin(
      goodsReceiptLines,
      and(eq(stockLedger.entryType, 'receipt'), eq(goodsReceiptLines.id, stockLedger.sourceId)),
    )
    .leftJoin(
      stockCountLines,
      and(eq(stockLedger.entryType, 'opening'), eq(stockCountLines.id, stockLedger.sourceId)),
    )
    .leftJoin(
      stockTransferLines,
      // INV-10: a take back comes home at the cost its transfer left with.
      and(
        inArray(stockLedger.entryType, ['transfer_out', 'transfer_back']),
        eq(stockTransferLines.id, stockLedger.sourceId),
      ),
    )
    .leftJoin(
      stockTransferArrivalLines,
      and(
        eq(stockLedger.entryType, 'transfer_in'),
        eq(stockTransferArrivalLines.id, stockLedger.sourceId),
      ),
    )
    .leftJoin(
      stockTransferArrivals,
      eq(stockTransferArrivals.id, stockTransferArrivalLines.arrivalId),
    )
    .leftJoin(
      drum,
      and(
        eq(stockLedger.entryType, 'drum_in'),
        eq(drum.tenantId, stockLedger.tenantId),
        eq(drum.entryType, 'drum_out'),
        eq(drum.sourceId, stockLedger.sourceId),
      ),
    )
    .leftJoin(stockEntryPositions, eq(stockEntryPositions.entryId, drum.id))
    .where(where);
  return rows.map((row) => {
    const transferId = row.sentTransferId ?? row.arrivedTransferId;
    return {
      productId: row.productId,
      event: {
        id: row.id,
        stationId: row.stationId,
        type: row.type as StockEntryType,
        at: row.at,
        quantityMilli: row.quantityMilli,
        ...(row.type === 'receipt' ? { costMillikobo: row.costMillikobo } : {}),
        // BR-MRT-01: opening stock enters at the cost typed on its count line, or "Cost missing".
        ...(row.type === 'opening' ? { costMillikobo: row.openingCostMillikobo } : {}),
        // BR-MRT-03: the litres are worth what the drums were.
        ...(row.type === 'drum_in'
          ? { totalKobo: row.drumValueKobo === null ? null : -row.drumValueKobo }
          : {}),
        // INV-10: an arrival enters at the sender's average when its transfer left.
        ...(transferId ? { transferId } : {}),
        ...(row.reversesId ? { reversesId: row.reversesId } : {}),
      },
    };
  });
}
