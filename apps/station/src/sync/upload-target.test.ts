import { renewUploadTarget, TARGET_NEEDED, type TargetTransaction } from './upload-target';

/** Stands in for the device database: what PowerSync would answer, and what was set. */
function database(state: { saved: boolean; target: string | null }) {
  const tx: TargetTransaction = {
    getOptional<T>(sql: string, params?: unknown[]): Promise<T | null> {
      if (sql.includes('sqlite_sequence')) {
        return Promise.resolve((state.saved ? { seq: 4 } : null) as T | null);
      }
      const id = state.target;
      if (params) state.target = params[0] as string;
      return Promise.resolve({ id } as T);
    },
  };
  return { state, tx };
}

describe('the number downloads wait for on a shared device', () => {
  it('DEV-03 asks for a new number when the next person signs in, so their downloads do not wait for the last person’s', async () => {
    const { state, tx } = database({ saved: true, target: '12' });
    await renewUploadTarget(tx);
    expect(state.target).toBe(TARGET_NEEDED);
  });

  it('DEV-03 leaves a number that is already being asked for', async () => {
    const { state, tx } = database({ saved: true, target: TARGET_NEEDED });
    await renewUploadTarget(tx);
    expect(state.target).toBe(TARGET_NEEDED);
  });

  it.each([
    ['nothing was ever saved', { saved: false, target: null }],
    ['nothing was ever uploaded', { saved: true, target: null }],
  ])('DEV-03 does not hold downloads back on a device where %s', async (_name, start) => {
    const { state, tx } = database(start);
    await renewUploadTarget(tx);
    expect(state.target).toBeNull();
  });
});
