import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import type { ShiftSaleItem, ShiftSales } from '@dip-ledger/contracts';
import { formatNaira, formatVolume } from '@dip-ledger/domain';
import { messageFor, NetworkError } from '../api';
import { t } from '../i18n';
import { Button, Card, colors, Line, Notice, Screen, styles } from '../ui';
import { body, figures } from '../type';
import { formatLagosTime } from './NeedsAttentionScreen';
import { unitShort } from './SellScreen';

type Loaded =
  | { state: 'loading' }
  | { state: 'offline' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; pages: ShiftSales[] };

/** SHF-15: the figures above the list, the sales rung up beside the value by the meters. */
export function salesLines(sales: ShiftSales): [string, string][] {
  const naira = (kobo: string) => `₦${formatNaira(BigInt(kobo))}`;
  const lines: [string, string][] = [];
  if (sales.rungUp) lines.push([t('shiftSales.rungUp'), naira(sales.rungUp.rungUpKobo)]);
  if (sales.metersKobo !== null) lines.push([t('shiftSales.meters'), naira(sales.metersKobo)]);
  const paid = sales.rungUp ?? sales.declared;
  if (paid) {
    lines.push(
      [t(sales.rungUp ? 'method.cash' : 'shiftSales.cashCounted'), naira(paid.cashKobo)],
      [t('method.card'), naira(paid.cardKobo)],
      [t('method.transfer'), naira(paid.transferKobo)],
    );
  }
  return lines;
}

/** What the person is told above the figures. */
export function salesSummary(sales: ShiftSales): string {
  if (!sales.rungUp) return t('shiftSales.totalsMode');
  const { count, voidedCount } = sales.rungUp;
  const counted = count === 1 ? t('home.oneSaleCount') : t('home.salesCount', { count });
  return voidedCount === 0
    ? counted
    : t('shiftSales.withVoids', { sales: counted, voided: voidedCount });
}

/**
 * SHF-15 (ADR 0011): a closed shift's sales, read live from the server with the person's own sign-in, a
 * page at a time. For reading only: nothing is voided here, and nothing is kept on the phone. Offline it
 * says it needs the internet.
 */
export function ShiftSalesScreen({
  load,
  onBack,
}: {
  /** Rejects with a NetworkError when the server cannot be reached. */
  load: (offset: number) => Promise<ShiftSales>;
  onBack: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const [more, setMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  // The caller passes a new function each render; the first page loads once, and again on Try again.
  const loader = useRef(load);
  loader.current = load;

  const first = useCallback(() => {
    setLoaded({ state: 'loading' });
    loader.current(0).then(
      (page) => setLoaded({ state: 'ready', pages: [page] }),
      (failure: unknown) =>
        setLoaded(
          failure instanceof NetworkError
            ? { state: 'offline' }
            : { state: 'failed', message: messageFor(failure) },
        ),
    );
  }, []);
  useEffect(first, [first]);

  const loadMore = async (pages: ShiftSales[], offset: number) => {
    setMore(true);
    setMoreError(null);
    try {
      const page = await loader.current(offset);
      setLoaded({ state: 'ready', pages: [...pages, page] });
    } catch (failure) {
      setMoreError(messageFor(failure));
    } finally {
      setMore(false);
    }
  };

  const row = (sale: ShiftSaleItem) => {
    const amount = formatNaira(BigInt(sale.amountKobo));
    const litres = formatVolume(BigInt(sale.quantityMilli));
    const unit = unitShort(sale.unit);
    const time = formatLagosTime(new Date(sale.soldAt));
    const methodName = t(`method.${sale.method}`);
    const voided = sale.voided
      ? t('sales.voided', { reason: t(`voidReason.${sale.voided.reason}`) })
      : null;
    const label = [
      t('sales.row', { method: methodName, amount, nozzle: sale.nozzle, litres, unit, time }),
      sale.reference ? t('sales.reference', { reference: sale.reference }) : null,
      voided,
    ]
      .filter(Boolean)
      .join(', ');
    return (
      <View accessible accessibilityLabel={label} style={list.row}>
        <View style={list.left}>
          <Text style={[list.text, voided && list.gone]}>
            <Text style={[list.method, voided && list.gone]}>{methodName}</Text>{' '}
            <Text style={list.slate}>{t('sales.line', { nozzle: sale.nozzle, litres, unit })}</Text>
          </Text>
          <Text style={list.slate}>{time}</Text>
          {sale.reference ? (
            <Text style={list.slate}>{t('sales.reference', { reference: sale.reference })}</Text>
          ) : null}
          {voided ? <Text style={list.voided}>{voided}</Text> : null}
        </View>
        <Text style={[list.amount, voided && list.gone]}>₦{amount}</Text>
      </View>
    );
  };

  const content = () => {
    switch (loaded.state) {
      case 'loading':
        return <Text style={styles.note}>{t('shiftSales.loading')}</Text>;
      case 'offline':
        return (
          <Notice>
            <Text style={styles.label}>{t('shiftSales.offline')}</Text>
            <Text style={styles.note}>{t('shiftSales.offlineText')}</Text>
          </Notice>
        );
      case 'failed':
        return (
          <>
            <Notice>
              <Text style={styles.label}>{t('shiftSales.failed')}</Text>
              <Text style={styles.note}>{loaded.message}</Text>
            </Notice>
            <Button title={t('reports.tryAgain')} variant="secondary" onPress={first} />
          </>
        );
      case 'ready': {
        const { pages } = loaded;
        const top = pages[0]!;
        const next = pages.at(-1)!.nextOffset;
        const sales = pages.flatMap((page) => page.sales);
        return (
          <FlatList
            style={list.list}
            data={sales}
            keyExtractor={(sale) => sale.saleId}
            initialNumToRender={15}
            renderItem={({ item }) => row(item)}
            ListHeaderComponent={
              <Card style={list.summary}>
                <Text style={styles.note}>{salesSummary(top)}</Text>
                {salesLines(top).map(([label, value]) => (
                  <Line key={label} label={label} value={value} />
                ))}
              </Card>
            }
            ListFooterComponent={
              next !== null ? (
                <View style={list.footer}>
                  {moreError ? <Text style={styles.note}>{moreError}</Text> : null}
                  <Button
                    title={t('shiftSales.more')}
                    variant="secondary"
                    busy={more}
                    onPress={() => void loadMore(pages, next)}
                  />
                </View>
              ) : undefined
            }
          />
        );
      }
    }
  };

  return (
    <Screen onBack={onBack} fill title={t('sales.title')} subtitle={t('shiftSales.readOnly')}>
      {content()}
    </Screen>
  );
}

const list = StyleSheet.create({
  list: { flex: 1 },
  summary: { backgroundColor: colors.paper, gap: 2, marginBottom: 8 },
  footer: { paddingVertical: 12, gap: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    minHeight: 60,
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: colors.lineSoft,
  },
  left: { flex: 1, minWidth: 0 },
  text: { ...body(), fontSize: 16, color: colors.ink },
  method: { ...body(600), fontSize: 16, color: colors.ink },
  slate: { ...body(), fontSize: 15, color: colors.slate },
  amount: { ...figures(500), fontSize: 16, color: colors.ink },
  gone: { color: colors.slate, textDecorationLine: 'line-through' },
  voided: { ...body(500), fontSize: 14, color: colors.over },
});
