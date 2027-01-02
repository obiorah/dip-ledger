import { useState } from 'react';
import { Text } from 'react-native';
import type { PaperWidth, ReceiptData } from '@dip-ledger/domain';
import { t } from '../i18n';
import {
  Button,
  Card,
  Choices,
  ErrorText,
  Line,
  Notice,
  Screen,
  showMessage,
  styles as ui,
} from '../ui';
import {
  bytesToBase64,
  printReceipt,
  type PairedPrinter,
  type PrinterChoice,
  type ReceiptPrinter,
} from './printer';
import type { ReceiptHeader } from './receipt-data';

// POS-07: choosing the phone's receipt printer. Pairing itself is done in Android's Bluetooth settings;
// here the cashier picks a paired one and its paper width. The logo is made ready now, while online.
// TODO(PRD-GAP): POS-07 says nothing of a logo changed later; it prints once the printer is chosen again.

/** A short receipt to check the printer, its width and the logo. */
export function testReceipt(header: ReceiptHeader, cashierName: string, at: Date): ReceiptData {
  return {
    businessName: header.businessName || t('app.name'),
    stationName: header.stationName,
    footer: header.footer,
    receiptNo: 'TEST',
    soldAt: at,
    cashierName,
    items: [
      {
        name: t('till.print.testItem'),
        unitName: t('till.print.testUnit'),
        quantityMilli: 1000n,
        unitPriceKobo: 10_000n,
        grossKobo: 10_000n,
        discountKobo: 0n,
        netKobo: 10_000n,
        vatRateBp: 0,
        vatKobo: 0n,
      },
    ],
    grossKobo: 10_000n,
    discountKobo: 0n,
    totalKobo: 10_000n,
    vatKobo: 0n,
    payments: [{ method: 'cash', amountKobo: 10_000n, tenderedKobo: 10_000n }],
  };
}

export function TillPrinter({
  printer,
  choice,
  header,
  cashierName,
  now,
  fetchLogo,
  onChoose,
  onBack,
}: {
  printer: ReceiptPrinter | null;
  choice: PrinterChoice | null;
  header: ReceiptHeader;
  cashierName: string;
  now: () => Date;
  /** The tenant's logo file as base64; null when there is none or the phone is offline. */
  fetchLogo: () => Promise<string | null>;
  onChoose: (choice: PrinterChoice | null) => Promise<void>;
  onBack: () => void;
}) {
  const [paired, setPaired] = useState<PairedPrinter[] | null>(null);
  const [picked, setPicked] = useState<string | null>(choice?.address ?? null);
  const [paper, setPaper] = useState<PaperWidth>(choice?.paper ?? 58);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!printer)
    return (
      <Screen title={t('till.print.title')} subtitle={t('till.print.newApp')} onBack={onBack} />
    );

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  };

  const find = () =>
    run(async () => {
      try {
        const found = await printer.paired();
        setPaired(found);
        if (found.length === 0) setError(t('till.print.noneFound'));
      } catch {
        setError(t('till.print.noPermission'));
      }
    });

  const use = () =>
    run(async () => {
      const device = paired?.find((each) => each.address === picked);
      if (!device) return;
      let logo: string | null = null;
      const image = await fetchLogo();
      if (image) {
        try {
          logo = bytesToBase64(await printer.rasterLogo(image, paper));
        } catch {
          logo = null;
        }
      }
      await onChoose({ address: device.address, name: device.name, paper, logo });
      setPaired(null);
      showMessage(
        header.logoKey && !logo
          ? t('till.print.noLogo')
          : t('till.print.saved', { name: device.name }),
      );
    });

  const test = (current: PrinterChoice) =>
    run(async () => {
      try {
        await printReceipt(printer, current, testReceipt(header, cashierName, now()));
        showMessage(t('till.print.testSent'));
      } catch {
        setError(t('till.print.failed'));
      }
    });

  return (
    <Screen scroll title={t('till.print.title')} onBack={onBack} backDisabled={busy}>
      {choice ? (
        <Card>
          <Line
            label={t('till.print.chosen', { name: choice.name, paper: String(choice.paper) })}
            value=""
          />
          <Button
            title={t('till.print.test')}
            variant="secondary"
            busy={busy}
            onPress={() => void test(choice)}
          />
          <Button
            title={t('till.print.forget')}
            variant="text"
            disabled={busy}
            onPress={() => void onChoose(null)}
          />
        </Card>
      ) : (
        <Notice>
          <Text style={ui.label}>{t('till.print.none')}</Text>
        </Notice>
      )}
      {paired && paired.length > 0 ? (
        <>
          <Choices
            label={t('till.print.title')}
            across={1}
            value={picked}
            onChange={setPicked}
            options={paired.map((each) => ({
              value: each.address,
              title: each.name,
              hint: each.address,
            }))}
          />
          <Choices
            label={t('till.print.paper')}
            value={String(paper) as '58' | '80'}
            onChange={(value) => setPaper(value === '80' ? 80 : 58)}
            options={(['58', '80'] as const).map((value) => ({
              value,
              title: t('till.print.mm', { paper: value }),
            }))}
          />
          <Button
            title={t('till.print.use')}
            busy={busy}
            disabled={!picked}
            onPress={() => void use()}
          />
        </>
      ) : (
        <Button
          title={t('till.print.find')}
          variant="secondary"
          busy={busy}
          onPress={() => void find()}
        />
      )}
      <ErrorText>{error}</ErrorText>
      <Button
        title={t('till.print.pair')}
        variant="text"
        disabled={busy}
        onPress={() => void printer.openSettings().catch(() => undefined)}
      />
    </Screen>
  );
}
