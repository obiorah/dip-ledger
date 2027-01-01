'use client';

import { useState, type FormEvent } from 'react';
import type { RegistrationCode, Station } from '../lib/api';
import { api } from './api-client';
import { CodeInstructions } from './devices';
import { QrCode } from './QrCode';

/** DEV-01: makes a one-time code for a new phone at a station. */
export function RegisterDevice({
  registerAt,
  onError,
  onDone,
}: {
  registerAt: Station[];
  onError: (error: unknown) => void;
  onDone: () => Promise<unknown>;
}) {
  const [stationId, setStationId] = useState(registerAt[0]?.id ?? '');
  const [name, setName] = useState('');
  const [code, setCode] = useState<RegistrationCode | null>(null);

  const makeCode = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setCode(await api.createRegistrationCode(stationId, name.trim()));
      setName('');
    } catch (error) {
      onError(error);
    }
  };

  return registerAt.length === 0 ? (
    <p>There is no station you can register a device at.</p>
  ) : code ? (
    // DEV-01: the code is shown once, so it stays until Done is pressed.
    <div className="one-time-code" aria-label="Registration code">
      <CodeInstructions code={code} />
      <QrCode value={code.qrPayload} label={`Registration code ${code.code}`} />
      <button type="button" className="btn" onClick={() => void onDone().then(() => setCode(null))}>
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
  );
}
