'use client';

import QRCode from 'qrcode';
import { useEffect, useState } from 'react';

/** A QR code for a one-time code, drawn in the browser (nothing is sent anywhere). */
export function QrCode({ value, label }: { value: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { margin: 1, width: 220, errorCorrectionLevel: 'M' })
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [value]);
  // eslint-disable-next-line @next/next/no-img-element -- a data URL; next/image adds nothing here.
  return src ? <img src={src} alt={label} width={220} height={220} /> : null;
}
