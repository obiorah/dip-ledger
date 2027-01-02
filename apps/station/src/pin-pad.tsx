import { t } from './i18n';
import { useState } from 'react';
import {
  AccessibilityInfo,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { PIN_MAX_LENGTH } from '@dip-ledger/domain';
import { radius } from '@dip-ledger/ui';
import { SHORT_SCREEN_HEIGHT } from './brand';
import { figures } from './type';
import { colors, styles as ui } from './ui';

/** One PIN the pad fills in, such as "PIN" or "New PIN again". */
export interface PinSlot {
  label: string;
  value: string;
  onChange: (pin: string) => void;
}

const DELETE = 'delete';
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', DELETE] as const;

/** What a screen reader says for a PIN: how many digits it has, never which, and no total. */
function pinCount(length: number): string {
  return t('pin.entered', { count: length });
}

/**
 * PLT-05 (CTO decision, 18 Dec 2026): PINs are typed on this on-screen pad, never the system
 * keyboard and never a text input. With no text field there is nothing for Android autofill or a
 * password manager to read, fill or offer to save, and no keyboard to learn the digits. A screen
 * reader hears "Digit entered, 2 entered" as each digit goes in, and never the digit itself. No
 * total is given, so PINs of 4 to 6 digits are all announced the same way.
 *
 * Accepted (CTO decision, 19 Dec 2026): each key is labelled with its digit, so TalkBack reads a key
 * aloud when it is touched, as on any ATM keypad. Without that the pad could not be used by ear.
 *
 * A screen with several PINs (choose and confirm) shows each as dots; tapping one makes it the PIN
 * the pad fills in.
 */
export function PinEntry({ slots }: { slots: PinSlot[] }) {
  const [active, setActive] = useState(0);
  const current = slots[Math.min(active, slots.length - 1)];
  // A short screen (a 360 dp phone): keys of 58 dp, never under 56, and tighter gaps.
  const short = useWindowDimensions().height < SHORT_SCREEN_HEIGHT;

  const press = (key: string) => {
    if (!current) return;
    const value = current.value;
    const next =
      key === DELETE ? value.slice(0, -1) : value.length < PIN_MAX_LENGTH ? value + key : value;
    if (next === value) return;
    current.onChange(next);
    AccessibilityInfo.announceForAccessibility(
      `${t(key === DELETE ? 'pin.digitDeleted' : 'pin.digitEntered')}, ${pinCount(next.length)}`,
    );
  };

  return (
    <View style={[pad.wrap, short && pad.wrapShort]}>
      {slots.map((slot, index) => {
        const selected = slot === current;
        return (
          <View key={slot.label} style={ui.field}>
            <Text style={ui.label}>{slot.label}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={slot.label}
              accessibilityValue={{ text: pinCount(slot.value.length) }}
              accessibilityState={{ selected }}
              accessibilityHint={slots.length > 1 ? t('pin.padHint') : undefined}
              onPress={() => {
                Keyboard.dismiss();
                setActive(index);
              }}
              style={[pad.display, selected && slots.length > 1 && pad.selected]}
            >
              <Text
                testID={`${slot.label} dots`}
                importantForAccessibility="no-hide-descendants"
                accessibilityElementsHidden
                style={pad.dots}
              >
                {'•'.repeat(slot.value.length)}
              </Text>
            </Pressable>
          </View>
        );
      })}
      <View style={[pad.grid, short && pad.gridShort]}>
        {KEYS.map((key, index) =>
          key === '' ? (
            <View key={`blank-${index}`} style={[pad.key, short && pad.keyShort]} />
          ) : (
            <Pressable
              key={key}
              accessibilityRole="button"
              accessibilityLabel={key === DELETE ? t('pin.deleteDigit') : key}
              onPress={() => {
                Keyboard.dismiss();
                press(key);
              }}
              style={({ pressed }) => [
                pad.key,
                short && pad.keyShort,
                pad.keyFace,
                pressed && pad.pressed,
              ]}
            >
              <Text style={key === DELETE ? pad.deleteText : pad.keyText}>
                {key === DELETE ? '⌫' : key}
              </Text>
            </Pressable>
          ),
        )}
      </View>
    </View>
  );
}

const pad = StyleSheet.create({
  wrap: { gap: 12 },
  wrapShort: { gap: 8 },
  display: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    backgroundColor: colors.white,
    minHeight: 52,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  selected: { borderColor: colors.ink, borderWidth: 2 },
  dots: { fontSize: 22, letterSpacing: 6, color: colors.ink },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8 },
  gridShort: { rowGap: 6 },
  // README 5: the larger keys of 07-lock, 64 dp high (measurements.json "locked" key).
  key: { width: '31.5%', minHeight: 64, alignItems: 'center', justifyContent: 'center' },
  keyShort: { minHeight: 58 },
  keyFace: {
    borderRadius: radius.lg,
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.lineStrong,
  },
  pressed: { backgroundColor: colors.line },
  keyText: { ...figures(600), fontSize: 26, color: colors.ink },
  deleteText: { fontSize: 22, color: colors.slate },
});
