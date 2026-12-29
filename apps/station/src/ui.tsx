import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  Keyboard,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import { formatNaira } from '@dip-ledger/domain';
import { color, radius, touchTarget } from '@dip-ledger/ui';
import { t } from './i18n';
import { body, figures, heading } from './type';

// Small building blocks for the station screens: large touch targets for use at the pump.
// NFR-16: every colour comes from the brand tokens (packages/ui, docs/brand/tokens.json). Text is ink
// or slate on white, at 7:1 or more for sunlight; amber is a fill, never text on white.

export const colors = {
  ink: color.ink,
  slate: color.slate,
  line: color.line,
  white: color.surface,
  /** NFR-25: the ground of a summary card, such as the Sales total. */
  paper: color.paper,
  amber: color.amber,
  /** Amber's colour when it has to be text on white or paper. */
  amberText: color['amber-text'],
  amberTint: color['amber-tint'],
  over: color['status-over'],
  short: color['status-short'],
  balanced: color['status-balanced'],
  balancedTint: color['balanced-tint'],
  /** NFR-25: an open shift's chip. */
  inkTint: color['ink-tint'],
  overTint: color['over-tint'],
  /** NFR-25: the rule between lines of figures, and the switch's ground. */
  lineSoft: color['line-soft'],
  /** NFR-25: the outline of a choice and of a PIN key. */
  lineStrong: color['line-strong'],
} as const;

/**
 * NFR-16: an inner screen's header: the back arrow (48 dp), the title and one line under it. The arrow
 * does what the Back button did: the phone's Back key runs it, and while it is disabled (saving) neither
 * does anything.
 */
function Header({
  title,
  subtitle,
  onBack,
  backDisabled = false,
  backLabel,
  trailing,
}: {
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backDisabled?: boolean;
  backLabel?: string;
  trailing?: ReactNode;
}) {
  return (
    <View style={styles.head}>
      {onBack ? (
        <BackArrow label={backLabel ?? t('common.back')} onPress={onBack} disabled={backDisabled} />
      ) : null}
      <View style={styles.headText}>
        <Text accessibilityRole="header" style={styles.title}>
          {title}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {trailing}
    </View>
  );
}

export function Screen({
  title,
  subtitle,
  scroll = false,
  header,
  footer,
  onBack,
  backDisabled,
  backLabel,
  trailing,
  fill = false,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Scroll the whole screen, for forms taller than a small phone (the PIN pad screens). */
  scroll?: boolean;
  /** Shown above the title, such as the logo on the sign-in screen. */
  header?: ReactNode;
  /**
   * The screen's main action, fixed at the bottom of the screen above the keyboard, so it is always in
   * view and clear of the navigation bar (NFR-16: a tap on the gesture bar sends the phone home instead).
   * The content scrolls behind it, and the last item can always be scrolled clear of it.
   */
  footer?: ReactNode;
  /** An inner screen: the back arrow in the header, which the phone's Back key also runs. */
  onBack?: () => void;
  /** While saving: the arrow and the Back key do nothing. */
  backDisabled?: boolean;
  /** What the arrow says to a screen reader: Back, or Cancel. */
  backLabel?: string;
  /** At the right of the header, such as Home's lock button. */
  trailing?: ReactNode;
  /** Without scroll: the body takes the rest of the screen, for a list that scrolls by itself (Sales). */
  fill?: boolean;
  children?: ReactNode;
}) {
  // A screen of the bottom bar has no back arrow: the bar takes it Home, and so does the Back key.
  const barBelow = useBarBelow();
  const content = (
    <>
      {header}
      <Header
        title={title}
        subtitle={subtitle}
        onBack={barBelow ? undefined : onBack}
        backDisabled={backDisabled}
        backLabel={backLabel}
        trailing={trailing}
      />
      <View style={[styles.body, fill && styles.bodyFill]}>{children}</View>
    </>
  );
  if (!scroll) {
    return (
      <View style={[styles.screen, barBelow && styles.aboveBar]}>
        {content}
        {footer ? (
          <View testID="screen-footer" style={styles.footer}>
            {footer}
          </View>
        ) : null}
      </View>
    );
  }
  const scrolled = (
    <ScrollView
      testID="screen-scroll"
      style={styles.scroll}
      contentContainerStyle={[
        styles.scrollContent,
        footer ? styles.aboveFooter : null,
        barBelow && styles.aboveBar,
      ]}
      keyboardShouldPersistTaps="handled"
    >
      {content}
    </ScrollView>
  );
  if (!footer) return scrolled;
  return (
    <View style={styles.scroll}>
      {scrolled}
      <View
        testID="screen-footer"
        style={[styles.footer, styles.footerBar, barBelow && styles.footerAboveBar]}
      >
        {footer}
      </View>
    </View>
  );
}

/** NFR-16: a section heading on a screen, such as "Needs you" or "Fuel prices". */
export function SectionHeading({ children }: { children: string }) {
  return (
    <Text accessibilityRole="header" style={styles.sectionHeading}>
      {children}
    </Text>
  );
}

/** A white card with a `line` border: one item in a list, or a group of figures. */
export function Card({
  children,
  style,
  label,
  tone = 'plain',
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Read as one item by a screen reader, with this label. */
  label?: string;
  /** `needs`: something waiting for this person, amber tint with an amber outline (Needs you). */
  tone?: 'plain' | 'needs';
}) {
  return (
    <View
      accessible={label !== undefined}
      accessibilityLabel={label}
      style={[styles.card, tone === 'needs' && styles.cardNeeds, style]}
    >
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
  // Walk finding 1: a value without a digit is words, such as "Opening dip due": the body font.
  const words = !/\d/.test(value);
  return (
    <View accessible style={styles.figureRow}>
      <Text style={[styles.note, styles.figureLabel]}>{label}</Text>
      <Text style={[strong ? styles.figureStrong : styles.figure, words && styles.figureWords]}>
        {value}
      </Text>
    </View>
  );
}

export function Field({
  label,
  numeric,
  large = false,
  labelShown = true,
  ...input
}: {
  label: string;
  /** False when a heading above already names the field: the label is then only read out. */
  labelShown?: boolean;
  /** A ₦ amount, litres or a meter reading, typed in IBM Plex Mono: any decimal-pad field by default. */
  numeric?: boolean;
  /** The one figure a screen is about, such as a sale's amount: 68 dp, 30 sp. */
  large?: boolean;
} & TextInputProps) {
  const figure = numeric ?? input.keyboardType === 'decimal-pad';
  return (
    <View style={styles.field}>
      {labelShown ? <Text style={styles.label}>{label}</Text> : null}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.slate}
        style={[styles.input, figure && styles.inputFigures, large && styles.inputLarge]}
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
  slim = false,
  tall = false,
  label,
}: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: ButtonVariant;
  hint?: string;
  /** A small action beside other content: 48 dp, as wide as its words. */
  slim?: boolean;
  /** 56 dp whatever the look, to stand level with a primary button beside it. */
  tall?: boolean;
  /** What a screen reader hears, when the words on the button need more around them. */
  label?: string;
}) {
  const off = disabled || busy;
  const look = BUTTON[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        look.box,
        slim && variant !== 'text' && styles.slim,
        tall && styles.tall,
        off && variant !== 'text' && styles.off,
        pressed && !off && styles.pressed,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={look.spinner} />
      ) : (
        <Text style={[look.text, slim && styles.slimText, off && styles.offText]}>{title}</Text>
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

/**
 * Puts `onPress` on the Back key while the control that shows it is enabled. `underneath` (the bottom bar)
 * goes below every other: a Cancel on its screen runs first.
 */
function useBackKey(onPress: () => void, disabled: boolean, underneath = false) {
  const action = useRef(onPress);
  action.current = onPress;
  useEffect(() => {
    if (disabled) return undefined;
    const entry = { current: () => action.current() };
    if (underneath) backActions.unshift(entry);
    else backActions.push(entry);
    return () => {
      const at = backActions.indexOf(entry);
      if (at >= 0) backActions.splice(at, 1);
    };
  }, [disabled, underneath]);
}

/** A Back or Cancel button with words, such as Cancel on a form; the Back key does what it does. */
export function BackButton({
  title,
  onPress,
  disabled = false,
}: {
  title: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  useBackKey(onPress, disabled);
  return <Button title={title} variant="secondary" onPress={onPress} disabled={disabled} />;
}

/** The header's back arrow: 48 dp, drawn, read out as Back (or Cancel). */
function BackArrow({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
}) {
  useBackKey(onPress, disabled);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.iconButton, styles.backArrow, pressed && styles.pressed]}
    >
      <View style={[styles.chevron, disabled && styles.chevronOff]} />
    </Pressable>
  );
}

/** A 48 dp button with a drawn icon and no words on screen, such as Home's lock; `label` says it. */
export function IconButton({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
    >
      {children}
    </Pressable>
  );
}

/** A choice among a few, such as a nozzle or a payment method. Tall enough for a thumb (48 dp and up). */
export function Choices<T extends string>({
  label,
  options,
  value,
  onChange,
  across = 2,
  heading = false,
}: {
  label: string;
  options: readonly { value: T; title: string; hint?: string | null; disabled?: boolean }[];
  /** What is chosen: one, or several for a list of ticks. */
  value: T | null | readonly T[];
  onChange: (value: T) => void;
  /** How many to a row: two, three for Cash, Card and Transfer, or one for a list of reasons. */
  across?: 1 | 2 | 3;
  /** The label is a step of the form, such as "1. Nozzle", and is read as a heading. */
  heading?: boolean;
}) {
  const many = Array.isArray(value);
  const chosen = (option: T) => (many ? value.includes(option) : value === option);
  return (
    <View style={styles.field}>
      <Text accessibilityRole={heading ? 'header' : undefined} style={styles.label}>
        {label}
      </Text>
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
              style={[
                styles.choice,
                across === 3 && styles.choiceThird,
                across === 1 && styles.choiceWhole,
                on && styles.choiceOn,
                off && styles.off,
              ]}
            >
              {/* Walk finding 6: the check sits in the corner, so a label on two lines stays centred. */}
              {on ? (
                <View style={styles.choiceCheck}>
                  <Mark shape="✓" color={colors.white} size={14} />
                </View>
              ) : null}
              <View style={styles.choiceTitle}>
                <Text style={[styles.choiceText, on && styles.choiceTextOn, off && styles.offText]}>
                  {option.title}
                </Text>
              </View>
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

/** The plain note's text, for a sentence inside a `Notice`. */
export const noteStyle = { ...body(), color: colors.ink, fontSize: 15 } as const;

export function ErrorText({ children }: { children: string | null }) {
  if (!children) return null;
  return (
    <Text accessibilityRole="alert" style={styles.error}>
      {children}
    </Text>
  );
}

/**
 * NFR-16: ▼ ▲ ✓ ● drawn, not typed, as on the web: no font has to have them, so they look the same on every
 * phone. Plain views (no drawing library, DEV-11). They go with words, so a screen reader skips them.
 */
export type MarkShape = '▼' | '▲' | '✓' | '●';

export function Mark({
  shape,
  color: tint,
  size = 13,
}: {
  shape: MarkShape;
  color: string;
  size?: number;
}) {
  const box: ViewStyle = {
    width: size,
    height: size,
    alignItems: 'center',
    justifyContent: 'center',
  };
  const half = size / 2;
  const drawn = (() => {
    switch (shape) {
      case '▼':
      case '▲':
        return (
          <View
            style={{
              width: 0,
              height: 0,
              borderLeftWidth: half,
              borderRightWidth: half,
              borderLeftColor: 'transparent',
              borderRightColor: 'transparent',
              ...(shape === '▼'
                ? { borderTopWidth: size * 0.83, borderTopColor: tint }
                : { borderBottomWidth: size * 0.83, borderBottomColor: tint }),
            }}
          />
        );
      case '✓':
        return (
          <View
            style={{
              width: size * 0.42,
              height: size * 0.75,
              marginTop: -size * 0.12,
              borderRightWidth: Math.max(2, size * 0.17),
              borderBottomWidth: Math.max(2, size * 0.17),
              borderColor: tint,
              transform: [{ rotate: '45deg' }],
            }}
          />
        );
      case '●':
        return (
          <View
            style={{
              width: size * 0.66,
              height: size * 0.66,
              borderRadius: size,
              backgroundColor: tint,
            }}
          />
        );
    }
  })();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`mark ${shape}`}
      style={box}
    >
      {drawn}
    </View>
  );
}

/**
 * BR-SHF-07, NFR-16: a cash difference with its mark, words and colour: ▼ short, ▲ over, ✓ none, and
 * "Not counted yet" for a shift not counted (never ₦0.00). Never colour alone.
 */
export type DifferenceTone = 'short' | 'over' | 'balanced' | 'none';

export function differenceOf(varianceKobo: bigint | null): {
  tone: DifferenceTone;
  mark: MarkShape | null;
  words: string;
} {
  if (varianceKobo === null) return { tone: 'none', mark: null, words: t('cash.notCounted') };
  if (varianceKobo === 0n) return { tone: 'balanced', mark: '✓', words: t('cash.exact') };
  return varianceKobo < 0n
    ? { tone: 'short', mark: '▼', words: t('cash.short', { amount: formatNaira(-varianceKobo) }) }
    : { tone: 'over', mark: '▲', words: t('cash.over', { amount: formatNaira(varianceKobo) }) };
}

const DIFFERENCE_COLOUR: Record<DifferenceTone, string> = {
  short: colors.short,
  over: colors.over,
  balanced: colors.balanced,
  none: colors.slate,
};

export function Difference({
  varianceKobo,
  large = false,
}: {
  varianceKobo: bigint | null;
  /** The figure a screen is about, such as on the shift screen: 24 sp. */
  large?: boolean;
}) {
  const { tone, mark, words } = differenceOf(varianceKobo);
  const tint = DIFFERENCE_COLOUR[tone];
  const size = large ? 24 : 16;
  return (
    <View accessible accessibilityLabel={words} style={styles.difference}>
      {mark ? <Mark shape={mark} color={tint} size={Math.round(size * 0.82)} /> : null}
      <Text
        style={[
          styles.differenceText,
          // 24/30 as in the pack (measurements.json "review"), with no font padding added on Android.
          { color: tint, fontSize: size },
          large && { lineHeight: 30, includeFontPadding: false },
        ]}
      >
        {words}
      </Text>
    </View>
  );
}

/** NFR-16: a shift's state as a chip: Open ●, Waiting (amber tint), Closed ✓ (green tint). */
export type ChipTone = 'open' | 'wait' | 'closed';

const CHIP: Record<ChipTone, { box: ViewStyle; text: TextStyle; mark: MarkShape | null }> = {
  open: { box: { backgroundColor: colors.inkTint }, text: { color: colors.ink }, mark: '●' },
  wait: {
    box: { backgroundColor: colors.amberTint },
    text: { color: colors.amberText },
    mark: null,
  },
  closed: {
    box: { backgroundColor: colors.balancedTint },
    text: { color: colors.balanced },
    mark: '✓',
  },
};

export function Chip({ tone, children }: { tone: ChipTone; children: string }) {
  const look = CHIP[tone];
  return (
    <View accessible accessibilityLabel={children} style={[styles.chip, look.box]}>
      {look.mark ? <Mark shape={look.mark} color={String(look.text.color)} size={12} /> : null}
      <Text style={[styles.chipText, look.text]}>{children}</Text>
    </View>
  );
}

/**
 * NFR-16: one line of figures, a label with its value on the right, over a soft rule. `sum` is the line
 * that adds up those above it, over an ink rule.
 */
export function Line({
  label,
  value,
  sum = false,
  hint,
  hintFigures = false,
}: {
  label: string;
  value: ReactNode;
  sum?: boolean;
  /** Lines under the label, such as how a figure was worked out. */
  hint?: string | readonly string[];
  /**
   * The lines under the label are figures, such as "742.0 L at ₦950.00": IBM Plex Mono. One flag per line
   * when only some are, such as the meters "1,052.5 to 1,092.5" over "at ₦950.00".
   */
  hintFigures?: boolean | readonly boolean[];
}) {
  const hints = hint === undefined ? [] : typeof hint === 'string' ? [hint] : hint;
  const figuresAt = (index: number) =>
    typeof hintFigures === 'boolean' ? hintFigures : (hintFigures[index] ?? false);
  return (
    <View
      accessible
      // Android's layout places a wrapped row wrongly under baseline alignment, so a long hint pushed
      // the figure onto the line below it. Label and figure are both 16 sp: their tops line up the same.
      style={[styles.line, sum && styles.lineSum, hints.length > 0 && { alignItems: 'flex-start' }]}
    >
      <View style={styles.lineLabel}>
        <Text style={[styles.lineText, sum && styles.lineTextSum]}>{label}</Text>
        {hints.map((each, index) =>
          each ? (
            <Text key={each} style={[styles.note, figuresAt(index) && styles.noteFigures]}>
              {each}
            </Text>
          ) : null,
        )}
      </View>
      {typeof value === 'string' ? (
        <Text style={[styles.lineFigure, sum && styles.lineFigureSum]}>{value}</Text>
      ) : (
        value
      )}
    </View>
  );
}

/**
 * NFR-16: a switch among two to four, such as Naira or Litres, or Waiting, Open and Closed. Each part is
 * 48 dp; the one that is on is white on the soft ground.
 */
export function Switch<T extends string>({
  label,
  options,
  value,
  onChange,
  style,
}: {
  label: string;
  /** `icon` draws a mark before the words, in the words' colour, such as Pick a day's calendar. */
  options: readonly { value: T; title: string; icon?: (color: string) => ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={[styles.switch, style]}>
      {options.map((option) => {
        const on = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityLabel={option.title}
            accessibilityState={{ checked: on }}
            onPress={() => onChange(option.value)}
            style={[styles.switchPart, on && styles.switchPartOn]}
          >
            {option.icon ? (
              <View style={styles.switchWithIcon}>
                {option.icon(colors.ink)}
                <Text style={[styles.switchText, on && styles.switchTextOn]}>{option.title}</Text>
              </View>
            ) : (
              <Text style={[styles.switchText, on && styles.switchTextOn]}>{option.title}</Text>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

/** NFR-16: a note in a box: `warn` (amber edge) for something to act on, `ok` (green) for done. */
export function Notice({ tone = 'warn', children }: { tone?: 'warn' | 'ok'; children: ReactNode }) {
  return (
    <View
      accessibilityLiveRegion={tone === 'ok' ? 'polite' : undefined}
      style={tone === 'ok' ? styles.ok : styles.notice}
    >
      {tone === 'ok' ? (
        <View style={styles.okRow}>
          <Mark shape="✓" color={colors.balanced} size={16} />
          <View style={styles.okText}>{children}</View>
        </View>
      ) : typeof children === 'string' ? (
        // Plain words, such as "This device has no local database yet": React Native needs them in a Text.
        <Text style={styles.label}>{children}</Text>
      ) : (
        children
      )}
    </View>
  );
}

/** NFR-16: where a form of several screens is, as bars: done and current ones are ink. */
export function Steps({ count, at }: { count: number; at: number }) {
  return (
    <View
      accessible
      accessibilityLabel={t('common.step', { at: at + 1, count })}
      style={styles.steps}
    >
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={[styles.step, index <= at && styles.stepOn]} />
      ))}
    </View>
  );
}

/**
 * NFR-16: a short message at the top of the screen, under the status bar, for 4 seconds, read out by a
 * screen reader. Only for what went right: a refused or failed save stays on its screen as an error.
 */
export const MESSAGE_MS = 4000;

let showing: ((text: string) => void) | null = null;

export function showMessage(text: string) {
  AccessibilityInfo.announceForAccessibility(text);
  showing?.(text);
}

export function MessageHost() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    showing = (next) => {
      setText(next);
      clearTimeout(timer);
      timer = setTimeout(() => setText(null), MESSAGE_MS);
    };
    return () => {
      showing = null;
      clearTimeout(timer);
    };
  }, []);
  if (!text) return null;
  return (
    <View pointerEvents="none" accessibilityLiveRegion="polite" style={styles.message}>
      <Text style={styles.messageText}>{text}</Text>
    </View>
  );
}

/**
 * NFR-16: the bottom bar shows under this screen, so the screen has no back arrow and leaves the room at the
 * bottom of the phone to the bar.
 */
const BarBelow = createContext(false);
export const BarBelowProvider = BarBelow.Provider;

/**
 * NFR-16: the app draws edge to edge, so a white strip the height of the status bar sits over every
 * screen; text that scrolls up goes under it instead of under the clock and the icons.
 */
export function StatusBarCover() {
  return <View pointerEvents="none" style={styles.statusBarCover} />;
}
export function useBarBelow(): boolean {
  return useContext(BarBelow);
}

export interface BarItem {
  key: string;
  title: string;
  /** What a screen reader hears, such as "Alerts (2 new)". */
  label?: string;
  /** Drawn by the caller, in the colour it is given. */
  icon: (color: string) => ReactNode;
  count?: number;
  onPress: () => void;
}

/** Whether the on-screen keyboard is open: the bottom bar hides while it is. */
export function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', () => setOpen(true));
    const hidden = Keyboard.addListener('keyboardDidHide', () => setOpen(false));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return open;
}

/** The bottom bar keeps clear of a 3-button navigation bar (48 dp) under it, and of the gesture bar. */
export const BAR_NAV_ROOM = 48;

/**
 * NFR-16: the bottom bar of the screens a person moves between: Home, Sell, Shifts, Reports, Alerts, each
 * with today's condition. The phone's Back key goes Home from any of them; on Home it does nothing.
 */
export function BottomBar({
  items,
  current,
  onHome,
}: {
  items: readonly BarItem[];
  current: string;
  onHome: () => void;
}) {
  useBackKey(onHome, current === 'home', true);
  return (
    <View accessibilityRole="tablist" accessibilityLabel={t('bar.label')} style={styles.bar}>
      {items.map((item) => {
        const selected = item.key === current;
        return (
          <Pressable
            key={item.key}
            testID={`bar-${item.key}`}
            accessibilityRole="button"
            accessibilityLabel={item.label ?? item.title}
            accessibilityState={{ selected }}
            onPress={item.onPress}
            style={({ pressed }) => [styles.barItem, pressed && styles.pressed]}
          >
            <View style={[styles.barPill, selected && styles.barPillOn]}>
              {item.icon(selected ? colors.white : colors.ink)}
            </View>
            {item.count ? (
              <View style={styles.barCount}>
                <Text style={styles.barCountText}>{item.count}</Text>
              </View>
            ) : null}
            <Text style={[styles.barText, selected && styles.barTextOn]}>{item.title}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * NFR-16: Android draws the app under its navigation bar, so the bottom of a screen keeps this much room.
 * It is more than the 3-button bar (48) and the gesture bar's touch area, so the last button never sits
 * where a tap sends the phone home. A fixed allowance, as the app has no inset library (native).
 */
export const NAV_BAR_ROOM = 64;

/** Room for Android's status bar at the top of a screen, which the app is drawn under. */
const STATUS_BAR_ROOM = (StatusBar.currentHeight || 24) + 8;

export const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: colors.white,
    paddingHorizontal: 16,
    paddingTop: STATUS_BAR_ROOM,
    paddingBottom: NAV_BAR_ROOM,
  },
  scroll: { flex: 1, backgroundColor: colors.white },
  statusBarCover: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: StatusBar.currentHeight || 24,
    backgroundColor: colors.white,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: STATUS_BAR_ROOM,
    paddingBottom: NAV_BAR_ROOM,
  },
  aboveFooter: { paddingBottom: 24 },
  /** The bottom bar keeps the navigation room; the screen above it only needs a margin. */
  aboveBar: { paddingBottom: 24 },
  footerAboveBar: { paddingBottom: 12 },
  bar: {
    flexDirection: 'row',
    paddingHorizontal: 6,
    paddingTop: 6,
    paddingBottom: 8 + BAR_NAV_ROOM,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
  barItem: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
    minHeight: 64,
    paddingVertical: 4,
  },
  barPill: {
    width: 60,
    height: 32,
    borderRadius: 16,
    // A background from the start: Android drops the radius of a background added only once the tab is chosen.
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barPillOn: { backgroundColor: colors.ink },
  barText: { ...body(500), fontSize: 14, lineHeight: 20, color: colors.ink },
  barTextOn: { ...body(600) },
  barCount: {
    position: 'absolute',
    top: 0,
    left: '50%',
    marginLeft: 10,
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 5,
    backgroundColor: colors.amber,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barCountText: { ...body(600), fontSize: 12, lineHeight: 20, color: colors.ink },
  footer: { gap: 10, marginTop: 'auto' },
  footerBar: {
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: NAV_BAR_ROOM,
    borderTopWidth: 1,
    borderTopColor: colors.line,
    backgroundColor: colors.white,
  },
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: touchTarget.stationMinDp,
  },
  headText: { flex: 1, minWidth: 0 },
  title: { ...heading(), fontSize: 24, lineHeight: 29, color: colors.ink },
  subtitle: { ...body(), fontSize: 15, color: colors.slate, marginTop: 2 },
  sectionHeading: { ...heading(), fontSize: 18, lineHeight: 23, color: colors.ink },
  body: { marginTop: 16, gap: 16 },
  bodyFill: { flex: 1 },
  card: {
    backgroundColor: colors.white,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.lg,
    padding: 16,
    gap: 12,
  },
  cardNeeds: { backgroundColor: colors.amberTint, borderColor: colors.amber },
  /** The first line of a card in a list, such as a pump or an alert. */
  cardTitle: { ...body(600), fontSize: 17, color: colors.ink, flexShrink: 1 },
  /** A card's title with something at its right, such as an alert's time. */
  /** The words at the foot of a card that opens something, with a chevron. */
  cardLink: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  cardLinkText: { ...body(600), fontSize: 16, color: colors.ink, textDecorationLine: 'underline' },
  cardHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  iconButton: {
    width: touchTarget.stationMinDp,
    height: touchTarget.stationMinDp,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backArrow: { marginLeft: -12 },
  /** The back arrow: two strokes of 2.4 dp, as the mockup's 28 dp chevron. */
  chevron: {
    width: 14,
    height: 14,
    marginLeft: 6,
    borderLeftWidth: 2.4,
    borderBottomWidth: 2.4,
    borderColor: colors.ink,
    transform: [{ rotate: '45deg' }],
  },
  chevronOff: { borderColor: colors.slate },
  field: { gap: 6 },
  label: { ...body(600), fontSize: 15, color: colors.ink },
  input: {
    minHeight: touchTarget.stationPrimaryDp,
    borderWidth: 1.5,
    borderColor: colors.slate,
    borderRadius: 12,
    backgroundColor: colors.white,
    paddingHorizontal: 14,
    paddingVertical: 12,
    ...body(),
    fontSize: 20,
    color: colors.ink,
  },
  inputFigures: { ...figures(500) },
  inputLarge: { ...figures(600), minHeight: 68, fontSize: 30, paddingVertical: 8 },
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
  /** A status in place of a figure ("Not taken yet"): the body font, the figure's size and place. */
  figureWords: { ...body(500) },
  figureStrong: {
    ...figures(600),
    fontSize: 18,
    color: colors.ink,
    textAlign: 'right',
    marginLeft: 'auto',
  },
  button: {
    minHeight: touchTarget.stationMinDp,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  primary: { backgroundColor: colors.amber, minHeight: touchTarget.stationPrimaryDp },
  secondary: {
    backgroundColor: colors.white,
    borderWidth: 2,
    borderColor: colors.ink,
    minHeight: 52,
  },
  slim: { minHeight: touchTarget.stationMinDp, alignSelf: 'flex-start' },
  tall: { minHeight: touchTarget.stationPrimaryDp },
  slimText: { fontSize: 16 },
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
    minHeight: 64,
    minWidth: 96,
    flexGrow: 1,
    flexBasis: '40%',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: colors.lineStrong,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    padding: 8,
  },
  choiceThird: { flexBasis: '28%', minWidth: 0, paddingHorizontal: 4 },
  choiceWhole: { flexBasis: '100%', minHeight: 52 },
  choiceOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  choiceTitle: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12 },
  choiceCheck: { position: 'absolute', top: 6, right: 6 },
  choiceText: { ...body(600), color: colors.ink, fontSize: 17, textAlign: 'center' },
  choiceTextOn: { color: colors.white },
  choiceHint: { ...body(), color: colors.slate, fontSize: 14, textAlign: 'center' },
  error: { ...body(500), color: colors.over, fontSize: 15 },
  note: { ...body(), color: colors.slate, fontSize: 15 },
  notice: {
    backgroundColor: colors.amberTint,
    borderRadius: 12,
    borderLeftWidth: 4,
    borderLeftColor: colors.amber,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 8,
  },
  ok: {
    backgroundColor: colors.balancedTint,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
  },
  okRow: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  okText: { flex: 1, gap: 4 },
  okWords: { ...body(600), color: colors.balanced, fontSize: 16 },
  difference: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 },
  differenceText: { ...body(600), flexShrink: 1 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  chipText: { ...body(600), fontSize: 14 },
  line: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    paddingVertical: 9,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
  },
  lineSum: { borderTopWidth: 2, borderTopColor: colors.ink },
  lineLabel: { flexShrink: 1, gap: 2 },
  lineText: { ...body(), fontSize: 16, color: colors.ink },
  lineTextSum: { ...body(600) },
  lineFigure: {
    ...figures(500),
    fontSize: 16,
    color: colors.ink,
    textAlign: 'right',
    marginLeft: 'auto',
  },
  lineFigureSum: { ...figures(600) },
  /** NFR-16: the figure a card is about, such as a shift's sales. */
  big: { ...figures(600), fontSize: 19, color: colors.ink },
  large: { ...figures(600), fontSize: 24, color: colors.ink },
  switch: {
    flexDirection: 'row',
    gap: 3,
    padding: 4,
    borderRadius: 12,
    backgroundColor: colors.lineSoft,
  },
  switchPart: {
    flex: 1,
    minHeight: touchTarget.stationMinDp,
    borderRadius: 9,
    paddingHorizontal: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchPartOn: { backgroundColor: colors.white },
  switchText: { ...body(500), fontSize: 15, color: colors.ink, textAlign: 'center' },
  switchTextOn: { ...body(600) },
  switchWithIcon: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  steps: { flexDirection: 'row', gap: 6 },
  step: { flex: 1, height: 6, borderRadius: 3, backgroundColor: colors.line },
  stepOn: { backgroundColor: colors.ink },
  message: {
    position: 'absolute',
    top: STATUS_BAR_ROOM + 4,
    left: 16,
    right: 16,
    alignItems: 'center',
  },
  messageText: {
    ...body(500),
    fontSize: 16,
    color: colors.white,
    backgroundColor: colors.ink,
    borderRadius: 12,
    overflow: 'hidden',
    paddingVertical: 12,
    paddingHorizontal: 16,
    textAlign: 'center',
  },
});

const BUTTON = {
  primary: { box: styles.primary, text: styles.primaryText, spinner: colors.ink },
  secondary: { box: styles.secondary, text: styles.secondaryText, spinner: colors.ink },
  destructive: { box: styles.destructive, text: styles.destructiveText, spinner: colors.white },
  text: { box: styles.textButton, text: styles.textButtonText, spinner: colors.ink },
} as const;
