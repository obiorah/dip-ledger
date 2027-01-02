import { randomUUID } from 'node:crypto';
import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  barcodes,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  prices,
  productCategories,
  productCustomFields,
  productReorderLevels,
  products,
  productUnits,
  productVariants,
  sql,
  stations,
  tanks,
  type TenantDatabase,
  type TenantTx,
} from '@dip-ledger/db';
import {
  checkCatalogueRows,
  effectiveGrant,
  IMPORT_COLUMNS,
  importHeadings,
  isLitreUnit,
  itemKey,
  MAX_CUSTOM_FIELDS,
  REORDER_COLUMN,
  STARTER_CATEGORIES,
  stationsWithPermission,
  variantLabel,
  type ImportContext,
  type ImportedItem,
  type ItemVariant,
} from '@dip-ledger/domain';
import type {
  catalogueQuery,
  createFuelProductInput,
  createItemInput,
  updateFuelProductInput,
  updateItemInput,
  updateNamedInput,
} from '@dip-ledger/contracts';
import { AuditService } from '../audit/audit.service.js';
import type { TenantAuth } from '../common/http.js';
import { TENANT_DATABASE } from '../database/database.module.js';
import { actorOf, tenantContext } from '../staff/staff-access.js';
import { archiving, changes, plain, refuse, withClearConflicts } from './setup-access.js';
import { readRows, UnreadableFile, writeXlsx } from './spreadsheet.js';

type Out<S extends { _output: unknown }> = S['_output'];

const TAKEN = {
  products_fuel_name_key: 'There is already a fuel product with this name.',
  products_tenant_id_sku_key: 'Another item already has this SKU.',
  barcodes_tenant_id_code_key: 'Another item already has one of these barcodes.',
  product_categories_tenant_id_name_key: 'There is already a category with this name.',
  product_custom_fields_tenant_id_name_key: 'There is already a field with this name.',
};

const opening = (into: { productId: string; litresMilli: bigint } | null) => ({
  opensIntoId: into?.productId ?? null,
  opensIntoMilli: into?.litresMilli ?? null,
});

/** SET-02, SET-07 to SET-09, SET-14: fuel products and the mart catalogue. */
@Injectable()
export class CatalogueService {
  constructor(
    @Inject(TENANT_DATABASE) private readonly db: TenantDatabase,
    private readonly audit: AuditService,
  ) {}

  // ---- SET-02: fuel products

  async fuelProducts(auth: TenantAuth) {
    const rows = await this.db.withTenant(tenantContext(auth), (tx) =>
      tx
        .select()
        .from(products)
        .where(eq(products.kind, 'fuel'))
        .orderBy(asc(products.createdAt), asc(products.name)),
    );
    return { products: rows.map(fuelView), mayEdit: mayManage(auth) };
  }

  createFuelProduct(auth: TenantAuth, input: Out<typeof createFuelProductInput>) {
    return this.change(auth, async (tx) => {
      const [product] = await tx
        .insert(products)
        // Fuel is VAT-exempt (PRD assumption A5).
        .values({ tenantId: auth.tenantId, kind: 'fuel', vatStatus: 'exempt', ...input })
        .returning();
      await this.record(tx, auth, 'product.create', product!.id, { after: fuelView(product!) });
      return { id: product!.id };
    });
  }

  updateFuelProduct(
    auth: TenantAuth,
    productId: string,
    input: Out<typeof updateFuelProductInput>,
  ) {
    return this.change(auth, async (tx) => {
      const before = await this.product(tx, productId, 'fuel');
      if (input.archived === true && !before.archivedAt) {
        const holding = await tx
          .select({ tank: tanks.name, station: stations.name })
          .from(tanks)
          .innerJoin(stations, eq(stations.id, tanks.stationId))
          .where(
            and(
              eq(tanks.productId, productId),
              isNull(tanks.archivedAt),
              isNull(stations.archivedAt),
            ),
          );
        if (holding.length > 0)
          refuse(
            'IN_USE',
            `Tanks still hold this product: ${holding.map((t) => `${t.tank} at ${t.station}`).join(', ')}. Archive them first.`,
          );
      }
      const [after] = await tx
        .update(products)
        .set({ name: input.name, ...archiving(input.archived, before.archivedAt) })
        .where(eq(products.id, productId))
        .returning();
      const changed = changes(fuelView(before), fuelView(after!));
      if (changed) await this.record(tx, auth, 'product.update', productId, changed);
    });
  }

  // ---- SET-07: mart items

  async items(auth: TenantAuth, query: Out<typeof catalogueQuery>) {
    const escaped = query.q.replace(/[\\%_]/g, '\\$&');
    const like = `%${escaped}%`;
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const where = and(
        eq(products.kind, 'mart'),
        query.archived === 'true' ? isNotNull(products.archivedAt) : isNull(products.archivedAt),
        query.categoryId ? eq(products.categoryId, query.categoryId) : undefined,
        query.q === ''
          ? undefined
          : or(
              sql`${products.name} ILIKE ${like}`,
              sql`${products.brand} ILIKE ${like}`,
              sql`${products.sku} ILIKE ${like}`,
              sql`EXISTS (SELECT 1 FROM ${barcodes} b WHERE b.tenant_id = ${products.tenantId} AND b.product_id = ${products.id} AND b.code = ${query.q})`,
            ),
      );
      const [total] = await tx.select({ n: count() }).from(products).where(where);
      const rows = await tx
        .select({ product: products, categoryName: productCategories.name })
        .from(products)
        .leftJoin(productCategories, eq(productCategories.id, products.categoryId))
        .where(where)
        .orderBy(asc(products.name), asc(products.id))
        .limit(query.limit)
        .offset(query.offset);
      return {
        total: total!.n,
        mayEdit: mayManage(auth),
        items: rows.map(({ product, categoryName }) => ({
          id: product.id,
          name: product.name,
          brand: product.brand,
          sku: product.sku,
          unit: product.unit,
          categoryName,
          vatStatus: product.vatStatus,
          archived: product.archivedAt !== null,
        })),
      };
    });
  }

  async item(auth: TenantAuth, productId: string) {
    const item = await this.db.withTenant(tenantContext(auth), (tx) =>
      this.readItem(tx, productId),
    );
    const where = stationsWithPermission(auth.assignments, 'station.setup');
    return plain({
      ...item,
      reorderLevels: item.reorderLevels.filter(
        (level) => where === 'all' || where.includes(level.stationId),
      ),
      mayEdit: mayManage(auth),
    });
  }

  createItem(auth: TenantAuth, input: Out<typeof createItemInput>) {
    return this.change(auth, async (tx) => {
      const { barcodes: codes, packs, variants, reorderLevels, opensInto, ...fields } = input;
      await this.checkReferences(tx, input);
      await this.checkOpensInto(tx, null, opensInto);
      const [product] = await tx
        .insert(products)
        .values({ tenantId: auth.tenantId, kind: 'mart', ...fields, ...opening(opensInto) })
        .returning();
      await this.setLists(tx, auth, product!.id, input.unit, {
        barcodes: codes,
        packs,
        variants,
        reorderLevels,
      });
      await this.record(tx, auth, 'product.create', product!.id, {
        after: await this.readItem(tx, product!.id),
      });
      return { id: product!.id };
    });
  }

  updateItem(auth: TenantAuth, productId: string, input: Out<typeof updateItemInput>) {
    return this.change(auth, async (tx) => {
      const row = await this.product(tx, productId, 'mart');
      const before = await this.readItem(tx, productId);
      await this.checkReferences(tx, input);
      const {
        barcodes: codes,
        packs,
        variants,
        reorderLevels,
        archived,
        opensInto,
        ...fields
      } = input;
      await this.checkOpensInto(tx, productId, opensInto);
      const set = {
        ...fields,
        ...archiving(archived, row.archivedAt),
        ...(opensInto === undefined ? {} : opening(opensInto)),
      };
      if (Object.values(set).some((value) => value !== undefined))
        await tx.update(products).set(set).where(eq(products.id, productId));
      await this.setLists(tx, auth, productId, row.unit, {
        barcodes: codes,
        packs,
        variants,
        reorderLevels,
      });
      const changed = changes(before, await this.readItem(tx, productId));
      if (changed) await this.record(tx, auth, 'product.update', productId, changed);
    });
  }

  // ---- SET-07, SET-09: categories and custom fields

  async options(auth: TenantAuth) {
    return this.db.withTenant(tenantContext(auth), async (tx) => {
      const categories = await tx
        .select()
        .from(productCategories)
        .orderBy(asc(productCategories.name));
      const fields = await tx
        .select()
        .from(productCustomFields)
        .orderBy(asc(productCustomFields.createdAt));
      const litres = await tx
        .select({ id: products.id, name: products.name, unit: products.unit })
        .from(products)
        .where(
          and(
            eq(products.kind, 'mart'),
            isNull(products.archivedAt),
            isNull(products.opensIntoId),
            sql`lower(${products.unit}) LIKE 'l%'`,
          ),
        )
        .orderBy(asc(products.name));
      const loaded = new Set(categories.map((category) => category.starterKey));
      return {
        mayEdit: mayManage(auth),
        categories: categories.map((category) => ({
          ...namedView(category),
          starterKey: category.starterKey,
        })),
        customFields: fields.map(namedView),
        // BR-MRT-03: what a drum may be opened into.
        litreItems: litres
          .filter((item) => isLitreUnit(item.unit))
          .map(({ id, name }) => ({ id, name })),
        starterCategories: STARTER_CATEGORIES.map((starter) => ({
          ...starter,
          loaded: loaded.has(starter.key),
        })),
      };
    });
  }

  createCategory(auth: TenantAuth, name: string) {
    return this.change(auth, async (tx) => {
      await this.assertNameFree(tx, productCategories, name, TAKEN_CATEGORY);
      const [row] = await tx
        .insert(productCategories)
        .values({ tenantId: auth.tenantId, name })
        .returning();
      await this.record(tx, auth, 'product_category.create', row!.id, { after: namedView(row!) });
      return { id: row!.id };
    });
  }

  /** SET-09: adds the chosen starter categories; one already there by name is left as it is. */
  loadStarterCategories(auth: TenantAuth, keys: string[]) {
    const chosen = STARTER_CATEGORIES.filter((starter) => keys.includes(starter.key));
    if (chosen.length !== new Set(keys).size)
      throw new BadRequestException({ code: 'UNKNOWN_CATEGORY', message: 'No such category' });
    return this.change(auth, async (tx) => {
      const taken = new Set(
        (await tx.select({ name: productCategories.name }).from(productCategories)).map((row) =>
          row.name.toLowerCase(),
        ),
      );
      const fresh = chosen.filter((starter) => !taken.has(starter.name.toLowerCase()));
      if (fresh.length === 0) return { added: 0 };
      const rows = await tx
        .insert(productCategories)
        .values(
          fresh.map((starter) => ({
            tenantId: auth.tenantId,
            name: starter.name,
            starterKey: starter.key,
          })),
        )
        .returning();
      for (const row of rows)
        await this.record(tx, auth, 'product_category.create', row.id, { after: namedView(row) });
      return { added: rows.length };
    });
  }

  updateCategory(auth: TenantAuth, id: string, input: Out<typeof updateNamedInput>) {
    return this.updateNamed(auth, productCategories, id, input, 'product_category', TAKEN_CATEGORY);
  }

  createCustomField(auth: TenantAuth, name: string) {
    return this.change(auth, async (tx) => {
      await this.assertFieldAllowed(tx, auth);
      assertNotAColumn(name);
      await this.assertNameFree(tx, productCustomFields, name, TAKEN_FIELD);
      const [row] = await tx
        .insert(productCustomFields)
        .values({ tenantId: auth.tenantId, name })
        .returning();
      await this.record(tx, auth, 'product_field.create', row!.id, { after: namedView(row!) });
      return { id: row!.id };
    });
  }

  updateCustomField(auth: TenantAuth, id: string, input: Out<typeof updateNamedInput>) {
    if (input.name) assertNotAColumn(input.name);
    return this.updateNamed(auth, productCustomFields, id, input, 'product_field', TAKEN_FIELD);
  }

  // ---- SET-08: import

  async importTemplate(auth: TenantAuth): Promise<Uint8Array> {
    const context = await this.db.withTenant(tenantContext(auth), (tx) => importContext(tx, auth));
    const headings = importHeadings(context).map((heading) =>
      heading === IMPORT_COLUMNS.name || heading === IMPORT_COLUMNS.unit ? `${heading} *` : heading,
    );
    const c = IMPORT_COLUMNS;
    return writeXlsx([
      { name: 'Items', rows: [headings], width: 20 },
      {
        name: 'How to fill it in',
        width: 60,
        rows: [
          ['Column', 'What to write'],
          [c.name, 'Required. The same name and brand can be used once.'],
          [c.category, 'Optional. A category you do not have yet is added.'],
          [c.brand, 'Optional.'],
          [c.sku, 'Optional. Each SKU can be used once.'],
          [c.barcodes, 'Optional. Separate several with a semicolon: 6001234567890; 6001234567891'],
          [c.unit, 'Required. The unit you count stock in: piece, bottle, litre.'],
          [c.packs, 'Optional. Name = how many base units: Carton=24; Pack=6'],
          [c.variants, 'Optional. size=1L, grade=20W-50; size=4L, grade=20W-50. Also colour.'],
          [c.vat, 'Standard, Zero-rated or Exempt. Empty means Standard.'],
          [c.expiry, 'Yes or No. Empty means No.'],
          [
            c.price,
            'Optional. The company price of one base unit, from the moment you import: 1250.50. Used only if you can set prices.',
          ],
          [`${REORDER_COLUMN}…`, 'Optional, one column per station, in base units: 24'],
        ],
      },
    ]);
  }

  /** Checks a file and creates nothing. */
  async checkImport(auth: TenantAuth, file: Uint8Array) {
    const rows = rowsOf(file);
    const context = await this.db.withTenant(tenantContext(auth), (tx) => importContext(tx, auth));
    return summary(checkCatalogueRows(rows, context));
  }

  /**
   * Creates every item of a clean file, all or nothing. The file is checked again here, so what the
   * person confirmed is still true when it is written.
   */
  async import(auth: TenantAuth, file: Uint8Array) {
    const rows = rowsOf(file);
    return this.change(auth, async (tx) => {
      const context = await importContext(tx, auth);
      const checked = checkCatalogueRows(rows, context);
      if (checked.problems.length > 0)
        throw new BadRequestException({
          code: 'IMPORT_HAS_ERRORS',
          message: 'The file has errors. Nothing was imported.',
          ...summary(checked),
        });
      const { items } = checked;
      const categories = await this.importCategories(tx, auth, items);
      const tenantId = auth.tenantId;
      const ids = items.map(() => randomUUID());
      const each = <T>(of: (item: ImportedItem, productId: string) => T[]) =>
        items.flatMap((item, i) => of(item, ids[i]!));
      await inChunks(
        each((item, id) => [
          {
            id,
            tenantId,
            kind: 'mart',
            name: item.name,
            unit: item.unit,
            categoryId: item.category ? categories.get(item.category.toLowerCase())! : null,
            brand: item.brand,
            sku: item.sku,
            vatStatus: item.vatStatus,
            trackExpiry: item.trackExpiry,
            customFields: item.customFields,
          },
        ]),
        (chunk) => tx.insert(products).values(chunk),
      );
      await inChunks(
        each((item, productId) => item.packs.map((pack) => ({ tenantId, productId, ...pack }))),
        (chunk) => tx.insert(productUnits).values(chunk),
      );
      await inChunks(
        each((item, productId) => item.variants.map((v) => ({ tenantId, productId, ...v }))),
        (chunk) => tx.insert(productVariants).values(chunk),
      );
      await inChunks(
        each((item, productId) => item.barcodes.map((code) => ({ tenantId, productId, code }))),
        (chunk) => tx.insert(barcodes).values(chunk),
      );
      await inChunks(
        each((item, productId) =>
          item.reorderLevels.map((level) => ({ tenantId, productId, ...level })),
        ),
        (chunk) => tx.insert(productReorderLevels).values(chunk),
      );
      // SET-10, SET-13: importContext left the prices out when the importer may not set them.
      const now = new Date();
      const priced = each((item, productId) =>
        item.priceKobo === null ? [] : [{ productId, priceKobo: item.priceKobo }],
      );
      await inChunks(
        priced.map((price) => ({
          ...price,
          tenantId,
          effectiveAt: now,
          setBy: auth.userId,
          setAt: now,
        })),
        (chunk) => tx.insert(prices).values(chunk),
      );
      await this.audit.record(tx, actorOf(auth), {
        action: 'product.import',
        entityType: 'product',
        after: plain({ created: items.length, productIds: ids, prices: priced }),
      });
      return { created: items.length, priced: priced.length, unpriced: checked.unpriced.length };
    });
  }

  // ---- shared

  private async importCategories(tx: TenantTx, auth: TenantAuth, items: ImportedItem[]) {
    const ids = new Map(
      (await tx.select().from(productCategories)).map((row) => [row.name.toLowerCase(), row.id]),
    );
    const missing = new Map<string, string>();
    for (const { category } of items)
      if (category && !ids.has(category.toLowerCase()) && !missing.has(category.toLowerCase()))
        missing.set(category.toLowerCase(), category);
    if (missing.size > 0) {
      const added = await tx
        .insert(productCategories)
        .values([...missing.values()].map((name) => ({ tenantId: auth.tenantId, name })))
        .returning();
      for (const row of added) {
        ids.set(row.name.toLowerCase(), row.id);
        await this.record(tx, auth, 'product_category.create', row.id, { after: namedView(row) });
      }
    }
    return ids;
  }

  private async updateNamed(
    auth: TenantAuth,
    table: typeof productCategories | typeof productCustomFields,
    id: string,
    input: Out<typeof updateNamedInput>,
    entity: string,
    taken: string,
  ) {
    await this.change(auth, async (tx) => {
      const [before] = await tx.select().from(table).where(eq(table.id, id)).for('update');
      if (!before) throw new NotFoundException('Not found');
      if (input.name) await this.assertNameFree(tx, table, input.name, taken, id);
      if (table === productCustomFields && input.archived === false && before.archivedAt)
        await this.assertFieldAllowed(tx, auth);
      const set = { name: input.name, ...archiving(input.archived, before.archivedAt) };
      if (Object.values(set).every((value) => value === undefined)) return;
      const [after] = await tx.update(table).set(set).where(eq(table.id, id)).returning();
      const changed = changes(namedView(before), namedView(after!));
      if (changed) await this.record(tx, auth, `${entity}.update`, id, changed);
    });
  }

  /** "oils" and "Oils" are the same name to people and to the import. */
  private async assertNameFree(
    tx: TenantTx,
    table: typeof productCategories | typeof productCustomFields,
    name: string,
    message: string,
    except?: string,
  ) {
    const [other] = await tx
      .select({ id: table.id })
      .from(table)
      .where(
        and(sql`lower(${table.name}) = lower(${name})`, except ? ne(table.id, except) : undefined),
      );
    if (other) refuse('ALREADY_EXISTS', message);
  }

  /** SET-07: at most 10 fields in use. The lock makes two people adding the tenth take turns. */
  private async assertFieldAllowed(tx: TenantTx, auth: TenantAuth) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`fields:${auth.tenantId}`}))`);
    const [used] = await tx
      .select({ n: count() })
      .from(productCustomFields)
      .where(isNull(productCustomFields.archivedAt));
    if (used!.n >= MAX_CUSTOM_FIELDS)
      refuse(
        'TOO_MANY_FIELDS',
        `You can have at most ${MAX_CUSTOM_FIELDS} custom fields. Archive one first.`,
      );
  }

  private async checkReferences(
    tx: TenantTx,
    input: Pick<Out<typeof updateItemInput>, 'categoryId' | 'customFields' | 'reorderLevels'>,
  ) {
    // RLS hides other tenants' rows, so each lookup is also the cross-tenant check.
    if (input.categoryId) {
      const [category] = await tx
        .select({ id: productCategories.id })
        .from(productCategories)
        .where(eq(productCategories.id, input.categoryId));
      if (!category) throw new NotFoundException('No such category');
    }
    const fieldIds = Object.keys(input.customFields ?? {});
    if (fieldIds.length > 0) {
      const found = await tx
        .select({ id: productCustomFields.id })
        .from(productCustomFields)
        .where(inArray(productCustomFields.id, fieldIds));
      if (found.length !== fieldIds.length) throw new NotFoundException('No such custom field');
    }
    const stationIds = [...new Set((input.reorderLevels ?? []).map((level) => level.stationId))];
    if (stationIds.length > 0) {
      const found = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(inArray(stations.id, stationIds));
      if (found.length !== stationIds.length) throw new NotFoundException('No such station');
    }
  }

  /**
   * BR-MRT-03, ADR 0037: a drum opens into an item kept in litres, and one step only: what comes out of a drum is not
   * itself opened. The lock keeps two people from making a chain at the same moment.
   */
  private async checkOpensInto(
    tx: TenantTx,
    productId: string | null,
    opensInto: { productId: string; litresMilli: bigint } | null | undefined,
  ) {
    if (!opensInto) return;
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('opens_into:' || current_setting('app.tenant_id')))`,
    );
    const into = await this.product(tx, opensInto.productId, 'mart');
    if (into.id === productId) refuse('OPENS_INTO_ITSELF', 'A drum can’t be opened into itself.');
    if (!isLitreUnit(into.unit))
      refuse(
        'NOT_IN_LITRES',
        `${into.name} is not kept in litres, so a drum can’t be opened into it.`,
      );
    const [opener] = productId
      ? await tx
          .select({ name: products.name })
          .from(products)
          .where(eq(products.opensIntoId, productId))
          .limit(1)
      : [];
    if (into.opensIntoId || opener)
      refuse('OPENS_IN_STEPS', 'What comes out of a drum can’t be opened again itself.');
  }

  /** Makes each given list what the item has. A pack or variant left out is archived (SET-14). */
  private async setLists(
    tx: TenantTx,
    auth: TenantAuth,
    productId: string,
    baseUnit: string,
    lists: Pick<Out<typeof updateItemInput>, 'barcodes' | 'packs' | 'variants' | 'reorderLevels'>,
  ) {
    const key = { tenantId: auth.tenantId, productId };
    if (lists.barcodes) {
      const current = await tx.select().from(barcodes).where(eq(barcodes.productId, productId));
      const gone = current.filter((row) => !lists.barcodes!.includes(row.code));
      if (gone.length > 0)
        await tx.delete(barcodes).where(
          inArray(
            barcodes.id,
            gone.map((row) => row.id),
          ),
        );
      const fresh = lists.barcodes.filter((code) => !current.some((row) => row.code === code));
      if (fresh.length > 0)
        await tx.insert(barcodes).values(fresh.map((code) => ({ ...key, code })));
    }
    if (lists.packs) {
      const names = [baseUnit, ...lists.packs.map((pack) => pack.name)].map((n) => n.toLowerCase());
      if (new Set(names).size !== names.length)
        throw new BadRequestException({
          code: 'DUPLICATE_PACK',
          message: 'Each pack needs its own name, different from the base unit.',
        });
      const current = await tx
        .select()
        .from(productUnits)
        .where(eq(productUnits.productId, productId));
      for (const pack of lists.packs) {
        const same = current.find((row) => row.name.toLowerCase() === pack.name.toLowerCase());
        // BR-MRT-02: a pack's factor is fixed.
        if (same && same.factorMilli !== pack.factorMilli)
          refuse(
            'FIXED_FACTOR',
            `The size of "${same.name}" can't change. Remove it and add a pack with another name.`,
          );
        if (!same) await tx.insert(productUnits).values({ ...key, ...pack });
        else if (same.archivedAt)
          await tx
            .update(productUnits)
            .set({ archivedAt: null })
            .where(eq(productUnits.id, same.id));
      }
      const gone = current.filter(
        (row) => !row.archivedAt && !names.slice(1).includes(row.name.toLowerCase()),
      );
      for (const row of gone)
        await tx
          .update(productUnits)
          .set({ archivedAt: new Date() })
          .where(eq(productUnits.id, row.id));
    }
    if (lists.variants) {
      const label = (variant: ItemVariant) =>
        JSON.stringify([variant.size, variant.grade, variant.colour]);
      const wanted = new Map(lists.variants.map((variant) => [label(variant), variant]));
      const current = await tx
        .select()
        .from(productVariants)
        .where(eq(productVariants.productId, productId));
      for (const row of current) {
        const keep = wanted.delete(label(row));
        if (keep === (row.archivedAt === null)) continue;
        await tx
          .update(productVariants)
          .set({ archivedAt: keep ? null : new Date() })
          .where(eq(productVariants.id, row.id));
      }
      if (wanted.size > 0)
        await tx
          .insert(productVariants)
          .values([...wanted.values()].map((variant) => ({ ...key, ...variant })));
    }
    if (lists.reorderLevels) {
      await tx.delete(productReorderLevels).where(eq(productReorderLevels.productId, productId));
      const levels = new Map(lists.reorderLevels.map((level) => [level.stationId, level]));
      if (levels.size > 0)
        await tx
          .insert(productReorderLevels)
          .values([...levels.values()].map((level) => ({ ...key, ...level })));
    }
  }

  private async product(tx: TenantTx, productId: string, kind: 'fuel' | 'mart') {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, productId), eq(products.kind, kind)))
      .for('update');
    if (!product) throw new NotFoundException('No such product');
    return product;
  }

  private async readItem(tx: TenantTx, productId: string) {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.id, productId), eq(products.kind, 'mart')));
    if (!product) throw new NotFoundException('No such item');
    const codes = await tx
      .select({ code: barcodes.code })
      .from(barcodes)
      .where(eq(barcodes.productId, productId))
      .orderBy(asc(barcodes.code));
    const packs = await tx
      .select({
        id: productUnits.id,
        name: productUnits.name,
        factorMilli: productUnits.factorMilli,
      })
      .from(productUnits)
      .where(and(eq(productUnits.productId, productId), isNull(productUnits.archivedAt)))
      .orderBy(asc(productUnits.factorMilli));
    const variants = await tx
      .select({
        size: productVariants.size,
        grade: productVariants.grade,
        colour: productVariants.colour,
      })
      .from(productVariants)
      .where(and(eq(productVariants.productId, productId), isNull(productVariants.archivedAt)));
    const levels = await tx
      .select({
        stationId: productReorderLevels.stationId,
        levelMilli: productReorderLevels.levelMilli,
      })
      .from(productReorderLevels)
      .where(eq(productReorderLevels.productId, productId))
      .orderBy(asc(productReorderLevels.stationId));
    return {
      id: product.id,
      name: product.name,
      unit: product.unit,
      categoryId: product.categoryId,
      brand: product.brand,
      sku: product.sku,
      barcodes: codes.map((row) => row.code),
      packs,
      variants: variants.sort((a, b) => variantLabel(a).localeCompare(variantLabel(b))),
      vatStatus: product.vatStatus,
      trackExpiry: product.trackExpiry,
      forecourt: product.forecourt,
      opensInto:
        product.opensIntoId && product.opensIntoMilli
          ? { productId: product.opensIntoId, litresMilli: product.opensIntoMilli }
          : null,
      reorderLevels: levels,
      customFields: product.customFields,
      archived: product.archivedAt !== null,
    };
  }

  private change<T>(auth: TenantAuth, run: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withClearConflicts(TAKEN, () => this.db.withTenant(tenantContext(auth), run));
  }

  private record(
    tx: TenantTx,
    auth: TenantAuth,
    action: string,
    entityId: string,
    change: { before?: unknown; after: unknown },
  ) {
    return this.audit.record(tx, actorOf(auth), {
      action,
      entityType: action.split('.')[0]!,
      entityId,
      before: change.before === undefined ? null : plain(change.before),
      after: plain(change.after),
    });
  }
}

const TAKEN_CATEGORY = TAKEN.product_categories_tenant_id_name_key;
const TAKEN_FIELD = TAKEN.product_custom_fields_tenant_id_name_key;

const mayManage = (auth: TenantAuth) =>
  effectiveGrant(auth.assignments, 'product.catalogue.manage', null) !== null;

/** A field named like a column of the import file would make that column ambiguous. */
function assertNotAColumn(name: string) {
  const plainName = name.toLowerCase();
  if (
    Object.values(IMPORT_COLUMNS).some((column) => column.toLowerCase() === plainName) ||
    plainName.startsWith(REORDER_COLUMN.trim().toLowerCase())
  )
    refuse('RESERVED_NAME', `"${name}" is already a field of every item. Choose another name.`);
}

function rowsOf(file: Uint8Array): string[][] {
  try {
    return readRows(file);
  } catch (error) {
    if (error instanceof UnreadableFile)
      throw new BadRequestException({ code: 'UNREADABLE_FILE', message: error.message });
    throw error;
  }
}

/** At most this many problems are listed: a wrong column can give one per row. */
const MAX_PROBLEMS = 500;

function summary({ items, problems, unpriced }: ReturnType<typeof checkCatalogueRows>) {
  return {
    items: items.length,
    problemCount: problems.length,
    problems: problems.slice(0, MAX_PROBLEMS),
    unpricedCount: unpriced.length,
    unpriced: unpriced.slice(0, MAX_PROBLEMS),
    preview: items.slice(0, 5).map(({ name, brand, category, unit, priceKobo }) => ({
      name,
      brand,
      category,
      unit,
      priceKobo: priceKobo?.toString() ?? null,
    })),
  };
}

async function importContext(tx: TenantTx, auth: TenantAuth): Promise<ImportContext> {
  const items = await tx
    .select({ name: products.name, brand: products.brand, sku: products.sku })
    .from(products)
    .where(eq(products.kind, 'mart'));
  const codes = await tx.select({ code: barcodes.code }).from(barcodes);
  return {
    stations: await tx
      .select({ id: stations.id, code: stations.code })
      .from(stations)
      .where(isNull(stations.archivedAt))
      .orderBy(asc(stations.code)),
    customFields: await tx
      .select({ id: productCustomFields.id, name: productCustomFields.name })
      .from(productCustomFields)
      .where(isNull(productCustomFields.archivedAt))
      .orderBy(asc(productCustomFields.createdAt)),
    skus: new Set(items.flatMap((item) => (item.sku ? [item.sku] : []))),
    barcodes: new Set(codes.map((row) => row.code)),
    items: new Set(items.map((item) => itemKey(item.name, item.brand))),
    mayPrice: effectiveGrant(auth.assignments, 'price.set', null) !== null,
  };
}

/** Postgres takes at most 65,535 values in one statement. */
async function inChunks<T>(rows: T[], insert: (chunk: T[]) => PromiseLike<unknown>) {
  for (let i = 0; i < rows.length; i += 1000) await insert(rows.slice(i, i + 1000));
}

const fuelView = (row: typeof products.$inferSelect) => ({
  id: row.id,
  name: row.name,
  unit: row.unit,
  presetKey: row.presetKey,
  archived: row.archivedAt !== null,
});
const namedView = (row: { id: string; name: string; archivedAt: Date | null }) => ({
  id: row.id,
  name: row.name,
  archived: row.archivedAt !== null,
});
