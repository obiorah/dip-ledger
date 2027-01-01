import {
  API_TIMEOUT_MS,
  ApiError,
  createStationApi,
  messageFor,
  NetworkError,
  watchSyncRefusals,
} from './api';

const CREDENTIAL = 'tenant.device.secret';
const COULD_NOT_REACH = 'Could not reach the server. Check the network and try again.';

/** A fetch that never answers; it only ends if the call aborts it. */
const hangs = () =>
  jest.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );

const answers = (status: number, body: string) =>
  jest.fn(async () => ({ ok: status < 300, status, text: async () => body }) as Response);

describe('DEV-07 every call to the API has a time limit', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const calls = {
    registerDevice: (api: ReturnType<typeof createStationApi>) => api.registerDevice('ABCD2345'),
    signIn: (api) => api.signIn(CREDENTIAL, '0003', '1357'),
    redeemInvite: (api) => api.redeemInvite(CREDENTIAL, 'ABCD2345', '1357'),
    changePin: (api) => api.changePin('token', '1357', '2468'),
    syncToken: (api) => api.syncToken('token'),
    syncUpload: (api) => api.syncUpload({ token: 'token' }, []),
    syncDecisions: (api) => api.syncDecisions('token', []),
    shiftDay: (api) => api.shiftDay('token', 'station', '2026-12-14'),
    shiftSales: (api) => api.shiftSales('token', 'shift', 0),
    transferTargets: (api) => api.transferTargets('token', 'station'),
  } satisfies Record<string, (api: ReturnType<typeof createStationApi>) => Promise<unknown>>;

  it.each(Object.keys(calls) as (keyof typeof calls)[])(
    'DEV-07 %s gives up after 20 seconds and says the server could not be reached',
    async (name) => {
      const fetchImpl = hangs();
      let failure: unknown = null;
      void calls[name](createStationApi('http://api.test', fetchImpl)).catch(
        (error: unknown) => (failure = error),
      );
      await jest.advanceTimersByTimeAsync(API_TIMEOUT_MS - 1);
      expect(failure).toBeNull();
      await jest.advanceTimersByTimeAsync(1);
      expect(failure).toBeInstanceOf(NetworkError);
      expect(messageFor(failure)).toBe(COULD_NOT_REACH);
      expect(API_TIMEOUT_MS).toBe(20_000);
      const init = fetchImpl.mock.calls[0]![1];
      expect(init.signal?.aborted).toBe(true);
    },
  );

  it('DEV-07 signing out gives up after 20 seconds too, without an error', async () => {
    let done = false;
    void createStationApi('http://api.test', hangs())
      .signOut('token')
      .then(() => (done = true));
    await jest.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    expect(done).toBe(true);
  });

  it('DEV-07 the limit covers an answer that starts and never finishes, even if it cannot be aborted', async () => {
    const stalls = jest.fn(
      async () =>
        ({ ok: true, status: 200, text: () => new Promise<string>(() => undefined) }) as Response,
    );
    let failure: unknown = null;
    void createStationApi('http://api.test', stalls)
      .syncToken('token')
      .catch((error: unknown) => (failure = error));
    await jest.advanceTimersByTimeAsync(API_TIMEOUT_MS);
    expect(failure).toBeInstanceOf(NetworkError);
  });

  it('DEV-07 takes a 404 of the proxy, while the API starts again, for no answer', async () => {
    const proxy = createStationApi('http://api.test', answers(404, '404 page not found\n'));
    await expect(proxy.syncToken('token')).rejects.toBeInstanceOf(NetworkError);
    const server = createStationApi('http://api.test', answers(404, '{"message":"No such code"}'));
    await expect(server.syncToken('token')).rejects.toThrow('No such code');
    const tooLarge = createStationApi('http://api.test', answers(413, 'Request Entity Too Large'));
    await expect(tooLarge.syncUpload({ token: 't' }, [])).rejects.toMatchObject({ status: 413 });
  });

  it('DEV-07 leaves no timer running after an answer', async () => {
    const api = createStationApi('http://api.test', answers(200, '{"token":"t"}'));
    expect(await api.syncToken('token')).toEqual({ token: 't' });
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('DEV-07 what an answer means', () => {
  it("DEV-07 keeps the server's own refusals as they are", async () => {
    const api = createStationApi(
      'http://api.test',
      answers(401, '{"code":"WRONG_PIN","message":"Wrong"}'),
    );
    const failure = await api.signIn(CREDENTIAL, '0003', '0000').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(messageFor(failure)).toBe('Wrong staff number or PIN.');
  });

  it('DEV-07 says the server could not be reached for a gateway error or a page that is not the API', async () => {
    for (const fetchImpl of [answers(502, '<html>Bad gateway'), answers(200, '<html>Log in')]) {
      const failure = await createStationApi('http://api.test', fetchImpl)
        .syncToken('token')
        .catch((error: unknown) => error);
      expect(messageFor(failure)).toBe(COULD_NOT_REACH);
    }
  });
});

describe('DEV-10 sync calls made through the refusal watcher', () => {
  const STATUS = { appVersion: '0.1.0', batteryPercent: 68, pendingUploads: 2 };

  it('DEV-10 the device status reaches the server with every token request and upload', async () => {
    const fetchImpl = answers(200, '{}');
    const api = watchSyncRefusals(createStationApi('http://api.test', fetchImpl), jest.fn());
    await api.syncToken('token', '2026-12-19T10:00:00.000Z', STATUS);
    await api.syncUpload({ token: 'token' }, [], STATUS);
    const bodies = (fetchImpl.mock.calls as unknown as [string, RequestInit][]).map(
      ([, init]) => JSON.parse(String(init.body)) as unknown,
    );
    expect(bodies).toEqual([
      // BR-SUB-03: every token request says that this build obeys read-only.
      {
        deviceTime: '2026-12-19T10:00:00.000Z',
        status: STATUS,
        understands: ['read_only'],
      },
      { entries: [], status: STATUS },
    ]);
  });

  it('DEV-09 a session ended on the server is noticed when asking for decisions too', async () => {
    const onRefused = jest.fn();
    const api = watchSyncRefusals(
      createStationApi('http://api.test', answers(401, '{"message":"Ended"}')),
      onRefused,
    );
    await expect(api.syncDecisions('token', ['op-1'])).rejects.toBeInstanceOf(ApiError);
    expect(onRefused).toHaveBeenCalledWith({ error: expect.any(ApiError), token: 'token' });
  });
});

describe('SHF-15 reading an older day of Shift reports (ADR 0011)', () => {
  const DAY = {
    openShifts: 0,
    card: { terminals: [], cardSalesKobo: '0', differenceKobo: null, alert: false, basis: null },
    mayEnter: false,
    mayReopen: false,
    mayCorrect: false,
    shifts: [],
  };

  it('SHF-15 asks GET /shifts/reports for the station and day with the person’s token', async () => {
    const fetchImpl = answers(200, JSON.stringify(DAY));
    const station = '00000000-0000-4000-8000-000000000003';
    await expect(
      createStationApi('http://api.test', fetchImpl).shiftDay('token-1', station, '2026-12-14'),
    ).resolves.toEqual(DAY);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`http://api.test/shifts/reports?stationId=${station}&tradingDay=2026-12-14`);
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer token-1');
  });

  it('SHF-15 an answer that does not match the schema is refused, not shown', async () => {
    const fetchImpl = answers(
      200,
      JSON.stringify({ ...DAY, card: { ...DAY.card, cardSalesKobo: 1.5 } }),
    );
    await expect(
      createStationApi('http://api.test', fetchImpl).shiftDay('token-1', 'station', '2026-12-14'),
    ).rejects.toMatchObject({ code: 'UNREADABLE_ANSWER' });
  });

  it('SHF-15 the server’s refusal is kept as it is', async () => {
    const fetchImpl = answers(
      404,
      JSON.stringify({ code: 'NOT_FOUND', message: 'No such station' }),
    );
    await expect(
      createStationApi('http://api.test', fetchImpl).shiftDay('token-1', 'station', '2026-12-14'),
    ).rejects.toMatchObject({ status: 404 });
  });
});
