import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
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
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  return (
    <View style={styles.screen}>
      <Text accessibilityRole="header" style={styles.title}>
        {title}
      </Text>
      {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      <View style={styles.body}>{children}</View>
    </View>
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

/**
 * PLT-05: a PIN entry that Android does not treat as a password. On Android 16 the system asks the
 * autofill service about fields marked not important for autofill too, and Google Password Manager
 * offered to save the staff number and PIN after sign-in. It only does that when one of the fields is
 * a password field, so this field is a plain number field and covers the digits with its own dots.
 */
export function PinField({
  label,
  value,
  onChangeText,
  autoFocus,
}: {
  label: string;
  value: string;
  onChangeText: (text: string) => void;
  autoFocus?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <View>
        <TextInput
          accessibilityLabel={label}
          style={[styles.input, styles.pinInput]}
          value={value}
          onChangeText={(text) => onChangeText(text.replace(/\D/g, ''))}
          keyboardType="number-pad"
          maxLength={6}
          autoFocus={autoFocus}
          autoCorrect={false}
          caretHidden
          contextMenuHidden
          {...PRIVATE_FIELD_PROPS}
        />
        <Text
          testID={`${label} dots`}
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          style={styles.pinDots}
        >
          {'\u2022'.repeat(value.length)}
        </Text>
      </View>
    </View>
  );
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
  pinInput: { color: 'transparent' },
  // An opaque cover inside the border: Android ignores a transparent text colour on the input.
  pinDots: {
    position: 'absolute',
    left: 1,
    right: 1,
    top: 1,
    bottom: 1,
    borderRadius: 9,
    backgroundColor: colors.white,
    paddingHorizontal: 13,
    textAlignVertical: 'center',
    fontSize: 20,
    letterSpacing: 4,
    color: colors.ink,
  },
  button: { minHeight: 56, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: colors.primary },
  secondary: { backgroundColor: colors.white, borderWidth: 1, borderColor: colors.primary },
  off: { opacity: 0.5 },
  primaryText: { color: colors.white, fontSize: 18, fontWeight: '700' },
  secondaryText: { color: colors.primary, fontSize: 18, fontWeight: '700' },
  error: { color: colors.danger, fontSize: 15 },
  note: { color: colors.muted, fontSize: 15 },
});
