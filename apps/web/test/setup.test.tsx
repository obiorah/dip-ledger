import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { parseCalibrationCsv } from '@dip-ledger/domain';
import { createApi } from '../lib/api';
import {
  chartText,
  historyQuery,
  listOf,
  lowLevelText,
  parseLowLevel,
  toMilli,
  type CatalogueOptions,
  type CurrentPrices,
  type Pump,
  type Tank,
} from '../lib/setup';
import { lagosInstant } from '../lib/time';
import { FuelProductTable, ImportResult } from '../components/catalogue';
import { ItemForm } from '../components/ItemForm';
import {
  cancelQuestion,
  PriceHistoryTable,
  PriceTable,
  ReturnDialog,
  ScheduledPrices,
} from '../components/prices';
import { StationForm } from '../components/StationForm';
import { PumpTable, StationTable, TankTable } from '../components/stations';
import {
  archiveQuestion,
  ConfirmDialog,
  deactivateQuestion,
  renameQuestion,
} from '../components/Confirm';
import { tabHref, tabOf } from '../components/useTabParam';
import { countInBoth, layouts } from './layouts';

const read = (...path: string[]) => readFileSync(join(__dirname, '..', ...path), 'utf8');
const page = (...path: string[]) =>
  readFileSync(join(__dirname, '..', 'app', '(office)', ...path, 'page.tsx'), 'utf8');

const nothing = () => undefined;

const tank: Tank = {
  id: 't-1',
  name: 'Tank 1',
  productId: 'p-1',
  productName: 'PMS (petrol)',
  unit: 'litre',
  capacityMilli: '33000000',
  lowLevelMilli: null,
  lowLevelPercent: 10,
  deadStockMilli: '500000',
  archived: false,
  calibration: [
    { dipMm: 0, volumeMilli: '0' },
    { dipMm: 100, volumeMilli: '1250500' },
  ],
};
const pump: Pump = {
  id: 'pu-1',
  name: 'Pump 1',
  archived: false,
  outOfServiceAt: '2026-12-19T08:00:00Z',
  outOfServiceReason: 'Leaking hose',
  nozzles: [
    {
      id: 'n-1',
      name: 'A',
      tankId: 't-1',
      startingMeter: '1000.00',
      meterReading: '1250.50',
      archived: false,
    },
  ],
};

describe('stations, tanks and pumps', () => {
  it('SET-01 SET-14 lists stations with their code and whether they are archived', () => {
    const html = renderToStaticMarkup(
      <StationTable
        stations={[
          {
            id: 's-1',
            name: 'Ikeja',
            code: 'IKJ',
            address: '1 Allen Avenue',
            state: 'Lagos',
            lga: 'Ikeja',
            gps: null,
            nmdpraLicenceNo: null,
            recordingMode: 'per_transaction',
            archived: true,
          },
        ]}
      />,
    );
    expect(html).toContain('IKJ');
    expect(html).toContain('/stations/s-1');
    expect(html).toContain('Archived');
  });

  it('BR-SHF-11 the station form shows how sales are recorded, each sale unless set otherwise', () => {
    const station = {
      id: 's-1',
      name: 'Ikeja',
      code: 'IKJ',
      address: '1 Allen Avenue',
      state: 'Lagos',
      lga: 'Ikeja',
      gps: null,
      nmdpraLicenceNo: null,
      recordingMode: 'totals' as const,
      archived: false,
    };
    const set = renderToStaticMarkup(
      <StationForm station={station} submitLabel="Save" onSubmit={nothing} />,
    );
    expect(set).toMatch(/<option value="totals" selected="">/);
    expect(set).toContain('A change applies to shifts opened after it.');
    const fresh = renderToStaticMarkup(<StationForm submitLabel="Add" onSubmit={nothing} />);
    expect(fresh).toMatch(/<option value="per_transaction" selected="">/);
  });

  it('SET-03 shows capacity, alert, dead stock and the dip chart', () => {
    const html = renderToStaticMarkup(
      <TankTable tanks={[tank]} selectedId={null} onSelect={null} />,
    );
    for (const text of ['33,000 litre', '10% of capacity', '500 litre', '2 rows'])
      expect(html).toContain(text);
    expect(html).not.toContain('Change');
  });

  it('SET-03 reads the alert as an amount or a share, and a chart back as it was shown', () => {
    expect(parseLowLevel('')).toBeNull();
    expect(parseLowLevel('10 %')).toEqual({ percent: 10 });
    expect(parseLowLevel('3,300')).toEqual({ milli: '3300000' });
    expect(() => parseLowLevel('0%')).toThrow('1% to 100%');
    expect(lowLevelText({ ...tank, lowLevelMilli: '3300000', lowLevelPercent: null })).toBe(
      '3,300 litre',
    );
    expect(parseCalibrationCsv(chartText(tank.calibration))).toEqual({
      rows: [
        { dipMm: 0, volumeMilli: 0n },
        { dipMm: 100, volumeMilli: 1_250_500n },
      ],
      problems: [],
    });
  });

  it('SET-04 SET-06 shows each nozzle’s tank and meters, and why a pump is out of service', () => {
    const html = renderToStaticMarkup(
      <PumpTable pumps={[pump]} tanks={[tank]} selectedId={null} />,
    );
    for (const text of ['Tank 1', '1000.00', '1250.50', 'Leaking hose', '19 Dec 2026, 9:00 am'])
      expect(html).toContain(text);
  });

  it('SET-04 NFR-18 a pump is one row, and its stacked row on a phone shows every column', () => {
    const two: Pump = {
      ...pump,
      nozzles: [
        ...pump.nozzles,
        { ...pump.nozzles[0]!, id: 'n-2', name: 'B', startingMeter: '2000.00', archived: true },
      ],
    };
    const html = renderToStaticMarkup(
      <PumpTable pumps={[two]} tanks={[tank]} selectedId="pu-1" actions={() => 'Change'} />,
    );
    // One table row for the pump, selected because its card is open.
    expect(html.match(/<tr class="selected">/g)).toHaveLength(1);
    const phone = html.slice(html.indexOf('<ul class="mob'));
    for (const label of ['Status', 'Nozzle', 'Draws from', 'Starting meter', 'Meter now'])
      expect(phone).toContain(`<dt class="muted">${label}</dt>`);
    for (const text of ['Pump 1', 'B', '(archived)', '2000.00', 'Leaking hose', 'Change'])
      expect(phone).toContain(text);
  });

  it('SET-03 a tank’s Change says which tank, and its row is marked while its card is open', () => {
    const html = renderToStaticMarkup(
      <TankTable tanks={[tank]} selectedId="t-1" onSelect={nothing} />,
    );
    expect(html).toContain('aria-label="Change Tank 1"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('<tr class="selected">');
  });

  it('SET-14 archive asks first, in one shared dialog with today’s words', () => {
    expect(archiveQuestion('Ikeja')).toEqual({
      text: 'Archive Ikeja? Its records are kept.',
      yes: 'Archive',
    });
    const html = renderToStaticMarkup(
      <ConfirmDialog question={archiveQuestion('nozzle A')} onAnswer={nothing} />,
    );
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('Archive nozzle A? Its records are kept.');
    // The safe answer comes first and has the focus; going ahead is the second, red button.
    expect(html.indexOf('Not now')).toBeLessThan(html.indexOf('>Archive<'));
    expect(html).toMatch(/<button type="button" class="btn alt" autofocus="">Not now<\/button>/);
    expect(html).toContain('class="btn danger">Archive</button>');
    // Nothing is asked until there is a question.
    expect(
      renderToStaticMarkup(<ConfirmDialog question={null} onAnswer={nothing} />),
    ).not.toContain('Not now');
  });

  it('SET-02 SET-14 rename asks in the shared dialog with one text field, filled with today’s name', () => {
    const question = renameQuestion('Lubricants', 'category');
    expect(question.text).toBe('Rename category Lubricants');
    expect(renameQuestion('PMS').text).toBe('Rename PMS');
    const html = renderToStaticMarkup(<ConfirmDialog question={question} onAnswer={nothing} />);
    expect(html).toContain('class="confirm"');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('<span>New name</span>');
    expect(html).toMatch(
      /<input class="field" autofocus="" required="" maxLength="80" value="Lubricants"\/>/,
    );
    expect(html).toContain('<button type="button" class="btn alt">Cancel</button>');
    expect(html).toContain('<button type="submit" class="btn">Rename</button>');
    // Products asks no browser prompt any more.
    for (const file of ['app/(office)/products/page.tsx', 'components/Confirm.tsx'])
      expect(readFileSync(join(__dirname, '..', file), 'utf8')).not.toContain('window.prompt');
  });
});

describe('products and the catalogue', () => {
  const options: CatalogueOptions = {
    mayEdit: true,
    categories: [{ id: 'c-1', name: 'Oils', archived: false, starterKey: 'lubricants' }],
    customFields: [{ id: 'f-1', name: 'Shelf', archived: false }],
    litreItems: [{ id: 'i-9', name: 'Engine oil, loose' }],
    starterCategories: [
      { key: 'lubricants', name: 'Lubricants', grades: ['20W-50'], sizes: ['4L'], loaded: true },
    ],
  };

  it('SET-02 offers changes to fuel products only to someone who may make them', () => {
    const products = [
      { id: 'p-1', name: 'PMS', unit: 'litre' as const, presetKey: 'PMS', archived: false },
    ];
    expect(renderToStaticMarkup(<FuelProductTable products={products} />)).not.toContain(
      'Deactivate',
    );
    expect(
      renderToStaticMarkup(
        <FuelProductTable products={products} onToggle={nothing} onRename={nothing} />,
      ),
    ).toContain('Deactivate');
  });

  it('SET-07 SET-09 the item form shows packs, levels, custom fields and the usual grades', () => {
    const html = renderToStaticMarkup(
      <ItemForm
        options={options}
        stations={[{ id: 's-1', name: 'Ikeja' }]}
        onSubmit={nothing}
        item={{
          id: 'i-1',
          name: 'Engine oil',
          unit: 'can',
          categoryId: 'c-1',
          brand: null,
          sku: null,
          barcodes: ['6150001'],
          packs: [{ name: 'Carton', factorMilli: '12000' }],
          variants: [{ size: '4L', grade: '20W-50', colour: null }],
          vatStatus: 'standard',
          trackExpiry: false,
          forecourt: false,
          opensInto: null,
          reorderLevels: [{ stationId: 's-1', levelMilli: '24000' }],
          customFields: { 'f-1': 'B2' },
          archived: false,
          mayEdit: true,
        }}
      />,
    );
    for (const text of ['6150001', 'value="Carton"', 'value="12"', 'value="24"', 'value="B2"'])
      expect(html).toContain(text);
    expect(html).toContain('<option value="20W-50">');
    expect(toMilli('1.5', 'Pack')).toBe('1500');
    expect(listOf('a, b;a\n c')).toEqual(['a', 'b', 'c']);
  });

  it('SET-08 shows errors by row and column, and offers the import only when there are none', () => {
    const bad = renderToStaticMarkup(
      <ImportResult
        onConfirm={nothing}
        check={{
          items: 2,
          problemCount: 1,
          problems: [{ row: 3, column: 'VAT', message: 'Use Standard, Zero-rated or Exempt.' }],
          unpricedCount: 0,
          unpriced: [],
          preview: [],
        }}
      />,
    );
    expect(bad).toContain('<td>3</td><td>VAT</td>');
    expect(bad).not.toContain('<button');
    const clean = renderToStaticMarkup(
      <ImportResult
        onConfirm={nothing}
        check={{
          items: 3000,
          problemCount: 0,
          problems: [],
          unpricedCount: 0,
          unpriced: [],
          preview: [
            { name: 'Water', brand: null, category: null, unit: 'bottle', priceKobo: '25000' },
          ],
        }}
      />,
    );
    expect(clean).toContain('Import 3000 items');
    expect(clean).toContain('Water · bottle · ₦250.00');
    expect(clean).not.toContain('without a price');
  });

  it('SET-08 flags the rows that will be imported without their price', () => {
    const html = renderToStaticMarkup(
      <ImportResult
        onConfirm={nothing}
        check={{
          items: 2,
          problemCount: 0,
          problems: [],
          unpricedCount: 1,
          unpriced: [{ row: 2, column: 'Price (naira)', message: 'Imported without one.' }],
          preview: [],
        }}
      />,
    );
    expect(html).toContain('1 item will be imported without a price');
    expect(html).toContain('<td>2</td><td>Price (naira)</td>');
    expect(html).toContain('Import 2 items');
  });

  it('SET-08 sends the file as it is, and passes on problems the API lists', async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: 'The file has errors.',
            problems: [{ row: 2, column: 'Name', message: 'Missing' }],
          }),
          { status: 400 },
        ),
    );
    const api = createApi('https://api.test', fetchImpl as unknown as typeof fetch);
    const file = new Blob(['Name']);
    await expect(api.importItems(file)).rejects.toMatchObject({
      message: 'The file has errors.',
      problems: [{ row: 2, column: 'Name', message: 'Missing' }],
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.test/catalogue/import',
      expect.objectContaining({
        body: file,
        headers: { 'content-type': 'application/octet-stream' },
      }),
    );
  });

  const engineOil = {
    id: 'i-1',
    name: 'Engine oil',
    unit: 'can',
    categoryId: 'c-1',
    brand: null,
    sku: null,
    barcodes: ['6150001'],
    packs: [{ name: 'Carton', factorMilli: '12000' }],
    variants: [{ size: '4L', grade: '20W-50', colour: null }],
    vatStatus: 'standard' as const,
    trackExpiry: false,
    forecourt: false,
    opensInto: null,
    reorderLevels: [{ stationId: 's-1', levelMilli: '24000' }],
    customFields: { 'f-1': 'B2' },
    archived: false,
    mayEdit: false,
  };

  it('BR-MRT-03 the item form says what a drum is opened into and how many litres it holds', () => {
    const shown = (given: {
      opensInto?: { productId: string; litresMilli: string };
      id?: string;
    }) =>
      renderToStaticMarkup(
        <ItemForm
          options={options}
          stations={[]}
          onSubmit={nothing}
          item={{ ...engineOil, unit: 'drum', mayEdit: true, ...given }}
        />,
      );
    const drum = shown({ opensInto: { productId: 'i-9', litresMilli: '208000' } });
    expect(drum).toMatch(/<option value="i-9" selected="">Engine oil, loose<\/option>/);
    expect(drum).toMatch(/Litres in one drum<input[^>]*value="208"/);
    expect(shown({})).toContain('It is not opened');
    expect(shown({})).not.toContain('Litres in one');
    // The litres themselves are not opened into anything, least of all themselves.
    expect(shown({ id: 'i-9' })).not.toContain('Opening a drum');
  });

  it('POS-12 the item form marks an item that attendants sell at the pumps', () => {
    const shown = (forecourt: boolean) =>
      renderToStaticMarkup(
        <ItemForm
          options={options}
          stations={[{ id: 's-1', name: 'Ikeja' }]}
          onSubmit={nothing}
          item={{ ...engineOil, forecourt, mayEdit: true }}
        />,
      );
    const box = /<input type="checkbox"( checked="")?\/>Attendants sell it at the pumps/;
    expect(shown(true).match(box)?.[1]).toBe(' checked=""');
    expect(shown(false).match(box)?.[1]).toBeUndefined();
  });

  it('SET-07 W092 a read-only item shows everything it holds, but no buttons', () => {
    const html = renderToStaticMarkup(
      <ItemForm
        options={options}
        stations={[{ id: 's-1', name: 'Ikeja' }]}
        onSubmit={nothing}
        readOnly
        item={engineOil}
      />,
    );
    for (const text of ['6150001', 'value="Carton"', 'value="12"', 'value="24"', 'value="B2"'])
      expect(html).toContain(text);
    expect(html).toContain('<fieldset disabled=""');
    // The server still refuses a change from someone who may not make it; the form offers none.
    expect(html).not.toContain('<button');
    const editable = renderToStaticMarkup(
      <ItemForm
        options={options}
        stations={[{ id: 's-1', name: 'Ikeja' }]}
        onSubmit={nothing}
        item={{ ...engineOil, mayEdit: true }}
      />,
    );
    for (const text of ['Add a pack unit', 'Add a variant', 'Remove', 'Save item'])
      expect(editable).toContain(text);
  });

  it('SET-07 SET-09 W093 archiving an item, a category or a custom field asks first; using it again does not', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog question={archiveQuestion('Engine oil')} onAnswer={nothing} />,
    );
    expect(html).toContain('Archive Engine oil? Its records are kept.');
    expect(html).toContain('>Not now</button>');
    const source = page('products');
    expect(source).toContain('!item.archived && !(await ask(archiveQuestion(item.name)))');
    expect(source).toContain(
      '!row.archived && !(await ask(archiveQuestion(`${what} ${row.name}`)))',
    );
  });

  it('SET-02 deactivating a fuel product asks first, and its buttons say which product', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog question={deactivateQuestion('PMS')} onAnswer={nothing} />,
    );
    expect(html).toContain('Deactivate PMS? You can activate it again.');
    expect(html).toContain('>Deactivate</button>');
    expect(page('products')).toContain(
      '!product.archived && !(await ask(deactivateQuestion(product.name)))',
    );
    const table = renderToStaticMarkup(
      <FuelProductTable
        products={[{ id: 'p-1', name: 'PMS', unit: 'litre', presetKey: 'PMS', archived: false }]}
        onToggle={nothing}
        onRename={nothing}
      />,
    );
    expect(countInBoth(table, /aria-label="Deactivate PMS"/g)).toBe(1);
    expect(countInBoth(table, /aria-label="Rename PMS"/g)).toBe(1);
  });

  it('SET-02 SET-07 SET-10 each tab of Products and Prices has its own address, so Back works', () => {
    const tabs = ['items', 'fuel', 'lists', 'import'] as const;
    expect(tabOf(tabs, null)).toBe('items');
    expect(tabOf(tabs, 'import')).toBe('import');
    expect(tabOf(tabs, 'nonsense')).toBe('items');
    expect(tabHref('/products', '', tabs, 'fuel')).toBe('/products?tab=fuel');
    expect(tabHref('/products', '?tab=fuel', tabs, 'items')).toBe('/products');
    expect(tabHref('/prices', '?x=1&tab=mart', ['fuel', 'mart', 'history'], 'history')).toBe(
      '/prices?x=1&tab=history',
    );
    // A new history entry for each tab, so Back goes to the tab before.
    expect(read('components', 'useTabParam.ts')).toContain('router.push(tabHref(');
    expect(read('components', 'usePlanTabs.ts')).toContain('useTabParam(');
    for (const name of ['products', 'prices']) expect(page(name)).toContain('usePlanTabs(');
  });

  it('says which value of a form is wrong, not only that the request is invalid', async () => {
    const api = createApi(
      'https://api.test',
      (async () =>
        new Response(
          JSON.stringify({
            message: 'Invalid request',
            issues: [{ path: 'code', message: 'Use 1 to 10 letters, digits or dashes' }],
          }),
          { status: 400 },
        )) as typeof fetch,
    );
    await expect(api.stationDetails()).rejects.toThrow('Use 1 to 10 letters, digits or dashes');
  });
});

describe('prices', () => {
  const current: CurrentPrices = {
    now: '2026-12-19T09:00:00Z',
    maySet: true,
    stations: [
      { id: 's-1', name: 'Ikeja', mayReturnToCompanyPrice: true },
      { id: 's-2', name: 'Lekki', mayReturnToCompanyPrice: false },
    ],
    products: [{ id: 'p-1', name: 'PMS', unit: 'litre', packs: [] }],
    prices: ['s-1', 's-2'].reduce(
      (prices, stationId) => [
        ...prices,
        {
          id: stationId,
          productId: 'p-1',
          unitId: null,
          stationId,
          priceKobo: '97000',
          effectiveAt: '2026-12-18T09:00:00Z',
          endsAt: stationId === 's-2' ? '2026-12-20T09:00:00Z' : null,
        },
      ],
      [
        {
          id: 'c',
          productId: 'p-1',
          unitId: null as string | null,
          stationId: null as string | null,
          priceKobo: '95050',
          effectiveAt: '2026-12-01T09:00:00Z',
          endsAt: null as string | null,
        },
      ],
    ),
  };

  it('SET-10 BR-PRC-01 shows the price in force per station, and Return to company price', () => {
    const html = renderToStaticMarkup(<PriceTable current={current} onReturn={nothing} />);
    expect(html).toContain('₦950.50');
    expect(html).toContain('₦970.00');
    // Lekki's price ends tomorrow, then the company's applies.
    expect(html).toContain('₦950.50 from 20 Dec 2026, 10:00 am');
    // Only where this person may end it, in the table and in the stacked row on a phone.
    expect(countInBoth(html, />Return to company price</g)).toBe(1);
  });

  const later = (id: string, stationId: string | null) => ({
    id,
    productId: 'p-1',
    unitId: null,
    stationId,
    priceKobo: '99000',
    effectiveAt: '2026-12-21T05:00:00Z',
    endsAt: null,
  });

  it('SET-10 lists scheduled prices, with Cancel for someone who sets prices, and a manager for their own station', () => {
    const prices = [...current.prices, later('f-1', null), later('f-2', 's-1')];
    const html = renderToStaticMarkup(
      <ScheduledPrices current={{ ...current, prices }} onCancel={nothing} />,
    );
    expect(countInBoth(html, />₦990.00 from 21 Dec 2026, 6:00 am</g)).toBe(2);
    expect(countInBoth(html, />Cancel<\/button>/g)).toBe(2);
    // ADR 0007, item 11: the manager of Ikeja (s-1) cancels Ikeja's scheduled price, not the company's.
    const manager = renderToStaticMarkup(
      <ScheduledPrices current={{ ...current, maySet: false, prices }} onCancel={nothing} />,
    );
    expect(countInBoth(manager, />Cancel<\/button>/g)).toBe(1);
    const reader = renderToStaticMarkup(
      <ScheduledPrices
        current={{
          ...current,
          maySet: false,
          stations: current.stations.map((one) => ({ ...one, mayReturnToCompanyPrice: false })),
          prices,
        }}
        onCancel={nothing}
      />,
    );
    expect(reader).toContain('₦990.00');
    expect(reader).not.toContain('Cancel<');
    expect(renderToStaticMarkup(<ScheduledPrices current={current} onCancel={nothing} />)).toBe('');
  });

  it('SET-10 Return to company price is offered for a station that only has scheduled prices', () => {
    const html = renderToStaticMarkup(
      <PriceTable
        current={{ ...current, prices: [current.prices[0]!, later('f-2', 's-1')] }}
        onReturn={nothing}
      />,
    );
    expect(countInBoth(html, />Return to company price</g)).toBe(1);
  });

  it('SET-10 the confirmation lists the scheduled prices it cancels', () => {
    const html = renderToStaticMarkup(
      <ReturnDialog
        target={{
          productId: 'p-1',
          unitId: null,
          stationId: 's-1',
          label: 'PMS at Ikeja',
          ends: true,
          scheduled: [later('f-2', 's-1')],
        }}
        onConfirm={nothing}
        onClose={nothing}
      />,
    );
    expect(html).toContain('will be cancelled');
    expect(html).toContain('₦990.00 from 21 Dec 2026, 6:00 am');
  });

  it('SET-12 the history shows who set a price, the old one and who ended it', () => {
    const html = renderToStaticMarkup(
      <PriceHistoryTable
        changes={[
          {
            id: 'h',
            product: 'PMS',
            unit: 'litre',
            station: 'Ikeja',
            oldPriceKobo: '95050',
            priceKobo: '97000',
            effectiveAt: '2026-12-18T09:00:00Z',
            setBy: 'Ada Obi',
            setAt: '2026-12-17T09:00:00Z',
            endsAt: '2026-12-19T09:00:00Z',
            endedBy: 'Tunde Bello',
            cancelledAt: null,
            cancelledBy: null,
          },
          {
            id: 'x',
            product: 'PMS',
            unit: 'litre',
            station: null,
            oldPriceKobo: '95050',
            priceKobo: '99000',
            effectiveAt: '2026-12-21T05:00:00Z',
            setBy: 'Ada Obi',
            setAt: '2026-12-17T09:00:00Z',
            endsAt: null,
            endedBy: null,
            cancelledAt: '2026-12-18T11:00:00Z',
            cancelledBy: 'Bisi Ade',
          },
        ]}
      />,
    );
    for (const text of [
      '₦950.50',
      '₦970.00',
      'Ada Obi',
      'by Tunde Bello',
      '18 Dec 2026, 10:00 am',
      'by Bisi Ade, 18 Dec 2026, 12:00 pm',
    ])
      expect(html).toContain(text);
    expect(historyQuery({ kind: 'fuel', stationId: 's-1', offset: 0 }, 'csv')).toBe(
      '?stationId=s-1&kind=fuel&format=csv',
    );
  });

  it('SET-10 cancelling a scheduled price asks first, in the shared dialog', () => {
    const html = renderToStaticMarkup(
      <ConfirmDialog question={cancelQuestion('PMS (Company), ₦990.00')} onAnswer={nothing} />,
    );
    expect(html).toContain('Cancel this scheduled price? PMS (Company), ₦990.00');
    expect(html).toContain('>Cancel the price</button>');
    expect(page('prices')).toContain('if (await ask(cancelQuestion(label)))');
    expect(page('prices')).not.toContain('window.confirm');
    // Return to company price keeps its own words, in the same dialog.
    const back = renderToStaticMarkup(
      <ReturnDialog
        target={{
          productId: 'p-1',
          unitId: null,
          stationId: 's-1',
          label: 'PMS at Ikeja',
          ends: true,
          scheduled: [],
        }}
        onConfirm={nothing}
        onClose={nothing}
      />,
    );
    expect(back).toContain('class="confirm"');
    expect(back).toContain('Return PMS at Ikeja to the company price?');
    expect(back).toContain('>Keep as it is</button>');
    expect(back).toContain('>Return to company price</button>');
  });

  it('NFR-18 SET-12 a history row stacked on a phone shows every column', () => {
    const { mob } = layouts(
      renderToStaticMarkup(
        <PriceHistoryTable
          changes={[
            {
              id: 'h',
              product: 'PMS',
              unit: 'litre',
              station: 'Ikeja',
              oldPriceKobo: '95050',
              priceKobo: '97000',
              effectiveAt: '2026-12-18T09:00:00Z',
              setBy: 'Ada Obi',
              setAt: '2026-12-17T09:00:00Z',
              endsAt: '2026-12-19T09:00:00Z',
              endedBy: 'Tunde Bello',
              cancelledAt: null,
              cancelledBy: null,
            },
          ]}
        />,
      ),
    );
    for (const label of ['Product', 'Where', 'Old price', 'New price', 'Set by', 'Ends'])
      expect(mob).toContain(`<dt class="muted">${label}</dt>`);
    for (const text of ['18 Dec 2026, 10:00 am', 'Ikeja', '₦950.50', '₦970.00', 'by Tunde Bello'])
      expect(mob).toContain(text);
  });

  it('SET-10 a start time is typed in Lagos time', () => {
    expect(lagosInstant('2026-12-20T06:00')).toBe('2026-12-20T06:00:00+01:00');
    expect(() => lagosInstant('')).toThrow('Choose a date and time.');
  });
});
