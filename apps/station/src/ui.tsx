import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';

// Small building blocks for the station screens: large touch targets for use at the pump.

export const colors = {
  ink: '#14213D',
  muted: '#5C677D',
  line: '#D5DBE5',
  surface: '#F5F7FA',
  primary: '#0B6E4F',
  danger: '#B42318',
  white: '#FFFFFF',
};

export function Screen({
  title,
  subtitle,
  scroll = false,
  children,
}: {
  title: string;
  subtitle?: string;
  /** Scroll the whole screen, for forms taller than a small phone (the PIN pad screens). */
  scroll?: boolean;
  children: ReactNode;
}) {
  const content = (
    <>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      <View style={styles.body}>{children}</View>
    </>
  );
  if (!scroll) return <View style={styles.screen}>{content}</View>;
  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
    >
      {content}
    </ScrollView>
  );
}

export function Field({ label, ...input }: { label: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} style={styles.input} {...input} />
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

export function PrivateField(props: { label: string } & TextInputProps) {
  return <Field {...props} {...PRIVATE_FIELD_PROPS} />;
}

export function Button({
  title,
  onPress,
  busy = false,
  disabled = false,
  variant = 'primary',
}: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary';
}) {
  const off = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy }}
      disabled={off}
      onPress={onPress}
      style={[
        styles.button,
        variant === 'secondary' ? styles.secondary : styles.primary,
        off && styles.off,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={variant === 'secondary' ? colors.primary : colors.white} />
      ) : (
        <Text style={variant === 'secondary' ? styles.secondaryText : styles.primaryText}>
          {title}
        </Text>
      )}
    </Pressable>
  );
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
          return (
            <Pressable
              key={option.value}
              accessibilityRole={many ? 'checkbox' : 'radio'}
              accessibilityLabel={option.title}
              accessibilityHint={option.hint ?? undefined}
              accessibilityState={{ checked: on, disabled: option.disabled ?? false }}
              disabled={option.disabled}
              onPress={() => onChange(option.value)}
              style={[styles.choice, on && styles.choiceOn, option.disabled && styles.off]}
            >
              <Text style={[styles.choiceText, on && { color: colors.white }]}>{option.title}</Text>
              {option.hint ? (
                <Text style={[styles.choiceHint, on && { color: colors.white }]}>
                  {option.hint}
                </Text>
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

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.surface, padding: 24, paddingTop: 56 },
  scroll: { flex: 1, backgroundColor: colors.surface },
  scrollContent: { padding: 24, paddingTop: 56 },
  title: { fontSize: 26, fontWeight: '700', color: colors.ink },
  subtitle: { fontSize: 16, color: colors.muted, marginTop: 6 },
  body: { marginTop: 24, gap: 16 },
  field: { gap: 6 },
  label: { fontSize: 15, fontWeight: '600', color: colors.ink },
  input: {
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
    backgroundColor: colors.white,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 20,
    color: colors.ink,
  },
  button: { minHeight: 56, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.primary },
  off: { opacity: 0.5 },
  primaryText: { color: colors.white, fontSize: 18, fontWeight: '700' },
  secondaryText: { color: colors.primary, fontSize: 18, fontWeight: '700' },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  choice: {
    minHeight: 56,
    minWidth: 96,
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: colors.white,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  choiceOn: { backgroundColor: colors.primary },
  choiceText: { color: colors.primary, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  choiceHint: { color: colors.muted, fontSize: 13, textAlign: 'center' },
  error: { color: colors.danger, fontSize: 15 },
  note: { color: colors.muted, fontSize: 15 },
});
