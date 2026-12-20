// DEV-11: keeps the station app busy on a USB phone for a 12-hour shift and reports whether it stayed up.
//
//   pnpm --filter station soak                 12 hours; SOAK_PIN=<pin> unlocks the app when it locks
//   pnpm --filter station soak --minutes 20    a short check
//   pnpm --filter station soak --report <file> the report of an earlier run
//
// Sign in on the phone first. Each minute it syncs or opens the pumps screen, and it cuts the app's
// connection for 10 minutes in every hour. It touches the phone only while Dip Ledger is on screen.
// Without SOAK_PIN it taps often enough for the idle lock not to start. See docs/station-device.md.

import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { soakReport } from './report.ts';

const APP = 'com.dipledger.station';
const PORTS = [process.env.API_PORT ?? '4000', process.env.POWERSYNC_PORT ?? '8080'];
const INTERVAL_MS = 60_000;

const { values: options } = parseArgs({
  options: { minutes: { type: 'string', default: '720' }, report: { type: 'string' } },
});

function print(report) {
  const { memoryMb: memory } = report;
  console.log(`\nRan ${report.hours.toFixed(2)} hours; on screen ${report.inFrontPercent}%`);
  console.log(`Stops: ${report.stops.length}; not responding: ${report.notResponding.length}`);
  for (const at of report.stops) console.log(`  stopped by ${new Date(at).toISOString()}`);
  if (memory) console.log(`Memory: ${memory.start} MB → ${memory.end} MB (peak ${memory.peak} MB)`);
  console.log(report.passed ? 'DEV-11: PASSED' : 'DEV-11: not proven by this run');
  for (const line of report.shortfalls) console.log(`  - ${line}`);
}

if (options.report) {
  const [device, ...samples] = readFileSync(options.report, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  print(soakReport(device, samples));
  process.exit();
}

const adb = (...args) =>
  execFileSync(process.env.ADB ?? 'adb', args, { encoding: 'utf8', timeout: 30_000 });
const shell = (command) => adb('shell', command);
/** A dropped cable shows up as a gap in the samples, not as the end of the run. */
const attempt = (read) => {
  try {
    return read();
  } catch {
    return null;
  }
};

const focus = () => attempt(() => shell('dumpsys window | grep mCurrentFocus')) ?? '';
const inFront = () => focus().includes(`${APP}/`);

/** What is on screen: each text with the middle of its box. */
function screen() {
  const xml = attempt(() => adb('exec-out', 'uiautomator', 'dump', '/dev/tty')) ?? '';
  return [...xml.matchAll(/<node [^>]*>/g)].flatMap(([node]) => {
    const text = /\btext="([^"]+)"/.exec(node)?.[1];
    const box = /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node)?.slice(1).map(Number);
    return text && box ? [{ text, x: (box[0] + box[2]) >> 1, y: (box[1] + box[3]) >> 1 }] : [];
  });
}

function tap(nodes, text) {
  const node = nodes.find((candidate) => candidate.text === text);
  if (!node || !inFront()) return false;
  return attempt(() => shell(`input tap ${node.x} ${node.y}`)) !== null;
}

function unlock(nodes) {
  if (!process.env.SOAK_PIN) return;
  for (const digit of process.env.SOAK_PIN) tap(nodes, digit);
  tap(screen(), 'Unlock');
}

function sample(offline) {
  const pid =
    Number(
      attempt(() => shell(`pidof ${APP}`))
        ?.trim()
        .split(' ')[0],
    ) || null;
  const memory = pid && attempt(() => shell(`dumpsys meminfo ${pid} | grep -m1 "TOTAL"`));
  const shown = focus();
  return {
    at: Date.now(),
    pid,
    pssKb: Number(/\d+/.exec(memory ?? '')?.[0]) || null,
    inFront: shown.includes(`${APP}/`),
    offline,
    notResponding: shown.includes(`Not Responding: ${APP}`),
  };
}

function work(minute) {
  if (!inFront()) return;
  let nodes = screen();
  if (nodes.some(({ text }) => text === 'Unlock')) return unlock(nodes);
  if (nodes.some(({ text }) => text === 'Back')) {
    tap(nodes, 'Back');
    nodes = screen();
  }
  // Every other minute opens another screen; the next minute comes back.
  if (minute % 2 === 1 && tap(nodes, 'Pumps')) return;
  if (tap(nodes, 'Sync now')) return;
  // The button is below the fold on a small phone.
  const [width, height] = (attempt(() => shell('wm size')) ?? '').match(/\d+/g)?.map(Number) ?? [];
  if (width)
    attempt(() =>
      shell(
        `input swipe ${width >> 1} ${(height * 0.7) | 0} ${width >> 1} ${(height * 0.3) | 0} 300`,
      ),
    );
}

function connection(on) {
  for (const port of PORTS) {
    attempt(() =>
      on ? adb('reverse', `tcp:${port}`, `tcp:${port}`) : adb('reverse', '--remove', `tcp:${port}`),
    );
  }
}

if (!inFront()) {
  console.error('Open Dip Ledger on the phone and sign in first.');
  process.exit(1);
}
const device = {
  model: shell('getprop ro.product.model').trim(),
  sdk: Number(shell('getprop ro.build.version.sdk')),
  memoryKb: Number(/\d+/.exec(shell('grep MemTotal /proc/meminfo'))[0]),
};
const results = join(dirname(fileURLToPath(import.meta.url)), 'results');
mkdirSync(results, { recursive: true });
const file = join(results, `soak-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
writeFileSync(file, `${JSON.stringify(device)}\n`);

const samples = [];
const minutes = Number(options.minutes);
let offline = false;
let stopping = false;
process.on('SIGINT', () => (stopping = true));
// The phone's own setting comes back at the end.
const stayOn = shell('settings get global stay_on_while_plugged_in').trim();
shell('svc power stayon usb');
console.log(`${device.model}, ${minutes} minutes. Samples: ${file}`);
try {
  for (let minute = 0; minute <= minutes && !stopping; minute += 1) {
    const next = Date.now() + INTERVAL_MS;
    const cut = minute % 60 >= 10 && minute % 60 < 20;
    if (cut !== offline) connection(!cut);
    offline = cut;
    const taken = sample(offline);
    samples.push(taken);
    appendFileSync(file, `${JSON.stringify(taken)}\n`);
    if (taken.pid === null) attempt(() => shell(`am start -n ${APP}/.MainActivity`));
    else if (minute < minutes) work(minute);
    if (minute < minutes && !stopping) await sleep(Math.max(0, next - Date.now()));
  }
} finally {
  connection(true);
  attempt(() => shell(`settings put global stay_on_while_plugged_in ${Number(stayOn) || 0}`));
}
print(soakReport(device, samples));
