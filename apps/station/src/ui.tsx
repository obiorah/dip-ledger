import { useEffect, useRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { color, radius, touchTarget } from '@dip-ledger/ui';
import { body, figures, heading } from './type';

// Small building blocks for the station screens: large touch targets for use at the pump.
// NFR-16: every colour comes from the brand tokens (packages/ui, docs/brand/tokens.json). Text is ink
// or slate on white, at 7:1 or more for sunlight; amber is a fill, never text on white.

export const colors = {
  ink: color.ink,
  slate: color.slate,
  line: color.line,
  white: color.surface,
  amber: color.amber,
  /** Amber's colour when it has to be text on white or paper. */
  amberText: color['amber-text'],
  amberTint: color['amber-tint'],
  over: color['status-over'],
  short: color['status-short'],
  balanced: color['status-balanced'],
  balancedTint: color['balanced-tint'],
} as const;

export function Screen({
  title,
  subtitle,
  scroll = false,
  header,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Scroll the whole screen, for forms taller than a small phone (the PIN pad screens). */
  scroll?: boolean;
  /** Shown above the title, such as the logo on the sign-in screen. */
  header?: ReactNode;
  /**
   * The screen's main action, held below the scrolling part so it is always in view and clear of the
   * navigation bar (NFR-16: a tap on the gesture bar sends the phone home instead).
   */
  footer?: ReactNode;
  children: ReactNode;
}) {
  const content = (
    <>
      {header}
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      <View style={styles.body}>{children}</View>
    </>
  );
  if (!scroll) {
    return (
      <View style={styles.screen}>
        {content}
        {footer ? <View style={styles.footer}>{footer}</View> : null}
      </View>
    );
  }
  const scrolled = (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={[styles.scrollContent, footer ? styles.aboveFooter : null]}
      keyboardShouldPersistTaps="handled"
    >
      {content}
    </ScrollView>
  );
  if (!footer) return scrolled;
  return (
    <View style={styles.scroll}>
      {scrolled}
      <View style={[styles.footer, styles.footerBar]}>{footer}</View>
    </View>
  );
}

/** A white card with a `line` border: one item in a list, or a group of figures. */
export function Card({
  children,
  style,
  label,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Read as one item by a screen reader, with this label. */
  label?: string;
}) {
  return (
    <View accessible={label !== undefined} accessibilityLabel={label} style={[styles.card, style]}>
      {children}
    </View>
  );
}

/**
 * NFR-16: a label with its ₦ amount, litres or meter reading, the figure right-aligned in IBM Plex
 * Mono so the column lines up.
 */
export function FigureRow({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <View accessible style={styles.figureRow}>
      <Text style={[styles.note, styles.figureLabel]}>{label}</Text>
      <Text style={strong ? styles.figureStrong : styles.figure}>{value}</Text>
    </View>
  );
}

export function Field({
  label,
  numeric,
  ...input
}: {
  label: string;
  /** A ₦ amount, litres or a meter reading, typed in IBM Plex Mono: any decimal-pad field by default. */
  numeric?: boolean;
} & TextInputProps) {
  const figure = numeric ?? input.keyboardType === 'decimal-pad';
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.slate}
        style={[styles.input, figure && styles.inputFigures]}
        {...input}
      />
    </View>
  );
}

/**
 * PLT-05: a field for a PIN or staff number on a shared device. Android autofill and password
 * managers must never offer to save or fill it, or the next person on the device could sign in as
 * someone else.
 */
export const PRIVATE_FIELD_PROPS = {
  importantForAutofill: 'no',
  autoComplete: 'off',
  textContentType: 'none',
} as const satisfies TextInputProps;

export function PrivateField(props: { label: string; numeric?: boolean } & TextInputProps) {
  return <Field {...props} {...PRIVATE_FIELD_PROPS} />;
}

/**
 * NFR-16 buttons:
 * - primary: amber with ink text, 56 dp; at most one on a screen.
 * - secondary: white with a 2 dp ink outline.
 * - destructive: `status-over` with white text, always with a word, never an icon alone.
 * - text: a plain ink link-like button, 48 dp, for small actions such as "Lock now".
 * Disabled is `line` with `slate` text (5.1:1), and says so to a screen reader.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'destructive' | 'text';

export function Button({
  title,
  onPress,
  busy = false,
  disabled = false,
  variant = 'primary',
  hint,
}: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: ButtonVariant;
  hint?: string;
}) {
  const off = disabled || busy;
  const look = BUTTON[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint={hint}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        look.box,
        off && variant !== 'text' && styles.off,
        pressed && !off && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={look.spinner} />
      ) : (
        <Text style={[look.text, off && styles.offText]}>{title}</Text>
      )}
    </Pressable>
  );
}

/**
 * Android's Back key does what the Back (or Cancel) button on the screen does. Each enabled one that
 * shows adds its action here; the key runs the newest. While it is disabled (saving) the key does
 * nothing, and with none showing (home, sign-in) it does nothing either, so it never closes the app
 * and loses the session or what was half entered.
 */
const backActions: Array<{ current: () => void }> = [];

/** Runs what the Back key should do now. Answers whether a screen took it. */
export function pressBack(): boolean {
  const top = backActions[backActions.length - 1];
  top?.current();
  return top !== undefined;
}

export function BackButton({
  title,
  onPress,
  disabled = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  const action = useRef(onPress);
  action.current = onPress;
  useEffect(() => {
    if (disabled) return undefined;
    const entry = { current: () => action.current() };
    backActions.push(entry);
    return () => {
      const at = backActions.indexOf(entry);
      if (at >= 0) backActions.splice(at, 1);
    };
  }, [disabled]);
  return <Button title={title} variant="secondary" onPress={onPress} disabled={disabled} />;
}

/** A choice among a few, such as a nozzle or a payment method. Tall enough for a thumb (48 dp and up). */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; title: string; hint?: string | null; disabled?: boolean }[];
  /** What is chosen: one, or several for a list of ticks. */
  value: T | null | readonly T[];
  onChange: (value: T) => void;
}) {
  const many = Array.isArray(value);
  const chosen = (option: T) => (many ? value.includes(option) : value === option);
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View style={styles.choices}>
        {options.map((option) => {
          const on = chosen(option.value);
          const off = option.disabled ?? false;
          return (
            <Pressable
              key={option.value}
              accessibilityRole={many ? 'checkbox' : 'radio'}
              accessibilityLabel={option.title}
              accessibilityHint={option.hint ?? undefined}
              accessibilityState={{ checked: on, disabled: off }}
              disabled={option.disabled}
              onPress={() => onChange(option.value)}
              style={[styles.choice, on && styles.choiceOn, off && styles.off]}
            >
              <Text style={[styles.choiceText, on && styles.choiceTextOn, off && styles.offText]}>
                {on ? `✓ ${option.title}` : option.title}
              </Text>
              {option.hint ? (
                <Text style={[styles.choiceHint, on && styles.choiceTextOn]}>{option.hint}</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ErrorText({ children }: { children: string | null }) {
  if (!children) return null;
  return (
    <Text accessibilityRole="alert" style={styles.error}>
      {children}
    </Text>
  );
}

/**
 * NFR-16: Android draws the app under its navigation bar, so the bottom of a screen keeps this much room.
 * It is more than the 3-button bar (48) and the gesture bar's touch area, so the last button never sits
 * where a tap sends the phone home. A fixed allowance, as the app has no inset library (native).
 */
export const NAV_BAR_ROOM = 64;

export const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.white,
    padding: 24,
    paddingTop: 56,
    paddingBottom: NAV_BAR_ROOM,
  },
  scroll: { flex: 1, backgroundColor: colors.white },
  scrollContent: { padding: 24, paddingTop: 56, paddingBottom: NAV_BAR_ROOM },
  aboveFooter: { paddingBottom: 16 },
  footer: { gap: 16, marginTop: 'auto' },
  footerBar: {
    paddingHorizontal: 24,
    paddingTop: 16,
    paddingBottom: NAV_BAR_ROOM,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
  title: { ...heading(), fontSize: 26, color: colors.ink },
  subtitle: { ...body(), fontSize: 16, color: colors.slate, marginTop: 6 },
  body: { marginTop: 24, gap: 16 },
  card: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 16,
    gap: 8,
  },
  field: { gap: 6 },
  label: { ...body(600), fontSize: 15, color: colors.ink },
  input: {
    minHeight: touchTarget.stationMinDp,
    borderWidth: 1,
    borderColor: colors.slate,
    borderRadius: radius.md,
    backgroundColor: colors.white,
    paddingHorizontal: 14,
    paddingVertical: 12,
    ...body(),
    fontSize: 20,
    color: colors.ink,
  },
  inputFigures: { ...figures(500) },
  /** NFR-16: a worked-out figure shown as a label or a note, such as "= 5.263 litres". */
  labelFigures: { ...figures(600) },
  noteFigures: { ...figures(500) },
  figureRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'baseline',
    gap: 12,
    flexWrap: 'wrap',
  },
  figureLabel: { flexShrink: 1 },
  figure: {
    ...figures(500),
    fontSize: 16,
    color: colors.ink,
    textAlign: 'right',
    marginLeft: 'auto',
  },
  figureStrong: {
    ...figures(600),
    fontSize: 18,
    color: colors.ink,
    textAlign: 'right',
    marginLeft: 'auto',
  },
  button: {
    minHeight: touchTarget.stationMinDp,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  primary: { backgroundColor: colors.amber, minHeight: touchTarget.stationPrimaryDp },
  secondary: { backgroundColor: colors.white, borderWidth: 2, borderColor: colors.ink },
  destructive: { backgroundColor: colors.over, minHeight: touchTarget.stationPrimaryDp },
  textButton: { backgroundColor: 'transparent', alignSelf: 'flex-start', paddingHorizontal: 4 },
  off: { backgroundColor: colors.line, borderColor: colors.line },
  offText: { color: colors.slate },
  pressed: { opacity: 0.85 },
  primaryText: { ...body(600), color: colors.ink, fontSize: 18, textAlign: 'center' },
  secondaryText: { ...body(600), color: colors.ink, fontSize: 17, textAlign: 'center' },
  destructiveText: { ...body(600), color: colors.white, fontSize: 18, textAlign: 'center' },
  textButtonText: {
    ...body(600),
    color: colors.ink,
    fontSize: 16,
    textDecorationLine: 'underline',
  },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  choice: {
    minHeight: touchTarget.stationPrimaryDp,
    minWidth: 96,
    flexGrow: 1,
    borderRadius: radius.md,
    borderWidth: 2,
    borderColor: colors.line,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  choiceOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  choiceText: { ...body(600), color: colors.ink, fontSize: 17, textAlign: 'center' },
  choiceTextOn: { color: colors.white },
  choiceHint: { ...body(), color: colors.slate, fontSize: 13, textAlign: 'center' },
  error: { ...body(500), color: colors.over, fontSize: 15 },
  note: { ...body(), color: colors.slate, fontSize: 15 },
  notice: {
    backgroundColor: colors.amberTint,
    borderRadius: radius.lg,
    borderLeftWidth: 4,
    borderLeftColor: colors.amber,
    padding: 12,
    gap: 8,
  },
});

const BUTTON = {
  primary: { box: styles.primary, text: styles.primaryText, spinner: colors.ink },
  secondary: { box: styles.secondary, text: styles.secondaryText, spinner: colors.ink },
  destructive: { box: styles.destructive, text: styles.destructiveText, spinner: colors.white },
  text: { box: styles.textButton, text: styles.textButtonText, spinner: colors.ink },
} as const;
