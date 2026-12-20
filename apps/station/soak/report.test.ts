import appConfig from '../app.json';
import { soakReport, type SoakSample } from './report';

const MINUTE = 60_000;
const twoGb = { model: 'Test 2 GB', sdk: 27, memoryKb: 1_900_000 };

/** One sample a minute for `hours`, changed by `edit`. */
function run(hours: number, edit: (index: number) => Partial<SoakSample> = () => ({})) {
  return Array.from({ length: hours * 60 + 1 }, (_, index): SoakSample => ({
    at: index * MINUTE,
    pid: 100,
    pssKb: 200 * 1024,
    inFront: true,
    offline: false,
    notResponding: false,
    ...edit(index),
  }));
}

describe('DEV-11 soak report', () => {
  it('DEV-11 the app installs on Android 8.0 (API 26) and later', () => {
    const properties = appConfig.expo.plugins.find(
      (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties',
    );
    expect(properties).toEqual([
      'expo-build-properties',
      { android: expect.objectContaining({ minSdkVersion: 26 }) },
    ]);
  });

  it('DEV-11 passes 12 hours on a 2 GB phone without a stop', () => {
    const report = soakReport(twoGb, run(12));
    expect(report).toMatchObject({ hours: 12, stops: [], shortfalls: [], passed: true });
  });

  it('DEV-11 fails when the process was replaced, counting each stop once', () => {
    const report = soakReport(
      twoGb,
      run(12, (i) =>
        i === 60 ? { pid: null } : i > 60 && i < 200 ? { pid: 101 } : i >= 200 ? { pid: 102 } : {},
      ),
    );
    expect(report.stops).toEqual([60 * MINUTE, 200 * MINUTE]);
    expect(report.passed).toBe(false);
  });

  it('DEV-11 fails when Android showed that the app was not responding', () => {
    const report = soakReport(
      twoGb,
      run(12, (i) => ({ notResponding: i === 5 })),
    );
    expect(report.notResponding).toEqual([5 * MINUTE]);
    expect(report.passed).toBe(false);
  });

  it('DEV-11 does not pass a short run, or a run on a bigger phone', () => {
    expect(soakReport(twoGb, run(2)).shortfalls).toEqual(['It ran 2.0 hours, not 12.']);
    expect(soakReport({ ...twoGb, memoryKb: 5_895_656 }, run(12)).shortfalls).toEqual([
      'The phone has 5.6 GB of memory, not 2 GB.',
    ]);
  });

  it('DEV-11 does not pass when the phone was unwatched or showed another app', () => {
    const gap = run(12).filter((sample) => sample.at < 60 * MINUTE || sample.at > 90 * MINUTE);
    expect(soakReport(twoGb, gap).shortfalls).toEqual([
      'The phone was not watched for 1 stretch(es).',
    ]);
    expect(
      soakReport(
        twoGb,
        run(12, (i) => ({ inFront: i !== 9 })),
      ).shortfalls,
    ).toEqual(['Dip Ledger was not on screen the whole time.']);
  });

  it('DEV-11 shows memory at the start, at the end and at its peak', () => {
    const report = soakReport(
      twoGb,
      run(12, (i) => ({ pssKb: (i === 300 ? 400 : 200 + Math.floor(i / 72)) * 1024 })),
    );
    expect(report.memoryMb).toEqual({ start: 200, end: 209, peak: 400 });
  });

  it('DEV-11 an empty run proves nothing', () => {
    expect(soakReport(twoGb, []).passed).toBe(false);
  });
});
