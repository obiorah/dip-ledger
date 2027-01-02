import { Linking } from 'react-native';
import { LEGAL_DOCUMENTS, LEGAL_TITLES } from '@dip-ledger/domain';
import { Button } from './ui';

/** NFR-08: our texts, in the phone's browser. They need internet; without it the browser says so. */
export function LegalLinks({ apiUrl = process.env.EXPO_PUBLIC_API_URL }: { apiUrl?: string }) {
  if (!apiUrl) return null;
  return LEGAL_DOCUMENTS.map((document) => (
    <Button
      key={document}
      title={LEGAL_TITLES[document]}
      variant="secondary"
      onPress={() =>
        // A phone without a browser can open nothing; the texts are on the web too.
        void Linking.openURL(new URL(`/legal/${document}`, apiUrl).toString()).catch(
          () => undefined,
        )
      }
    />
  ));
}
