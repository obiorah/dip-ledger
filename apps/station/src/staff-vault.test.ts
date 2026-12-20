import { secureStaffVault, type StaffRecord } from './staff-vault';

const mockStored = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStored.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    // The real module refuses any other key.
    if (!/^[\w.-]+$/.test(key)) throw new Error(`Invalid key ${key}`);
    mockStored.set(key, value);
  },
  deleteItemAsync: async (key: string) => void mockStored.delete(key),
}));

const record = (staffNumber: string): StaffRecord => ({
  deviceId: 'device-1',
  userId: 'user-1',
  staffNumber,
  name: 'Bisi Ade',
  idleMinutes: 5,
  salt: 'aa'.repeat(16),
  iterations: 10_000,
  hash: 'bb'.repeat(32),
  failures: 0,
  unreported: 0,
  locked: false,
});

describe('DEV-07 PIN checks kept in secure storage', () => {
  it('DEV-07 keeps one record per person, whatever the staff number looks like', async () => {
    await secureStaffVault.put(record('0003'));
    await secureStaffVault.put(record('A/7 é'));
    expect(await secureStaffVault.get('0003')).toEqual(record('0003'));
    expect(await secureStaffVault.get('A/7 é')).toEqual(record('A/7 é'));
    await secureStaffVault.remove('0003');
    expect(await secureStaffVault.get('0003')).toBeNull();
  });

  it('DEV-07 keeps when the server last answered across restarts', async () => {
    expect(await secureStaffVault.contact()).toBeNull();
    await secureStaffVault.setContact({ reachedAt: 1, seenAt: 2 });
    expect(await secureStaffVault.contact()).toEqual({ reachedAt: 1, seenAt: 2 });
  });

  it('DEV-02 leaves nothing behind when cleared', async () => {
    await secureStaffVault.put(record('0003'));
    await secureStaffVault.put(record('0002'));
    await secureStaffVault.clear();
    expect(mockStored.size).toBe(0);
  });
});
