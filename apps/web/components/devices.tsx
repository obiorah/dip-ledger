// Presentational parts of the Devices page (DEV-01, DEV-S4).
import { clockOffsetExceeds } from '@dip-ledger/domain';
import type { Device, RegistrationCode } from '../lib/api';
import { formatLagos } from '../lib/time';
import type { Question } from './Confirm';
import { Chip, DataTable, type Column } from './ui';

/** DEV-10: the device has not reported it, or cannot tell. */
const UNKNOWN = 'Not known';

/** DEV-S4: revoking a device asks first, with today's words. */
export function revokeDeviceQuestion(name: string): Question {
  return { text: `Revoke ${name}? Anyone signed in on it is signed out now.`, yes: 'Revoke' };
}

export function DeviceTable({
  devices,
  mayRevoke,
  onRevoke,
}: {
  devices: Device[];
  mayRevoke: (device: Device) => boolean;
  onRevoke: (device: Device) => void;
}) {
  const columns: Column<Device>[] = [
    { label: 'Device', title: true, cell: (device) => device.name },
    { label: 'Station', cell: (device) => device.stationName },
    { label: 'Registered', cell: (device) => formatLagos(device.createdAt) },
    {
      label: 'Last synced',
      cell: (device) => (device.lastSyncedAt ? formatLagos(device.lastSyncedAt) : 'Never'),
    },
    { label: 'Waiting to upload', cell: (device) => device.pendingUploads ?? UNKNOWN },
    { label: 'App version', cell: (device) => device.appVersion ?? UNKNOWN },
    {
      label: 'Battery',
      cell: (device) => (device.batteryPercent === null ? UNKNOWN : `${device.batteryPercent}%`),
    },
    {
      label: 'Clock',
      cell: (device) =>
        clockOffsetExceeds(device.clockOffsetMs) ? (
          <strong className="error-text">{clockText(device.clockOffsetMs)}</strong>
        ) : (
          clockText(device.clockOffsetMs)
        ),
    },
    {
      label: 'Status',
      cell: (device) =>
        device.revokedAt ? (
          <Chip tone="plain">Revoked {formatLagos(device.revokedAt)}</Chip>
        ) : (
          'Active'
        ),
    },
    {
      label: 'Revoke',
      action: true,
      cell: (device) =>
        !device.revokedAt && mayRevoke(device) ? (
          <button
            type="button"
            className="btn alt danger-text"
            aria-label={`Revoke ${device.name}`}
            onClick={() => onRevoke(device)}
          >
            Revoke
          </button>
        ) : null,
    },
  ];
  return (
    <DataTable
      columns={columns}
      rows={devices}
      rowKey={(device) => device.id}
      caption="Registered devices"
      empty="No devices registered yet."
    />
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
