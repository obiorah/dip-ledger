import { fireEvent, render, screen } from '@testing-library/react-native';
import { stockDrumOpeningUpload } from '@dip-ledger/contracts';
import { checkWritable, SHOWN_UNTIL_SYNCED } from '../sync/writable';
import { expectTouchTargets } from '../testing/touch';
import { drumOpeningRow, OpenDrumScreen, type NewDrumOpening } from './OpenDrumScreen';
import {
  EMPTY_STOCK,
  readStock,
  rememberDrums,
  STOCK_WATCHED,
  type DrumState,
  type StockDb,
  type StockSnapshot,
} from './stock-store';

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const drum = (n: number, name: string): DrumState => ({
  productId: uuid(n),
  name: `${name}, drum`,
  unit: 'drum',
  intoProductId: uuid(n + 1),
  intoName: `${name}, loose`,
  litresMilli: 208_000n,
});
const ENGINE = drum(10, 'Engine oil');
const GEAR = drum(20, 'Gear oil');

async function openDrum(given: Partial<StockSnapshot>) {
  const saved: NewDrumOpening[] = [];
  const onBack = jest.fn();
  await render(
    <OpenDrumScreen
      snapshot={{ ...EMPTY_STOCK, stationId: uuid(3), ...given }}
      onSave={async (each) => void saved.push(each)}
      onBack={onBack}
    />,
  );
  return { saved, onBack };
}
const press = (name: string) => {
  expectTouchTargets();
  return fireEvent.press(screen.getByRole('button', { name }));
};

describe('opening a drum on the phone', () => {
  it('BR-MRT-03 says what the drum becomes before it is saved; only whole drums', async () => {
    const { saved, onBack } = await openDrum({ drums: [ENGINE, GEAR] });
    await press('Save: drum opened');
    expect(saved).toEqual([]);
    await fireEvent.press(screen.getByText('Gear oil, drum: 208 litres each'));
    expect(screen.getByText('Becomes 208 litres of Gear oil, loose.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('How many drums?'), '1.5');
    expect(screen.getByText('Type a whole number, such as 1.')).toBeTruthy();
    await press('Save: drum opened');
    expect(saved).toEqual([]);
    await fireEvent.changeText(screen.getByLabelText('How many drums?'), '2');
    expect(screen.getByText('Becomes 416 litres of Gear oil, loose.')).toBeTruthy();
    expect(screen.getByText('If the books have no such drum, the manager is told.')).toBeTruthy();
    await press('Save: drum opened');
    expect(saved).toEqual([{ drum: GEAR, drumsMilli: 2_000n, note: '' }]);
    expect(onBack).toHaveBeenCalled();
  });

  it('BR-MRT-03 the only drum is chosen already, and what was not sent yet is listed', async () => {
    const { saved } = await openDrum({
      drums: [ENGINE],
      drumOpenings: [
        {
          id: uuid(40),
          name: 'Engine oil, drum',
          unit: 'drum',
          intoName: 'Engine oil, loose',
          drumsMilli: 2_000n,
          litresMilli: 416_000n,
          openedAt: '2027-01-02T08:00:00.000Z',
        },
      ],
    });
    expect(screen.getByText('Not sent yet')).toBeTruthy();
    expect(screen.getByText('Becomes 416 litres of Engine oil, loose.')).toBeTruthy();
    await press('Save: drum opened');
    expect(saved).toEqual([{ drum: ENGINE, drumsMilli: 1_000n, note: '' }]);
  });

  it('BR-MRT-03 saves the row the server takes', () => {
    const row = drumOpeningRow({ drum: ENGINE, drumsMilli: 1_000n, note: 'New one' })(
      new Date('2027-01-02T08:00:00Z'),
    );
    checkWritable('stock_drum_openings', row);
    const shown = SHOWN_UNTIL_SYNCED.stock_drum_openings ?? [];
    const sent = Object.fromEntries(Object.entries(row).filter(([key]) => !shown.includes(key)));
    expect(stockDrumOpeningUpload.parse(sent)).toEqual({
      product_id: ENGINE.productId,
      drums_milli: '1000',
      into_product_id: ENGINE.intoProductId,
      litres_each_milli: '208000',
      note: 'New one',
    });
  });

  it('BR-MRT-03 keeps the drums of the last sync token; an older server that names none changes nothing', async () => {
    const ran: [string, unknown[]?][] = [];
    const tx = { execute: async (sql: string, params?: unknown[]) => void ran.push([sql, params]) };
    await rememberDrums(tx, undefined);
    expect(ran).toEqual([]);
    await rememberDrums(tx, [
      { productId: ENGINE.productId, intoProductId: ENGINE.intoProductId, litresMilli: '208000' },
    ]);
    expect(ran.map(([, params]) => params)).toEqual([
      undefined,
      [ENGINE.productId, ENGINE.intoProductId, '208000'],
    ]);
  });

  it('BR-MRT-03 reads the drums and this phone’s own openings', async () => {
    const db: StockDb = {
      getAll: async <T,>(sql: string) => {
        if (/FROM stock_drums /.test(sql))
          return [
            {
              id: ENGINE.productId,
              name: ENGINE.name,
              unit: 'drum',
              into_product_id: ENGINE.intoProductId,
              into_name: ENGINE.intoName,
              litres_milli: '208000',
            },
          ] as T[];
        if (/FROM stock_drum_openings /.test(sql))
          return [
            {
              id: uuid(40),
              name: ENGINE.name,
              unit: 'drum',
              into_name: ENGINE.intoName,
              drums_milli: '2000',
              litres_each_milli: '208000',
              opened_at: '2027-01-02T08:00:00.000Z',
            },
          ] as T[];
        return [];
      },
      onChangeWithCallback: () => undefined,
    };
    const read = await readStock(db);
    expect(read.drums).toEqual([ENGINE]);
    expect(read.drumOpenings).toEqual([
      expect.objectContaining({ drumsMilli: 2_000n, litresMilli: 416_000n }),
    ]);
    expect(STOCK_WATCHED).toEqual(expect.arrayContaining(['stock_drums', 'stock_drum_openings']));
  });
});
