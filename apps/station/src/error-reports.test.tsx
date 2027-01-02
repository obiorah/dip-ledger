import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { ErrorScreen } from './ErrorScreen';
import app from '../app.json';

// NFR-13: what the station app calls an error, and that one never stops it. What may leave is tested in
// packages/error-reports.

const made = { error: jest.fn(), fatal: jest.fn(), send: jest.fn(async () => undefined) };
const make = jest.fn(() => made);

function fresh(): typeof import('./error-reports') {
  let module!: typeof import('./error-reports');
  jest.isolateModules(() => {
    module = jest.requireActual('./error-reports');
  });
  return module;
}
const runtime = () => {
  let handler: (error: unknown, isFatal?: boolean) => void = jest.fn();
  const before = handler;
  return {
    before,
    fail: (error: unknown, isFatal?: boolean) => handler(error, isFatal),
    ErrorUtils: {
      getGlobalHandler: () => handler,
      setGlobalHandler: (next: typeof handler) => void (handler = next),
    },
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  process.env.EXPO_PUBLIC_GLITCHTIP_DSN = 'https://public@errors.example.com/4';
});
afterEach(() => {
  delete process.env.EXPO_PUBLIC_GLITCHTIP_DSN;
});

it('NFR-13 an uncaught error is reported with the release, and goes on to React Native as before', () => {
  const reports = fresh();
  const on = runtime();
  reports.startErrorReports(on, make);
  expect(make).toHaveBeenCalledWith(
    expect.objectContaining({ release: expect.stringContaining(`station@${app.expo.version}`) }),
  );
  const error = new Error('fault');
  on.fail(error, false);
  expect(made.error).toHaveBeenCalledWith(error);
  on.fail(error, true);
  expect(made.fatal).toHaveBeenCalledWith(error);
  expect(on.before).toHaveBeenCalledTimes(2);
  expect(reports.releaseName('1a2b3c')).toBe(`station@${app.expo.version}+1a2b3c`);
});

it('NFR-13 a caught error names its place, and the business only by its id', () => {
  const reports = fresh();
  reports.startErrorReports(runtime(), make);
  reports.reportsOf('0193f5d2-0000-4000-8000-000000000001');
  const error = new Error('fault');
  reports.reportError(error, 'till.read');
  expect(made.error).toHaveBeenCalledWith(error, { logger: 'till.read' });
  const [settings] = make.mock.calls[0] as unknown as [{ tags: () => object }];
  expect(settings.tags()).toEqual({ tenant_id: '0193f5d2-0000-4000-8000-000000000001' });
});

it('NFR-13 what waits is sent when the server was reached, at most once a minute', () => {
  const reports = fresh();
  reports.startErrorReports(runtime(), make);
  reports.sendErrorReports(100_000);
  reports.sendErrorReports(120_000);
  expect(made.send).toHaveBeenCalledTimes(1);
  reports.sendErrorReports(160_000);
  expect(made.send).toHaveBeenCalledTimes(2);
});

it('NFR-13 a build without an address of GlitchTip reports nothing', () => {
  delete process.env.EXPO_PUBLIC_GLITCHTIP_DSN;
  const reports = fresh();
  reports.startErrorReports(runtime(), make);
  reports.reportError(new Error('fault'), 'till.read');
  expect(make).not.toHaveBeenCalled();
});

it('NFR-13 a screen that cannot be drawn says so, and opens again', async () => {
  const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  let broken = true;
  const Part = () => {
    if (broken) throw new Error('cannot draw');
    return <Text>The till</Text>;
  };
  await render(
    <ErrorScreen>
      <Part />
    </ErrorScreen>,
  );
  expect(screen.getByText('Something went wrong')).toBeTruthy();
  broken = false;
  await fireEvent.press(screen.getByRole('button', { name: 'Open again' }));
  expect(screen.getByText('The till')).toBeTruthy();
  quiet.mockRestore();
});
