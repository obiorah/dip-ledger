'use client';

import { PageHead } from '../../../components/PageHead';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Device, RegistrationCode } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { CodeInstructions, DeviceTable } from '../../../components/devices';
import { QrCode } from '../../../components/QrCode';

/** DEV-01: register a device with a one-time QR code; DEV-S4: see and revoke devices. */
export default function DevicesPage() {
  const { me, stations } = useOffice();
  const registerAt = stations.filter((station) => can(me, 'device.register', station.id));
  const [devices, setDevices] = useState<Device[]>([]);
  const [stationId, setStationId] = useState(registerAt[0]?.id ?? '');
  const [name, setName] = useState('');
  const [code, setCode] = useState<RegistrationCode | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const show = useCallback((result: Device[] | Error) => {
    if (result instanceof Error) setMessage({ kind: 'error', text: errorText(result) });
    else setDevices(result);
  }, []);

  const load = useCallback(() => fetchDevices().then(show), [show]);

  useEffect(() => {
    let live = true;
    void fetchDevices().then((result) => {
      if (live) show(result);
    });
    return () => {
      live = false;
    };
  }, [show]);

  const makeCode = async (event: FormEvent) => {
    event.preventDefault();
    setMessage(null);
    try {
      setCode(await api.createRegistrationCode(stationId, name.trim()));
      setName('');
    } catch (error) {
      setMessage({ kind: 'error', text: errorText(error) });
    }
  };

  const revoke = async (device: Device) => {
    if (!window.confirm(`Revoke ${device.name}? Anyone signed in on it is signed out now.`)) return;
    setMessage(null);
    try {
      await api.revokeDevice(device.id);
      setMessage({ kind: 'ok', text: `${device.name} revoked.` });
      await load();
    } catch (error) {
      setMessage({ kind: 'error', text: errorText(error) });
    }
  };

  return (
    <>
      <PageHead title="Devices" />
      {message ? (
        <p className={message.kind === 'error' ? 'error' : 'ok'} role="status">
          {message.text}
        </p>
      ) : null}

      <h2>Register a device</h2>
      {registerAt.length === 0 ? (
        <p>There is no station you can register a device at.</p>
      ) : (
        <form onSubmit={(event) => void makeCode(event)} className="row">
          <select
            aria-label="Station"
            value={stationId}
            onChange={(event) => setStationId(event.target.value)}
          >
            {registerAt.map((station) => (
              <option key={station.id} value={station.id}>
                {station.name}
              </option>
            ))}
          </select>
          <input
            aria-label="Device name"
            placeholder="Device name, e.g. Pump tablet 1"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <button type="submit">Get code</button>
        </form>
      )}
      {code ? (
        <section className="panel" aria-label="Registration code">
          <CodeInstructions code={code} />
          <QrCode value={code.qrPayload} label={`Registration code ${code.code}`} />
          <button
            type="button"
            className="link"
            onClick={() => void load().then(() => setCode(null))}
          >
            Done
          </button>
        </section>
      ) : null}

      <h2>Registered devices</h2>
      <DeviceTable
        devices={devices}
        mayRevoke={(device) => can(me, 'device.revoke', device.stationId)}
        onRevoke={(device) => void revoke(device)}
      />
    </>
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

function fetchDevices(): Promise<Device[] | Error> {
  return api
    .devices()
    .catch((error: unknown) =>
      error instanceof Error ? error : new Error('Could not load the devices.'),
    );
}
