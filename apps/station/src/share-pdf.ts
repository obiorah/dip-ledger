import { printToFileAsync } from 'expo-print';
import { shareAsync } from 'expo-sharing';
import { File, Paths } from 'expo-file-system';

/**
 * SHF-15: turns a page into a PDF on the device and opens Android's share sheet. The file is printed
 * under a UUID, then renamed to `fileName` (P1.4 walk), so the person it is sent to sees what it is.
 * expo-file-system comes with expo in the installed build: no new native module.
 */
export async function sharePdf(html: string, title: string, fileName?: string): Promise<void> {
  const { uri } = await printToFileAsync({ html });
  let shared = uri;
  if (fileName) {
    try {
      const named = new File(Paths.cache, fileName);
      await new File(uri).copy(named, { overwrite: true });
      shared = named.uri;
    } catch {
      // A name the phone still refuses: share it under the printed name rather than not at all.
    }
  }
  await shareAsync(shared, { mimeType: 'application/pdf', dialogTitle: title });
}
