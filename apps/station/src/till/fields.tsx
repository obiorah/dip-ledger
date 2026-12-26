import { useMemo, useRef } from 'react';
import type { KeyboardTypeOptions } from 'react-native';
import { t } from '../i18n';
import { Field, showMessage } from '../ui';
import { BurstDetector } from './scanner';

/**
 * POS-02, POS-05, POS-06: a field for an amount. A scanner's burst never types into it: the field goes
 * back to what it held before the burst began, with a word to the cashier.
 */
export function AmountField({
  value,
  onChangeText,
  label,
  keyboardType = 'decimal-pad',
}: {
  value: string;
  onChangeText: (text: string) => void;
  label: string;
  /** A discount is typed with a %, which the number pad has not got. */
  keyboardType?: KeyboardTypeOptions;
}) {
  const burst = useMemo(() => new BurstDetector(), []);
  const start = useRef(value);
  return (
    <Field
      label={label}
      keyboardType={keyboardType}
      numeric
      large
      value={value}
      onChangeText={(next) => {
        const added = next.length - value.length;
        const scan = burst.isBurst(value, next);
        if (added > 0 && burst.running === added) start.current = value;
        if (scan) {
          onChangeText(start.current);
          return showMessage(t('till.pay.scanned'));
        }
        onChangeText(next);
      }}
    />
  );
}
