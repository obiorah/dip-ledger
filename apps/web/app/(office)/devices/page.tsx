'use client';

import { PageHead } from '../../../components/PageHead';
import { useState, type FormEvent } from 'react';
import type { Device, RegistrationCode } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { useConfirm } from '../../../components/Confirm';
import { CodeInstructions, DeviceTable, revokeDeviceQuestion } from '../../../components/devices';
import { QrCode } from '../../../components/QrCode';
import { Card, LoadError, Loading } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';

/** DEV-01: register a device with a one-time QR code; DEV-S4: see and revoke devices. */
export default function DevicesPage() {
  const { me, stations } = useOffice();
  const registerAt = stations.filter((station) => can(me, 'device.register', station.id));
  const { data: devices, act, fail, message, loadFailed, reload, refresh } = useData(api.devices);
  const [stationId, setStationId] = useState(registerAt[0]?.id ?? '');
  const [name, setName] = useState('');
  const [code, setCode] = useState<RegistrationCode | null>(null);
  const [ask, dialog] = useConfirm();

  const makeCode = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setCode(await api.createRegistrationCode(stationId, name.trim()));
      setName('');
    } catch (error) {
      fail(error);
    }
  };

  const revoke = async (device: Device) => {
    if (!(await ask(revokeDeviceQuestion(device.name)))) return;
    await act(() => api.revokeDevice(device.id), `${device.name} revoked.`);
  };

  return (
    <>
      <PageHead title="Devices" />
      {loadFailed ? null : <Outcome message={message} />}
      {dialog}
      <div className="cards">
        <Card title="Register a device">
          {registerAt.length === 0 ? (
            <p>There is no station you can register a device at.</p>
          ) : code ? (
            // DEV-01: the code is shown once, so it stays until Done is pressed.
            <div className="one-time-code" aria-label="Registration code">
              <CodeInstructions code={code} />
              <QrCode value={code.qrPayload} label={`Registration code ${code.code}`} />
              <button
                type="button"
                className="btn"
                onClick={() => void refresh().then(() => setCode(null))}
              >
                Done
              </button>
            </div>
          ) : (
            <form onSubmit={(event) => void makeCode(event)} className="form-row">
              <select
                className="field"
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
                className="field grow"
                aria-label="Device name"
                placeholder="Device name, e.g. Pump tablet 1"
                required
                maxLength={80}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
              <button type="submit" className="btn">
                Get code
              </button>
            </form>
          )}
        </Card>
        <Card title="Registered devices">
          {devices ? (
            <DeviceTable
              devices={devices}
              mayRevoke={(device) => can(me, 'device.revoke', device.stationId)}
              onRevoke={(device) => void revoke(device)}
            />
          ) : loadFailed ? (
            <LoadError onRetry={reload}>{message?.text ?? 'The devices did not load.'}</LoadError>
          ) : (
            <Loading lines={3} label="Loading the devices" />
          )}
        </Card>
      </div>
    </>
  );
}
