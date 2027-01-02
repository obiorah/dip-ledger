import { localDb } from './testing/local-db';
import { logoAddress, sqliteBusinessLogo } from './business-logo';

jest.mock('@powersync/react-native', () => jest.requireActual('./testing/powersync-shim'));
const { schema } = jest.requireActual<typeof import('./sync/powersync')>('./sync/powersync');

const PNG = 'iVBORw0KGgoAAAA=';

/** The phone's database, with the two writes the logo makes. */
function phone() {
  const local = localDb(schema);
  const db = {
    getAll: local.db.getAll.bind(local.db),
    async writeTransaction<T>(run: (tx: never) => Promise<T>) {
      return run({
        async execute(sql: string, [id, logo_key, content]: string[]) {
          if (sql.startsWith('DELETE')) return local.remove('business_logo', id!);
          local.put('business_logo', id!, { logo_key: logo_key!, content: content ?? null });
        },
      } as never);
    },
  };
  return { local, logo: sqliteBusinessLogo(db as never) };
}

describe('NFR-25 the logo kept on the phone', () => {
  it('NFR-25 is fetched once, again when it changes, and is gone when the business takes it away', async () => {
    const { local, logo } = phone();
    const fetchLogo = jest.fn(async (): Promise<string | null> => PNG);
    local.put('tenants', 't', { name: 'Ade', logo: 'branding/logo-1.png' });
    await logo.refresh(fetchLogo);
    await logo.refresh(fetchLogo);
    expect(fetchLogo).toHaveBeenCalledTimes(1);
    expect(await logo.address()).toBe(`data:image/png;base64,${PNG}`);
    local.put('tenants', 't', { name: 'Ade', logo: 'branding/logo-2.png' });
    // The old logo is not shown while the new one is not here; offline it is asked for again later.
    expect(await logo.address()).toBeNull();
    fetchLogo.mockResolvedValueOnce(null);
    await logo.refresh(fetchLogo);
    await logo.refresh(fetchLogo);
    expect(fetchLogo).toHaveBeenCalledTimes(3);
    expect(await logo.address()).not.toBeNull();
    local.put('tenants', 't', { name: 'Ade', logo: null });
    await logo.refresh(fetchLogo);
    expect(await logo.address()).toBeNull();
    expect(fetchLogo).toHaveBeenCalledTimes(3);
  });

  it('NFR-25 a file that is no picture never reaches the page', () => {
    expect(logoAddress(null)).toBeNull();
    expect(logoAddress('PHN2Zz4=')).toBeNull();
    expect(logoAddress('iVBORw0KGgo"><script>')).toBeNull();
    expect(logoAddress('/9j/4AAQ')).toBe('data:image/jpeg;base64,/9j/4AAQ');
  });
});
