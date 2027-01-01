import { reachesServer } from './server-reach';

describe('reachesServer (DEV-06, CTO 1 Jan 2027)', () => {
  it('DEV-06 is reachable only when connected with no failed upload or download', () => {
    expect(reachesServer({ connected: true }, false)).toBe(true);
    expect(reachesServer({ connected: false }, false)).toBe(false);
    expect(reachesServer({ connected: true, uploadError: new Error('fetch failed') }, false)).toBe(
      false,
    );
    expect(
      reachesServer({ connected: true, downloadError: new Error('Network request failed') }, false),
    ).toBe(false);
  });

  it('DEV-12 an upload held back for an app update is not a failure to reach the server', () => {
    expect(reachesServer({ connected: true, uploadError: new Error('Update the app') }, true)).toBe(
      true,
    );
  });
});
