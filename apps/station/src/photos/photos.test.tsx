import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useImperativeHandle, type Ref } from 'react';
import { Text } from 'react-native';
import { ApiError, NetworkError, type StationApi } from '../api';
import { CardTerminals } from '../screens/CardTerminals';
import { OpenShiftScreen, type MeterPhoto } from '../screens/OpenShiftScreen';
import { EMPTY_SNAPSHOT } from '../sync/local-sync';
import type { NozzleState } from '../sync/shifts';
import { SyncIndicator } from '../SyncIndicator';
import {
  loadCamera,
  NoCamera,
  PhotoCamera,
  PhotoCameraContext,
  pictureSizeFor,
  RECEIPT_PHOTO,
  type PhotoCameraComponent,
} from './PhotoCamera';
import { PhotoNotice } from './PhotoNotice';
import {
  base64Bytes,
  base64Size,
  memoryPhotoStore,
  photoOf,
  refuseWithRecord,
  sendPhotos,
  type TakenPhoto,
} from './photo-store';
import { expectTouchTargets } from '../testing/touch';

/** NFR-16: before each press, every control on the screen is 48 dp or more. */
const tap = (control: Parameters<typeof fireEvent.press>[0]) => {
  expectTouchTargets();
  return fireEvent.press(control);
};

const uuid = (n: number) => `0193f5d2-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SHIFT = uuid(30);
const TOTAL = uuid(31);
const NOZZLE = uuid(40);
const GRACE = uuid(5);
// A JPEG's first bytes, FF D8 FF E0 00 10, then "JFIF".
const JPEG = '/9j/4AAQSkZJRg==';
const TAKEN: TakenPhoto = { content: JPEG, sizeBytes: base64Size(JPEG) };

/** expo-camera's own picture call, for the one test of the real photo screen. */
const mockTakePicture = jest.fn();
function MockCameraView({ ref, onCameraReady }: { ref: Ref<object>; onCameraReady: () => void }) {
  useImperativeHandle(ref, () => ({
    takePictureAsync: mockTakePicture,
    getAvailablePictureSizesAsync: async () => [],
  }));
  return <Text onPress={onCameraReady}>Camera ready</Text>;
}
jest.mock('expo-camera', () => ({
  CameraView: MockCameraView,
  useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn(), jest.fn()],
}));

/** A camera that takes the same photo at once. */
const FakeCamera: PhotoCameraComponent = ({ title, onTaken, onCancel }) => (
  <>
    <Text>{title}</Text>
    <Text onPress={() => onTaken(TAKEN)}>Snap</Text>
    <Text onPress={onCancel}>Close camera</Text>
  </>
);

function fakeApi(overrides: Partial<StationApi> = {}) {
  const calls: string[] = [];
  const api = {
    documentUpload: jest.fn(async () => {
      calls.push('upload');
      return {
        status: 'upload' as const,
        uploadUrl: 'https://files.test/put',
        headers: { 'content-type': 'image/jpeg' },
      };
    }),
    documentPut: jest.fn(async () => {
      calls.push('put');
    }),
    documentStored: jest.fn(async () => {
      calls.push('stored');
    }),
    ...overrides,
  } as unknown as StationApi;
  return { api, calls };
}

describe('photo bytes', () => {
  it('NFR-22 reads the camera base64 into the JPEG bytes', () => {
    expect([...base64Bytes(JPEG)]).toEqual([
      0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
    ]);
    expect(base64Size(JPEG)).toBe(10);
  });

  it('NFR-22 keeps a JPEG and refuses one too large or not a JPEG', () => {
    expect(photoOf(JPEG)).toEqual(TAKEN);
    expect(photoOf('iVBORw0KGgo=')).toBe('unreadable');
    expect(photoOf('')).toBe('unreadable');
    // Over 2 MB: 2,000,001 bytes is 2,666,668 base64 characters.
    expect(photoOf(JPEG.slice(0, 8) + 'A'.repeat(2_666_668))).toBe('too-large');
  });

  it('NFR-22 takes photos at the largest size whose longest side is 1600 or less', () => {
    expect(pictureSizeFor(['4000x3000', '1600x1200', '1280x720', '640x480'])).toBe('1600x1200');
    expect(pictureSizeFor(['4000x3000'])).toBeUndefined();
    expect(pictureSizeFor(['Photo', '1280x960'])).toBe('1280x960');
  });
});

describe('sending photos', () => {
  it('NFR-22 sends a photo only after its record has gone up, then forgets it', async () => {
    const pending = new Set([SHIFT]);
    const store = memoryPhotoStore(pending);
    await store.add({
      docType: 'meter_photo',
      entityId: SHIFT,
      nozzleId: NOZZLE,
      taken: TAKEN,
      createdBy: GRACE,
    });
    const { api, calls } = fakeApi();

    expect(await sendPhotos(store, api, 'token')).toBe(0);
    expect(calls).toEqual([]);

    pending.delete(SHIFT);
    expect(await sendPhotos(store, api, 'token')).toBe(1);
    expect(calls).toEqual(['upload', 'put', 'stored']);
    expect(api.documentUpload).toHaveBeenCalledWith('token', {
      id: expect.any(String),
      docType: 'meter_photo',
      entityId: SHIFT,
      nozzleId: NOZZLE,
      contentType: 'image/jpeg',
      sizeBytes: 10,
    });
    expect(
      [...(jest.mocked(api.documentPut!).mock.calls[0]![2] as Uint8Array)].slice(0, 3),
    ).toEqual([0xff, 0xd8, 0xff]);
    expect(store.photos).toEqual([]);
  });

  it('NFR-22 forgets a photo the server kept already, without sending it again', async () => {
    const store = memoryPhotoStore();
    await store.add({
      docType: 'terminal_summary',
      entityId: TOTAL,
      taken: TAKEN,
      createdBy: GRACE,
    });
    const { api, calls } = fakeApi({
      documentUpload: jest.fn(async () => ({ status: 'stored' as const })),
    });
    expect(await sendPhotos(store, api, 'token')).toBe(1);
    expect(calls).toEqual([]);
    expect(store.photos).toEqual([]);
  });

  it('NFR-22 keeps photos on the device while offline, and while the record is not on the server', async () => {
    const store = memoryPhotoStore();
    await store.add({
      docType: 'terminal_summary',
      entityId: TOTAL,
      taken: TAKEN,
      createdBy: GRACE,
    });
    const offline = fakeApi({
      documentUpload: jest.fn(async () => {
        throw new NetworkError();
      }),
    });
    expect(await sendPhotos(store, offline.api, 'token')).toBe(0);
    const held = fakeApi({
      documentUpload: jest.fn(async () => {
        throw new ApiError(404, 'NOT_FOUND', 'Not found');
      }),
    });
    expect(await sendPhotos(store, held.api, 'token')).toBe(0);
    expect(store.photos).toHaveLength(1);
    expect(store.photos[0]!.problem).toBeNull();
  });

  it('NFR-22 keeps a refused photo with the reason, such as a full plan, and tries it no more', async () => {
    const store = memoryPhotoStore();
    await store.add({
      docType: 'terminal_summary',
      entityId: TOTAL,
      taken: TAKEN,
      createdBy: GRACE,
    });
    const reason =
      "Your plan's storage is full, so this photo was not kept. The record itself is saved.";
    const { api } = fakeApi({
      documentUpload: jest.fn(async () => {
        throw new ApiError(403, 'PLAN_LIMIT_REACHED', reason);
      }),
    });
    await sendPhotos(store, api, 'token');
    expect(store.photos[0]!.problem).toBe(reason);
    await sendPhotos(store, api, 'token');
    expect(api.documentUpload).toHaveBeenCalledTimes(1);

    const onDismiss = jest.fn();
    await render(
      <PhotoNotice
        summary={{
          waiting: 0,
          notKept: [{ id: store.photos[0]!.id, docType: 'terminal_summary', problem: reason }],
        }}
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByText(`A photo was not kept: ${reason}`)).toBeTruthy();
    await tap(screen.getByText('Dismiss'));
    expect(onDismiss).toHaveBeenCalledWith(store.photos[0]!.id);
  });

  it('NFR-22 sends nothing with an API that has no photo calls (an older client)', async () => {
    const store = memoryPhotoStore();
    await store.add({
      docType: 'terminal_summary',
      entityId: TOTAL,
      taken: TAKEN,
      createdBy: GRACE,
    });
    expect(await sendPhotos(store, {} as StationApi, 'token')).toBe(0);
    expect(store.photos).toHaveLength(1);
  });
});

const nozzle: NozzleState = {
  id: NOZZLE,
  label: 'Pump 1 A',
  pumpName: 'Pump 1',
  productId: uuid(20),
  productName: 'PMS (petrol)',
  unit: 'litre',
  meterReading: '1000.00',
  outOfService: false,
};

describe('taking photos', () => {
  it('SHF-01 opens a shift with an optional photo of the meter, given with its nozzle', async () => {
    const onOpen = jest.fn<Promise<void>, [string, unknown, MeterPhoto[]]>(async () => undefined);
    await render(
      <PhotoCameraContext.Provider value={FakeCamera}>
        <OpenShiftScreen
          self={{ userId: GRACE, name: 'Grace' }}
          attendants={[]}
          forOthers={false}
          nozzles={[nozzle]}
          shifts={[]}
          onOpen={onOpen}
          onBack={() => undefined}
        />
      </PhotoCameraContext.Provider>,
    );
    await tap(screen.getByText('Pump 1 A'));
    await tap(screen.getByText('Add a photo of the meter'));
    await tap(screen.getByText('Snap'));
    expect(await screen.findByText('Photo added. It is sent after the record.')).toBeTruthy();
    await tap(screen.getByText('Open shift'));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(onOpen.mock.calls[0]![2]).toEqual([{ nozzleId: NOZZLE, photo: TAKEN }]);
  });

  it('SHF-01 opens a shift without a photo, and offers none without a camera', async () => {
    const onOpen = jest.fn(async () => undefined);
    await render(
      <OpenShiftScreen
        self={{ userId: GRACE, name: 'Grace' }}
        attendants={[]}
        forOthers={false}
        nozzles={[nozzle]}
        shifts={[]}
        onOpen={onOpen}
        onBack={() => undefined}
      />,
    );
    await tap(screen.getByText('Pump 1 A'));
    expect(screen.queryByText('Add a photo of the meter')).toBeNull();
    await tap(screen.getByText('Open shift'));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect((onOpen.mock.calls[0] as unknown[])[2]).toEqual([]);
  });

  it('SHF-13 saves a terminal total with the slip photo, which can be removed before saving', async () => {
    const onEnter = jest.fn(async () => undefined);
    await render(
      <PhotoCameraContext.Provider value={FakeCamera}>
        <CardTerminals
          card={{
            terminals: [],
            cardSalesKobo: 500_000n,
            differenceKobo: null,
            alert: false,
            basis: null,
          }}
          onEnter={onEnter}
        />
      </PhotoCameraContext.Provider>,
    );
    await tap(screen.getByText('Enter a terminal total'));
    await fireEvent.changeText(screen.getByLabelText('Terminal, such as POS 1'), 'Moniepoint 1');
    await fireEvent.changeText(screen.getByLabelText('End-of-day total (₦)'), '5000');
    await tap(screen.getByText('Add a photo of the terminal slip'));
    await tap(screen.getByText('Snap'));
    await tap(await screen.findByText('Remove photo'));
    await tap(screen.getByText('Add a photo of the terminal slip'));
    await tap(screen.getByText('Snap'));
    await screen.findByText('Retake');
    await tap(screen.getByText('Save terminal total'));
    // A first total needs no reason.
    await waitFor(() =>
      expect(onEnter).toHaveBeenCalledWith('Moniepoint 1', 500_000n, TAKEN, null),
    );
  });

  it('EXP1-06 a receipt photo that is too large is taken once more at half the quality, and the one that fits is kept', async () => {
    // 300,000 bytes, one over what fits under 300 KB.
    const big = JPEG.slice(0, 8) + 'A'.repeat(400_000 - 8);
    mockTakePicture.mockResolvedValueOnce({ base64: big }).mockResolvedValueOnce({ base64: JPEG });
    const onTaken = jest.fn();
    await render(
      <PhotoCamera
        title="Photo of the receipt"
        size={RECEIPT_PHOTO}
        onTaken={onTaken}
        onCancel={jest.fn()}
      />,
    );
    await fireEvent.press(screen.getByText('Camera ready'));
    await fireEvent.press(screen.getByRole('button', { name: 'Take the photo' }));
    await waitFor(() => expect(onTaken).toHaveBeenCalledWith(TAKEN));
    expect(onTaken).toHaveBeenCalledTimes(1);
    expect(mockTakePicture.mock.calls.map(([options]) => options.quality)).toEqual([
      RECEIPT_PHOTO.quality,
      RECEIPT_PHOTO.quality / 2,
    ]);
  });

  it('NFR-22 says "This needs the new app" on a build without the camera module', async () => {
    expect(
      loadCamera(() => {
        throw new Error('Cannot find native module ExpoCamera');
      }),
    ).toBeNull();
    const onCancel = jest.fn();
    await render(<NoCamera title="Photo of the meter" onCancel={onCancel} />);
    expect(
      screen.getByText('This needs the new app. Ask your manager to update it to take photos.'),
    ).toBeTruthy();
    await tap(screen.getByText('Back'));
    expect(onCancel).toHaveBeenCalled();
  });
});

describe('NFR-22 the sync line while photos wait (walk finding 8)', () => {
  const synced = { ...EMPTY_SNAPSHOT, connected: true, pending: 0 };
  const syncNow = async () => 'synced' as const;

  it('NFR-22 says the records are uploaded and how many photos wait, never "Everything is uploaded"', async () => {
    const { rerender } = await render(
      <SyncIndicator sync={synced} onSyncNow={syncNow} photosWaiting={2} />,
    );
    expect(screen.getByText('Records are uploaded. 2 photos are waiting to be sent.')).toBeTruthy();
    expect(screen.queryByText('Everything is uploaded.')).toBeNull();
    await rerender(<SyncIndicator sync={synced} onSyncNow={syncNow} photosWaiting={1} />);
    expect(screen.getByText('Records are uploaded. 1 photo is waiting to be sent.')).toBeTruthy();
    await rerender(<SyncIndicator sync={synced} onSyncNow={syncNow} photosWaiting={0} />);
    expect(screen.getByText('Everything is uploaded.')).toBeTruthy();
  });

  it('NFR-22 records still waiting are said first, whatever the photos', async () => {
    await render(
      <SyncIndicator sync={{ ...synced, pending: 3 }} onSyncNow={syncNow} photosWaiting={2} />,
    );
    expect(screen.getByText('3 changes waiting to upload.')).toBeTruthy();
    // The photos are said on the sync line too, once.
    expect(screen.getAllByText('2 photos waiting to be sent')).toHaveLength(1);
  });

  it('NFR-22 Home says the photos waiting once: on the sync line, not again under it (walk, 30 Dec)', async () => {
    await render(
      <>
        <SyncIndicator sync={synced} onSyncNow={syncNow} photosWaiting={1} />
        <PhotoNotice summary={{ waiting: 1, notKept: [] }} onDismiss={() => undefined} />
      </>,
    );
    expect(screen.getByText('Records are uploaded. 1 photo is waiting to be sent.')).toBeTruthy();
    expect(screen.queryByText('1 photo waiting to be sent')).toBeNull();
  });
});

describe('NFR-22 DEV-09 a photo of a refused record (P1.4 walk)', () => {
  const DIP = uuid(60);
  const attention = (code: string) => ({
    opId: uuid(61),
    table: 'dips',
    recordId: DIP,
    code,
    reason: 'Tank 1 was archived before this dip.',
    createdAt: '2026-12-28T09:00:00.000Z',
    createdBy: GRACE,
    data: '{}',
  });

  it('NFR-22 shows the photo as not kept, with the reason, once its record is refused for good', async () => {
    const store = memoryPhotoStore();
    await store.add({ docType: 'dip_photo', entityId: DIP, taken: TAKEN, createdBy: GRACE });
    await store.add({
      docType: 'terminal_summary',
      entityId: TOTAL,
      taken: TAKEN,
      createdBy: GRACE,
    });
    expect(await refuseWithRecord(store, [attention('INVALID_RECORD')])).toBe(1);
    expect(store.photos.map((photo) => photo.problem)).toEqual([
      'its record was refused (Tank 1 was archived before this dip.)',
      null,
    ]);
    // Marked once: the next pass leaves it.
    expect(await refuseWithRecord(store, [attention('INVALID_RECORD')])).toBe(0);
    await render(
      <PhotoNotice
        summary={{
          waiting: 1,
          notKept: [
            { id: store.photos[0]!.id, docType: 'dip_photo', problem: store.photos[0]!.problem! },
          ],
        }}
        onDismiss={(id) => void store.drop(id)}
      />,
    );
    expect(
      screen.getByText(
        'A photo was not kept: its record was refused (Tank 1 was archived before this dip.)',
      ),
    ).toBeTruthy();
    await tap(screen.getByRole('button', { name: 'Dismiss' }));
    expect(store.photos).toHaveLength(1);
  });

  it('NFR-22 a photo whose record is held for a manager keeps waiting', async () => {
    const store = memoryPhotoStore();
    await store.add({ docType: 'dip_photo', entityId: DIP, taken: TAKEN, createdBy: GRACE });
    expect(await refuseWithRecord(store, [attention('CREATOR_CHANGED')])).toBe(0);
    expect(store.photos[0]!.problem).toBeNull();
  });
});
