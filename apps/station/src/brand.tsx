import { Image, View, useWindowDimensions } from 'react-native';
import LOCKUP from '../assets/brand/dipledger-lockup.png';
import LOGO from '../assets/brand/dipledger-logo.png';
import MARK from '../assets/brand/dipledger-mark-512.png';
import { t } from './i18n';

// NFR-16: the brand files (docs/brand/logo, copied into assets/brand). Every PNG is 871 x 256 except
// the mark; the logo tile fills about 94% of the image's height.
const ASPECT = 871 / 256;
const TILE_SHARE = 240 / 256;

/** docs/brand/README.md: the "by Brunze" lockup is never narrower than 200 px. */
export const LOCKUP_MIN_WIDTH = 200;
const LOCKUP_MAX_WIDTH = 280;
/** The screen's own side padding (ui.tsx `screen`). */
const SCREEN_PADDING = 24;
/**
 * Below this height (dp) a PIN screen is short, such as a 360 dp phone of 800 dp: the logo is the 200 px
 * lockup with little space around it and the pad's gaps tighten, so every key shows without scrolling.
 */
export const SHORT_SCREEN_HEIGHT = 860;
/** The clear space left around the lockup on a short screen. */
const SHORT_CLEAR_SPACE = 8;

/**
 * Where the logo sits and how wide it is on a screen `width` wide. The lockup gets clear space of half
 * its tile's height on each side; on a narrow screen that space shrinks first, and when even the
 * 200 px lockup does not fit, the plain logo takes its place (docs/brand/README.md).
 */
export function lockupLayout(
  width: number,
  short = false,
): {
  kind: 'lockup' | 'logo';
  width: number;
  clearSpace: number;
} {
  const room = Math.max(0, width - 2 * SCREEN_PADDING);
  if (room < LOCKUP_MIN_WIDTH) return { kind: 'logo', width: room, clearSpace: 0 };
  if (short) {
    return {
      kind: 'lockup',
      width: LOCKUP_MIN_WIDTH,
      clearSpace: Math.min(SHORT_CLEAR_SPACE, Math.floor((room - LOCKUP_MIN_WIDTH) / 2)),
    };
  }
  const clearFor = (each: number) => Math.round((each / ASPECT) * TILE_SHARE * 0.5);
  for (let each = LOCKUP_MAX_WIDTH; each >= LOCKUP_MIN_WIDTH; each -= 10) {
    if (each + 2 * clearFor(each) <= room)
      return { kind: 'lockup', width: each, clearSpace: clearFor(each) };
  }
  // Too narrow for the full clear space: keep the lockup at 200 px and shrink the space around it.
  return {
    kind: 'lockup',
    width: LOCKUP_MIN_WIDTH,
    clearSpace: Math.floor((room - LOCKUP_MIN_WIDTH) / 2),
  };
}

/** The "by Brunze" lockup on the sign-in and lock screens. */
export function BrandLockup() {
  const { width, height } = useWindowDimensions();
  const layout = lockupLayout(width, height < SHORT_SCREEN_HEIGHT);
  return (
    <View
      style={{ paddingVertical: layout.clearSpace, alignItems: 'center' }}
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('brand.lockup')}
    >
      <Image
        testID={`brand-${layout.kind}`}
        source={layout.kind === 'lockup' ? LOCKUP : LOGO}
        style={{ width: layout.width, height: layout.width / ASPECT }}
        resizeMode="contain"
      />
    </View>
  );
}

/** The mark alone, for small headers. */
export function BrandMark({ size = 40 }: { size?: number }) {
  return (
    <Image
      source={MARK}
      accessibilityRole="image"
      accessibilityLabel={t('brand.name')}
      style={{ width: size, height: size }}
    />
  );
}
