import { createContext, useContext, useRef, useState, type ComponentType } from 'react';
import { Image, Modal, StyleSheet, Text, View } from 'react-native';
import { PHOTO_LONGEST_SIDE, PHOTO_QUALITY } from '@dip-ledger/domain';
import { t } from '../i18n';
import { BackButton, Button, colors, ErrorText, Screen, styles as ui } from '../ui';
import { photoOf, type TakenPhoto } from './photo-store';

/** NFR-22: takes one photo; tests and previews give their own. */
export type PhotoCameraComponent = ComponentType<{
  title: string;
  onTaken: (photo: TakenPhoto) => void;
  onCancel: () => void;
}>;

/**
 * NFR-22: the camera the screens take photos with. The phone app gives the real one (App.tsx); without
 * one, as in most tests and previews, no screen offers a photo.
 */
export const PhotoCameraContext = createContext<PhotoCameraComponent | null>(null);

/** The camera of PhotoCameraContext, or null for none. */
export const usePhotoCamera = () => useContext(PhotoCameraContext);

type CameraModule = typeof import('expo-camera');

/** expo-camera, or null on a build without its native module (the require throws there). */
export function loadCamera(
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  load: () => unknown = () => require('expo-camera'),
): CameraModule | null {
  try {
    return load() as CameraModule;
  } catch {
    return null;
  }
}

/** NFR-22: the largest picture size whose longest side fits, or none to keep the camera's own. */
export function pictureSizeFor(sizes: readonly string[]): string | undefined {
  const fitting = sizes.flatMap((size) => {
    const [width, height] = size.split('x').map(Number);
    if (!width || !height) return [];
    const longest = Math.max(width, height);
    return longest <= PHOTO_LONGEST_SIDE ? [{ size, longest }] : [];
  });
  return fitting.sort((a, b) => b.longest - a.longest)[0]?.size;
}

/**
 * NFR-22, SHF-01, SHF-13: the back camera, for one photo. expo-camera is loaded only when it opens, so the
 * app still runs on a build without it and says so.
 */
export const PhotoCamera: PhotoCameraComponent = ({ title, onTaken, onCancel }) => {
  const camera = useRef(loadCamera());
  const module = camera.current;
  if (!module) return <NoCamera title={title} onCancel={onCancel} />;
  return <Taker module={module} title={title} onTaken={onTaken} onCancel={onCancel} />;
};

/** NFR-22: what a build without the camera module shows instead. */
export function NoCamera({ title, onCancel }: { title: string; onCancel: () => void }) {
  return (
    <Screen title={title} subtitle={t('photo.newApp')}>
      <Button title={t('common.back')} variant="secondary" onPress={onCancel} />
    </Screen>
  );
}

function Taker({
  module,
  title,
  onTaken,
  onCancel,
}: {
  module: CameraModule;
  title: string;
  onTaken: (photo: TakenPhoto) => void;
  onCancel: () => void;
}) {
  const { CameraView, useCameraPermissions } = module;
  const [permission, requestPermission] = useCameraPermissions();
  const view = useRef<InstanceType<CameraModule['CameraView']> | null>(null);
  const [size, setSize] = useState<string | undefined>();
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!permission)
    return (
      <Screen title={title} subtitle={t('scan.starting')}>
        {null}
      </Screen>
    );
  if (!permission.granted)
    return (
      <Screen title={title} subtitle={t('photo.needsCamera')}>
        <Button title={t('scan.allow')} onPress={() => void requestPermission()} />
        <Button title={t('common.cancel')} variant="secondary" onPress={onCancel} />
      </Screen>
    );
  const take = async () => {
    if (!view.current) return;
    setBusy(true);
    setError(null);
    try {
      const picture = await view.current.takePictureAsync({
        quality: PHOTO_QUALITY,
        base64: true,
        exif: false,
        shutterSound: false,
      });
      const photo = photoOf(picture?.base64 ?? '');
      if (photo === 'too-large') setError(t('photo.tooLarge'));
      else if (photo === 'unreadable') setError(t('photo.failed'));
      else return onTaken(photo);
    } catch {
      setError(t('photo.failed'));
    }
    setBusy(false);
  };
  return (
    <View style={styles.fill}>
      <CameraView
        ref={view}
        style={styles.fill}
        facing="back"
        pictureSize={size}
        onCameraReady={() => {
          setReady(true);
          view.current
            ?.getAvailablePictureSizesAsync()
            .then((sizes) => setSize(pictureSizeFor(sizes)))
            .catch(() => undefined);
        }}
      />
      <View style={styles.footer}>
        <Text style={[ui.note, styles.hint]}>{t('photo.point')}</Text>
        <ErrorText>{error}</ErrorText>
        <Button title={t('photo.take')} busy={busy} disabled={!ready} onPress={() => void take()} />
        <BackButton title={t('common.cancel')} onPress={onCancel} />
      </View>
    </View>
  );
}

/**
 * NFR-22: an optional photo for a record being entered: "Add a photo", then a small preview with
 * "Retake" and "Remove". The photo is queued after the record is saved; it never holds the save back.
 */
export function PhotoField({
  label,
  photo,
  onChange,
  Camera,
  disabled,
}: {
  label: string;
  photo: TakenPhoto | null;
  onChange: (photo: TakenPhoto | null) => void;
  Camera: PhotoCameraComponent;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 8 }}>
      {photo ? (
        <View style={styles.taken}>
          <Image
            accessibilityLabel={t('photo.preview', { label })}
            source={{ uri: `data:image/jpeg;base64,${photo.content}` }}
            style={styles.preview}
          />
          <View style={{ flex: 1, gap: 8 }}>
            <Text style={ui.note}>{t('photo.added')}</Text>
            <Button
              title={t('photo.retake')}
              variant="secondary"
              slim
              disabled={disabled}
              onPress={() => setOpen(true)}
            />
            <Button
              title={t('photo.remove')}
              variant="text"
              slim
              disabled={disabled}
              onPress={() => onChange(null)}
            />
          </View>
        </View>
      ) : (
        <Button
          title={t('photo.add', { label })}
          variant="secondary"
          disabled={disabled}
          onPress={() => setOpen(true)}
        />
      )}
      <Modal visible={open} animationType="slide" onRequestClose={() => setOpen(false)}>
        {open ? (
          <Camera
            title={t('photo.title', { label })}
            onTaken={(taken) => {
              setOpen(false);
              onChange(taken);
            }}
            onCancel={() => setOpen(false)}
          />
        ) : null}
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  footer: { padding: 24, gap: 12, backgroundColor: colors.white },
  hint: { textAlign: 'center' },
  taken: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  preview: { width: 96, height: 96, borderRadius: 8, backgroundColor: colors.white },
});
