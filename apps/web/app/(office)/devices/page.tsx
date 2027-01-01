'use client';

import { PageHead } from '../../../components/PageHead';
import type { Device } from '../../../lib/api';
import { can } from '../../../lib/session';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { useConfirm } from '../../../components/Confirm';
import { DeviceTable, revokeDeviceQuestion } from '../../../components/devices';
import { RegisterDevice } from '../../../components/RegisterDevice';
import { Card, LoadError, Loading } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';

/** DEV-01: register a device with a one-time QR code; DEV-S4: see and revoke devices. */
export default function DevicesPage() {
  const { me, stations } = useOffice();
  const registerAt = stations.filter((station) => can(me, 'device.register', station.id));
  const { data: devices, act, fail, message, loadFailed, reload, refresh } = useData(api.devices);
  const [ask, dialog] = useConfirm();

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
          <RegisterDevice registerAt={registerAt} onError={fail} onDone={refresh} />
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
