// Presentational parts of the Devices page (DEV-01, DEV-S4).
import { clockOffsetExceeds } from '@dip-ledger/domain';
import type { Device, RegistrationCode } from '../lib/api';
import { formatLagos } from '../lib/time';

/** DEV-10: the device has not reported it, or cannot tell. */
const UNKNOWN = 'Not known';

export function DeviceTable({
  devices,
  mayRevoke,
  onRevoke,
}: {
  devices: Device[];
  mayRevoke: (device: Device) => boolean;
  onRevoke: (device: Device) => void;
}) {
  if (devices.length === 0) return <p>No devices registered yet.</p>;
  return (
    <table>
      <thead>
        <tr>
          <th>Device</th>
          <th>Station</th>
          <th>Registered</th>
          <th>Last synced</th>
          <th>Waiting to upload</th>
          <th>App version</th>
          <th>Battery</th>
          <th>Clock</th>
          <th>Status</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {devices.map((device) => (
          <tr key={device.id}>
            <td>{device.name}</td>
            <td>{device.stationName}</td>
            <td>{formatLagos(device.createdAt)}</td>
            <td>{device.lastSyncedAt ? formatLagos(device.lastSyncedAt) : 'Never'}</td>
            <td>{device.pendingUploads ?? UNKNOWN}</td>
            <td>{device.appVersion ?? UNKNOWN}</td>
            <td>{device.batteryPercent === null ? UNKNOWN : `${device.batteryPercent}%`}</td>
            <td className={clockOffsetExceeds(device.clockOffsetMs) ? 'error' : undefined}>
              {clockText(device.clockOffsetMs)}
            </td>
            <td>{device.revokedAt ? `Revoked ${formatLagos(device.revokedAt)}` : 'Active'}</td>
            <td>
              {!device.revokedAt && mayRevoke(device) ? (
                <button type="button" className="danger" onClick={() => onRevoke(device)}>
                  Revoke
                </button>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** DEV-04: how far the device clock was from server time at its last sync. */
export function clockText(offsetMs: number | null): string {
  if (offsetMs === null) return 'Not checked yet';
  if (!clockOffsetExceeds(offsetMs)) return 'Correct';
  const minutes = Math.round(Math.abs(offsetMs) / 60_000);
  return `${minutes} min ${offsetMs > 0 ? 'behind' : 'ahead'}: set the time on the device`;
}

/** The one-time code, as text; the page adds the QR code of `qrPayload` next to it. */
export function CodeInstructions({ code }: { code: RegistrationCode }) {
  return (
    <>
      <p>
        On the new device, open Dip Ledger and scan this QR code, or type the code. It works once,
        until {formatLagos(code.expiresAt)}.
      </p>
      <p className="code">{code.code}</p>
    </>
  );
}
