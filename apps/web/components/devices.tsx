// Presentational parts of the Devices page (DEV-01, DEV-S4).
import type { Device, RegistrationCode } from '../lib/api';
import { formatLagos } from '../lib/time';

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
