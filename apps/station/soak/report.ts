// DEV-11: what a soak run on a phone shows. Pure, so the verdict is tested without a phone.

export interface SoakDevice {
  model: string;
  /** Android API level; 26 is Android 8.0. */
  sdk: number;
  /** MemTotal from /proc/meminfo. */
  memoryKb: number;
}

export interface SoakSample {
  /** Epoch ms. */
  at: number;
  /** The app's process id; null when it was not running. */
  pid: number | null;
  /** Memory the app used (PSS); null when it could not be read. */
  pssKb: number | null;
  /** Dip Ledger was on screen. The run never touches the phone when it is not. */
  inFront: boolean;
  /** The run had cut the app's connection. */
  offline: boolean;
  /** Android was showing "isn't responding" for the app. */
  notResponding: boolean;
}

export interface SoakReport {
  hours: number;
  /** Times the app's process ended, whatever the reason: a crash, or Android closing it for memory. */
  stops: number[];
  notResponding: number[];
  memoryMb: { start: number; end: number; peak: number } | null;
  inFrontPercent: number;
  /** Why this run does not prove DEV-11. Empty when it does. */
  shortfalls: string[];
  passed: boolean;
}

/** DEV-11: "a 12-hour shift". */
export const SOAK_HOURS = 12;
/** DEV-11: "a 2 GB RAM device". Android reports a little less than is fitted, never more. */
export const SOAK_MAX_MEMORY_KB = 2 * 1024 * 1024;
/** Longer without a sample and the phone was not being watched (cable out, machine asleep). */
export const MAX_GAP_MS = 5 * 60_000;

const HOUR_MS = 3_600_000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

export function soakReport(device: SoakDevice, samples: readonly SoakSample[]): SoakReport {
  const first = samples[0];
  const last = samples[samples.length - 1];
  const ran = first && last ? last.at - first.at : 0;

  const stops: number[] = [];
  let gaps = 0;
  samples.forEach((sample, index) => {
    const before = samples[index - 1];
    if (!before) {
      if (sample.pid === null) stops.push(sample.at);
      return;
    }
    // Counted once: when the process goes away, or is replaced between two samples.
    if (before.pid !== null && sample.pid !== before.pid) stops.push(sample.at);
    if (sample.at - before.at > MAX_GAP_MS) gaps += 1;
  });
  const notResponding = samples.filter((sample) => sample.notResponding).map(({ at }) => at);

  // The median of the first and last tenth, so that one busy sample does not look like a leak.
  const pss = samples.flatMap((sample) => (sample.pssKb === null ? [] : [sample.pssKb]));
  const tenth = Math.max(1, Math.floor(pss.length / 10));
  const mb = (kb: number) => Math.round(kb / 1024);
  const memoryMb =
    pss.length === 0
      ? null
      : {
          start: mb(median(pss.slice(0, tenth))),
          end: mb(median(pss.slice(-tenth))),
          peak: mb(Math.max(...pss)),
        };
  const inFront = samples.filter((sample) => sample.inFront).length;

  const shortfalls: string[] = [];
  if (stops.length > 0) shortfalls.push(`The app stopped ${stops.length} time(s).`);
  if (notResponding.length > 0) shortfalls.push('The app stopped responding.');
  if (ran < SOAK_HOURS * HOUR_MS) {
    shortfalls.push(`It ran ${(ran / HOUR_MS).toFixed(1)} hours, not ${SOAK_HOURS}.`);
  }
  if (device.memoryKb > SOAK_MAX_MEMORY_KB) {
    shortfalls.push(
      `The phone has ${(device.memoryKb / 1024 / 1024).toFixed(1)} GB of memory, not 2 GB.`,
    );
  }
  if (gaps > 0) shortfalls.push(`The phone was not watched for ${gaps} stretch(es).`);
  if (inFront < samples.length) shortfalls.push('Dip Ledger was not on screen the whole time.');

  return {
    hours: ran / HOUR_MS,
    stops,
    notResponding,
    memoryMb,
    inFrontPercent: samples.length === 0 ? 0 : Math.round((inFront / samples.length) * 100),
    shortfalls,
    passed: shortfalls.length === 0,
  };
}
