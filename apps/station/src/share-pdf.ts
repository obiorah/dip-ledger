import { printToFileAsync } from 'expo-print';
import { shareAsync } from 'expo-sharing';

/** SHF-15: turns a page into a PDF on the device and opens Android's share sheet. */
export async function sharePdf(html: string, title: string): Promise<void> {
  const { uri } = await printToFileAsync({ html });
  await shareAsync(uri, { mimeType: 'application/pdf', dialogTitle: title });
}
