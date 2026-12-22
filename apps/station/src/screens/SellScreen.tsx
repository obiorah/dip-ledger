import { useState, type ReactNode } from 'react';
import { Text } from 'react-native';
import { PAYMENT_METHODS, type PaymentMethod } from '@dip-ledger/contracts';
import {
  correctedTime,
  formatNaira,
  formatQuantity,
  lineAmountKobo,
  parseNaira,
  parseQuantity,
  priceInForce,
  quantityForAmount,
} from '@dip-ledger/domain';
import { t } from '../i18n';
import type { FuelPrices } from '../sync/local-sync';
import type { NozzleState, ShiftState } from '../sync/shifts';
import { Button, Choices, ErrorText, Field, Screen, styles } from '../ui';

export interface NewSale {
  shiftId: string;
  nozzle: NozzleState;
  enteredAs: 'litres' | 'naira';
  quantityMilli: bigint;
  unitPriceKobo: bigint;
  amountKobo: bigint;
  method: PaymentMethod;
  reference: string | null;
}

/**
 * SHF-02, SHF-03, SHF-04: a sale in four taps: nozzle, amount, method, save. All on one screen, which
 * stays open for the next customer. The other of litres and naira is worked out at the price in force by
 * server-corrected time, offline too.
 */
export function SellScreen({
  shifts,
  nozzles,
  fuel,
  stationId,
  clockOffsetMs,
  onSell,
  onBack,
  notice,
  now = Date.now,
}: {
  /** The person's own open shifts that record every sale. */
  shifts: readonly ShiftState[];
  nozzles: readonly NozzleState[];
  fuel: readonly FuelPrices[];
  stationId: string;
  clockOffsetMs: number | null;
  onSell: (sale: NewSale) => Promise<unknown>;
  onBack: () => void;
  /** Shown above the sale; it never stops one. */
  notice?: ReactNode;
  now?: () => number;
}) {
  const own = nozzles.filter((nozzle) =>
    shifts.some((shift) => shift.nozzleIds.includes(nozzle.id)),
  );
  const [picked, setPicked] = useState<string | null>(null);
  const [enteredAs, setEnteredAs] = useState<'litres' | 'naira'>('naira');
  const [typed, setTyped] = useState('');
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const nozzle = own.find((each) => each.id === picked) ?? (own.length === 1 ? own[0]! : null);
  const priceNow = () =>
    nozzle
      ? (priceInForce(
          fuel.find((product) => product.productId === nozzle.productId)?.prices ?? [],
          nozzle.productId,
          stationId,
          new Date(correctedTime(now(), clockOffsetMs)),
        )?.priceKobo ?? null)
      : null;
  const price = priceNow();

  const value = enteredAs === 'naira' ? parseNaira(typed) : parseQuantity(typed);
  const sale =
    value !== null && value > 0n && price !== null
      ? enteredAs === 'naira'
        ? { amountKobo: value, quantityMilli: quantityForAmount(value, price) }
        : { amountKobo: lineAmountKobo(value, price), quantityMilli: value }
      : null;
  // So little that the other side rounds to nothing.
  const valid = sale !== null && sale.amountKobo > 0n && sale.quantityMilli > 0n;
  const unit = nozzle ? unitName(nozzle.unit) : '';

  const save = async () => {
    const shift = shifts.find((each) => nozzle && each.nozzleIds.includes(nozzle.id));
    if (!nozzle || !shift || !method || price === null || !sale) return;
    const latest = priceNow();
    if (latest !== price) {
      // Between the last touch and now the price changed (BR-PRC-02): the customer must see it first.
      setError(
        latest === null
          ? t('sell.noPrice', { product: nozzle.productName })
          : t('sell.priceChanged', { price: formatNaira(latest) }),
      );
      return;
    }
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      await onSell({
        shiftId: shift.id,
        nozzle,
        enteredAs,
        ...sale,
        unitPriceKobo: price,
        method,
        reference: method === 'cash' ? null : reference.trim() || null,
      });
      setSaved(
        t('sell.saved', {
          nozzle: nozzle.label,
          litres: formatQuantity(sale.quantityMilli),
          unit,
          amount: formatNaira(sale.amountKobo),
          method: t(`method.${method}`),
        }),
      );
      setPicked(null);
      setTyped('');
      setMethod(null);
      setReference('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('common.notSaved'));
    } finally {
      setBusy(false);
    }
  };

  if (own.length === 0)
    return (
      <Screen title={t('sell.title')} subtitle={t('sell.noShift')}>
        <Button title={t('common.back')} variant="secondary" onPress={onBack} />
      </Screen>
    );

  return (
    <Screen scroll title={t('sell.title')}>
      {notice}
      {saved ? (
        <Text accessibilityRole="alert" style={styles.label}>
          {saved}
        </Text>
      ) : null}
      <Choices
        label={t('sell.nozzle')}
        options={own.map((each) => ({
          value: each.id,
          title: each.label,
          hint: each.productName,
        }))}
        value={nozzle?.id ?? null}
        onChange={(id) => {
          setPicked(id);
          setError(null);
        }}
      />
      {nozzle ? (
        <Text style={styles.note}>
          {price === null
            ? t('sell.noPrice', { product: nozzle.productName })
            : t('sell.price', {
                product: nozzle.productName,
                price: formatNaira(price),
                unit: nozzle.unit,
              })}
        </Text>
      ) : null}
      {nozzle?.outOfService ? (
        <ErrorText>{t('sell.outOfService', { pump: nozzle.pumpName })}</ErrorText>
      ) : null}
      <Field
        label={t(enteredAs === 'naira' ? 'sell.byNaira' : 'sell.byLitres')}
        keyboardType="decimal-pad"
        maxLength={15}
        value={typed}
        onChangeText={(text) => {
          setTyped(text);
          setError(null);
        }}
      />
      {typed.trim() && !(value !== null && value > 0n) ? (
        <ErrorText>{t(enteredAs === 'naira' ? 'sell.badNaira' : 'sell.badLitres')}</ErrorText>
      ) : valid ? (
        <Text style={[styles.label, styles.labelFigures]}>
          {enteredAs === 'naira'
            ? t('sell.equalsLitres', { litres: formatQuantity(sale.quantityMilli), unit })
            : t('sell.equalsNaira', { amount: formatNaira(sale.amountKobo) })}
        </Text>
      ) : null}
      <Choices
        label={t('sell.method')}
        options={PAYMENT_METHODS.map((each) => ({ value: each, title: t(`method.${each}`) }))}
        value={method}
        onChange={setMethod}
      />
      {method === 'card' || method === 'transfer' ? (
        <Field
          label={t('sell.reference')}
          maxLength={100}
          value={reference}
          onChangeText={setReference}
        />
      ) : null}
      <ErrorText>{error}</ErrorText>
      <Button
        title={
          valid
            ? t('sell.confirmAmount', { amount: formatNaira(sale.amountKobo) })
            : t('sell.confirm')
        }
        busy={busy}
        disabled={!valid || !method}
        onPress={() => void save()}
      />
      <Button
        title={t(enteredAs === 'naira' ? 'sell.switchToLitres' : 'sell.switchToNaira')}
        variant="secondary"
        onPress={() => {
          setEnteredAs(enteredAs === 'naira' ? 'litres' : 'naira');
          setTyped('');
        }}
      />
      <Button title={t('common.back')} variant="secondary" onPress={onBack} disabled={busy} />
    </Screen>
  );
}

/** "litre" as "litres"; "kg" and "scm" stay as they are. */
export function unitName(unit: string): string {
  return unit === 'litre' ? t('unit.litres') : unit;
}
