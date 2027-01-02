import * as SecureStore from 'expo-secure-store';
import type { ServerContact } from '@dip-ledger/domain';

// DEV-07 (ADR 0006): what the device keeps to check a PIN while it is offline, one entry per person
// who has signed in on it online. Kept in Android's keystore-backed secure storage like the device
// credential, never in SQLite or plain storage: a PIN has at most a million values, so its hash
// alone would not protect it. The PIN itself is never stored.

export interface StaffRecord {
  /** The registration it belongs to; a record from an earlier registration is ignored. */
  deviceId: string;
  userId: string;
  staffNumber: string;
  name: string;
  idleMinutes: number;
  /** What they may do here, as the server last said. Missing from a record an older app kept. */
  permissions?: readonly string[];
  /** PBKDF2-SHA256 of the PIN, with its own random salt. Both hex. */
  salt: string;
  iterations: number;
  hash: string;
  /** PLT-07: how many digits, so the last one signs in. Missing from a record an older app kept. */
  pinLength?: number;
  /** PLT-06: when the server last said this PIN was set. Missing until the first sync after the sign-in. */
  pinSetAt?: string;
  /** PLT-05: wrong PINs on this device since the last accepted sign-in. */
  failures: number;
  /** Of those, the ones the server has not been told about. */
  unreported: number;
  /** PLT-05: the server said this person is locked on this device. */
  locked: boolean;
}

export interface StaffVault {
  get(staffNumber: string): Promise<StaffRecord | null>;
  put(record: StaffRecord): Promise<void>;
  remove(staffNumber: string): Promise<void>;
  /** PLT-07: everyone kept here. */
  all(): Promise<StaffRecord[]>;
  /** When the server last answered this device; null before the first time. */
  contact(): Promise<ServerContact | null>;
  setContact(contact: ServerContact): Promise<void>;
  /** DEV-02: forget everyone, when the device is removed. */
  clear(): Promise<void>;
}

const INDEX = 'dipledger.staff';
const CONTACT = 'dipledger.server-contact';

/** Secure-storage keys allow few characters, so the staff number is written as hex. */
const keyFor = (staffNumber: string) =>
  `${INDEX}.${[...staffNumber].map((char) => (char.codePointAt(0) ?? 0).toString(16)).join('-')}`;

async function readJson<T>(key: string): Promise<T | null> {
  const raw = await SecureStore.getItemAsync(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Secure storage cannot list its keys, so an index of staff numbers is kept for `clear`. */
const index = async () => (await readJson<string[]>(INDEX)) ?? [];

export const secureStaffVault: StaffVault = {
  get: (staffNumber) => readJson<StaffRecord>(keyFor(staffNumber)),
  async put(record) {
    const known = await index();
    if (!known.includes(record.staffNumber)) {
      // The index first: a kill in between leaves a name with no record, never a lost record.
      await SecureStore.setItemAsync(INDEX, JSON.stringify([...known, record.staffNumber]));
    }
    await SecureStore.setItemAsync(keyFor(record.staffNumber), JSON.stringify(record));
  },
  remove: (staffNumber) => SecureStore.deleteItemAsync(keyFor(staffNumber)),
  async all() {
    const records = await Promise.all(
      (await index()).map((staffNumber) => readJson<StaffRecord>(keyFor(staffNumber))),
    );
    return records.filter((record) => record !== null);
  },
  contact: () => readJson<ServerContact>(CONTACT),
  setContact: (contact) => SecureStore.setItemAsync(CONTACT, JSON.stringify(contact)),
  async clear() {
    for (const staffNumber of await index()) {
      await SecureStore.deleteItemAsync(keyFor(staffNumber));
    }
    await SecureStore.deleteItemAsync(INDEX);
    await SecureStore.deleteItemAsync(CONTACT);
  },
};

/** For tests and previews. */
export function memoryStaffVault(): StaffVault & { records: Map<string, StaffRecord> } {
  const records = new Map<string, StaffRecord>();
  let contact: ServerContact | null = null;
  return {
    records,
    get: async (staffNumber) => records.get(staffNumber) ?? null,
    put: async (record) => void records.set(record.staffNumber, record),
    remove: async (staffNumber) => void records.delete(staffNumber),
    all: async () => [...records.values()],
    contact: async () => contact,
    setContact: async (next) => void (contact = next),
    clear: async () => {
      records.clear();
      contact = null;
    },
  };
}
