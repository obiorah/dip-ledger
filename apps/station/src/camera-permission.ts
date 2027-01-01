// DEV-01, NFR-22 (CTO, 1 Jan 2027): the camera permission for the QR scanner and the photo camera. Android's
// "Only this time" lasts until the app goes to the background, so the permission is read again each time
// the app comes back, and asked for again each time a camera screen opens, instead of trusting an old answer.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { StringKey } from './i18n';

export interface CameraPermission {
  granted: boolean;
  canAskAgain: boolean;
}

/** The shape of expo-camera's useCameraPermissions: the answer, ask, and read without asking. */
export type CameraPermissionHook = () => [
  CameraPermission | null,
  () => Promise<CameraPermission>,
  () => Promise<CameraPermission>,
];

/** The plain line under "Allow camera" once the person refused, or null. */
export function cameraRefusedText(
  permission: CameraPermission | null,
  refused: boolean,
): StringKey | null {
  if (!permission || permission.granted) return null;
  if (!permission.canAskAgain) return 'camera.blocked';
  return refused ? 'camera.refused' : null;
}

export function useCameraPermission(usePermissions: CameraPermissionHook) {
  const [permission, request, read] = usePermissions();
  const [refused, setRefused] = useState(false);
  const asked = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const ask = useCallback(async () => {
    const answer = await request().catch(() => null);
    if (live.current) setRefused(!answer?.granted);
  }, [request]);

  // Once each time the screen opens: an "Only this time" answer from before has run out.
  useEffect(() => {
    if (!permission || asked.current) return;
    asked.current = true;
    if (!permission.granted && permission.canAskAgain) void ask();
  }, [permission, ask]);

  // Back from the background: read it again, so a permission that ran out shows the ask screen.
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state === 'active') void read().catch(() => undefined);
    });
    return () => listener.remove();
  }, [read]);

  return { permission, ask, refusedText: cameraRefusedText(permission, refused) };
}
