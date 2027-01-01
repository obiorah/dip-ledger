import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import {
  cameraRefusedText,
  useCameraPermission,
  type CameraPermission,
  type CameraPermissionHook,
} from './camera-permission';

const refusedOnce: CameraPermission = { granted: false, canAskAgain: true };

function fakePermissions(first: CameraPermission, answers: CameraPermission[]) {
  const request = jest.fn(async () => answers.shift() ?? first);
  const read = jest.fn(async () => first);
  const hook: CameraPermissionHook = () => [first, request, read];
  return { hook, request, read };
}

describe('the camera permission (DEV-01, NFR-22, CTO 1 Jan 2027)', () => {
  it('DEV-01 asks again each time a camera screen opens after "Only this time" ran out', async () => {
    const { hook, request } = fakePermissions(refusedOnce, [{ granted: true, canAskAgain: true }]);
    const first = await renderHook(() => useCameraPermission(hook));
    await act(async () => undefined);
    expect(request).toHaveBeenCalledTimes(1);
    await first.unmount();
    await renderHook(() => useCameraPermission(hook));
    await act(async () => undefined);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('DEV-01 says plainly when the camera was refused, and when it can only be turned on in settings', async () => {
    const { hook } = fakePermissions(refusedOnce, [refusedOnce]);
    const { result } = await renderHook(() => useCameraPermission(hook));
    await waitFor(() => expect(result.current.refusedText).toBe('camera.refused'));
    expect(cameraRefusedText({ granted: false, canAskAgain: false }, false)).toBe('camera.blocked');
    expect(cameraRefusedText({ granted: true, canAskAgain: true }, true)).toBeNull();
    expect(cameraRefusedText(refusedOnce, false)).toBeNull();
  });

  it('DEV-01 reads the permission again when the app comes back from the background', async () => {
    const { hook, read } = fakePermissions({ granted: true, canAskAgain: true }, []);
    const subscribe = jest.mocked(AppState.addEventListener);
    await renderHook(() => useCameraPermission(hook));
    // React Native's test setup already mocks AppState: the hook's subscription is read from its calls.
    const [type, listener] = subscribe.mock.lastCall!;
    expect(type).toBe('change');
    await act(async () => (listener as (state: AppStateStatus) => void)('active'));
    expect(read).toHaveBeenCalled();
  });
});
