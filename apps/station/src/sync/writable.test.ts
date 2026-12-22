import { memoryLocalSync } from './local-sync';
import { checkWritable, WRITABLE } from './writable';

describe('DEV-03 what the device may write', () => {
  it('SHF-08 a pump test may name its witness by staff number, but not set the name the server checks', () => {
    expect(() => checkWritable('pump_tests', { witness_staff_number: '0003' })).not.toThrow();
    expect(() => checkWritable('pump_tests', { witness: 'Staff no. 0003' })).toThrow(
      'pump_tests has no column witness',
    );
    expect(WRITABLE.pump_tests).not.toContain('witness');
  });

  it('DEV-03 the in-memory store the tests use refuses what the device outbox refuses', async () => {
    const local = memoryLocalSync();
    await expect(local.save('pump_tests', { witness: 'Grace' }, 'user-1')).rejects.toThrow(
      'has no column witness',
    );
    await expect(local.save('settings', {}, 'user-1')).rejects.toThrow('not a local table');
    expect(local.saved).toEqual([]);
  });
});
