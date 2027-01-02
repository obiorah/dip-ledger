// The PC's half of docs/PHONE-CHECK-0.3.0.md, for a phone on USB with the phone-check build:
//
//   pnpm --filter station phone-check start     PERF-2: five cold starts, from the tap to the first screen
//   pnpm --filter station phone-check sales     PERF-1: how long each save takes while you sell; Ctrl+C ends it
//   pnpm --filter station phone-check errors    NFR-13: shows the error reports the phone sends, and answers every
//                                               other call with an error, as a server with a fault does
import { execFileSync, spawn } from 'node:child_process';
import console from 'node:console';
import { createServer } from 'node:http';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';

const APP = 'com.dipledger.station';
const ADB = process.env.ADB ?? 'adb';
const shell = (...args) =>
  execFileSync(ADB, ['shell', ...args], { encoding: 'utf8', timeout: 30_000 });

/** Each new line of the phone's log: when (ms, the phone's clock) and what. */
function follow(onLine) {
  const tags = ['ActivityTaskManager:I', 'ActivityManager:I', 'ReactNativeJS:V'];
  const log = spawn(ADB, ['logcat', '-v', 'epoch', '-T', '1', '-s', ...tags]);
  log.on('error', (error) => {
    console.error(`adb does not run: ${error.message}`);
    process.exit(1);
  });
  createInterface({ input: log.stdout }).on('line', (line) => {
    const at = /^\s*(\d+\.\d+)/.exec(line)?.[1];
    if (at) onLine(Number(at) * 1000, line);
  });
  return () => log.kill();
}

const verdict = (slowest, limit) =>
  `Slowest ${Math.round(slowest)} ms, must be under ${limit} ms: ${slowest < limit ? 'PASSED' : 'NOT PASSED'}`;

async function start() {
  const times = [];
  for (let n = 1; n <= 5; n++) {
    shell('am', 'force-stop', APP);
    await sleep(2_000);
    let tapped;
    let stop;
    const ready = new Promise((done) => {
      stop = follow((at, line) => {
        if (line.includes('START u0') && line.includes(APP)) tapped = at;
        else if (tapped && line.includes('[speed] ready')) done(at - tapped);
      });
    });
    await sleep(1_000);
    shell('am', 'start', '-n', `${APP}/.MainActivity`);
    const took = await Promise.race([ready, sleep(30_000, null, { ref: false })]);
    stop();
    if (took === null) {
      console.error('No first screen within 30 s. Is this the phone-check build?');
      process.exit(1);
    }
    times.push(took);
    console.log(`Start ${n}: ${Math.round(took)} ms`);
  }
  console.log(`PERF-2. ${verdict(Math.max(...times), 4_000)}`);
}

function sales() {
  const times = [];
  const stop = follow((_at, line) => {
    const [, table, ms] = /\[speed\] saved (\w+) (\d+)/.exec(line) ?? [];
    if (!table) return;
    const sale = table === 'fuel_sales' || table === 'mart_sales';
    if (sale) times.push(Number(ms));
    console.log(`${table}: ${ms} ms${sale ? '' : ' (not a sale, not counted)'}`);
  });
  console.log('Sell on the phone. Ctrl+C when done.');
  process.on('SIGINT', () => {
    stop();
    console.log(
      times.length
        ? `\n${times.length} sales. PERF-1. ${verdict(Math.max(...times), 300)}`
        : '\nNo sale was seen. Is this the phone-check build?',
    );
    process.exit();
  });
}

function errors() {
  const port = 4040;
  createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (part) => (body += part));
    request.on('end', () => {
      if (/^\/api\/\d+\/envelope\//.test(request.url)) {
        console.log('\nAn error report. This is all of it:');
        for (const line of body.split('\n').filter(Boolean))
          console.log(JSON.stringify(JSON.parse(line), null, 2));
        response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      } else {
        console.log(`${request.method} ${request.url.split('?')[0]}: answered 500`);
        response
          .writeHead(500, { 'content-type': 'application/json' })
          .end('{"statusCode":500,"message":"Internal server error"}');
      }
    });
  }).listen(port, '127.0.0.1', () => console.log(`Waiting on port ${port}. Ctrl+C ends it.`));
}

const run = { start, sales, errors }[process.argv[2]];
if (!run) {
  console.error('Usage: pnpm --filter station phone-check <start | sales | errors>');
  process.exit(1);
}
await run();
