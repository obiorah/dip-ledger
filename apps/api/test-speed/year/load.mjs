/* global AbortSignal, clearInterval, console, fetch, performance, process, setInterval, setTimeout */
// PRD 7.1, ADR 0028: 20 people at work in the back office of a business after a year, against a running API on the
// database of `pnpm db:seed-year`. A page is every call the office makes for it, at the same time.
//   node apps/api/test-speed/year/load.mjs each            every page once, alone
//   node apps/api/test-speed/year/load.mjs people [secs]   20 people for a minute, 1 to 3 seconds between pages
//   node apps/api/test-speed/year/load.mjs open [secs]     the same 20 people, and 20 open dashboards (PERF-5) while
//                                                          something is recorded every 2 seconds
//   node apps/api/test-speed/year/load.mjs reports         every report of 31 days, alone
import { WebSocket } from 'ws';

const API = process.env.API_URL ?? 'http://localhost:4000';
const ORIGIN = process.env.APP_URL ?? 'http://localhost:3000';
const [mode = 'each', seconds = '60'] = process.argv.slice(2);

const dayMs = 86_400_000;
// The trading day begins at 06:00 in Lagos.
const today = new Date(Date.now() - 5 * 3_600_000).toISOString().slice(0, 10);
const ago = (days) => new Date(Date.parse(today) - days * dayMs).toISOString().slice(0, 10);

async function person(email) {
  let cookie = '';
  const call = async (path, body) => {
    const response = await fetch(API + path, {
      method: body ? 'POST' : 'GET',
      headers: { origin: ORIGIN, cookie, ...(body && { 'content-type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000),
    });
    const set = response.headers.getSetCookie();
    if (set.length) cookie = set.map((one) => one.split(';')[0]).join('; ');
    const text = await response.text();
    if (!response.ok) throw new Error(`${response.status} ${path}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  };
  await call('/auth/sign-in/email', { email, password: 'dipledger-demo' });
  const me = await call('/me');
  await call('/auth/organization/set-active', { organizationId: me.businesses[0].id });
  const stations = (await call('/stations')).map((one) => one.id);
  return { email, call, stations, refused: new Set(), cookie: () => cookie };
}

const SHELL = [
  '/me',
  '/stations',
  '/settings',
  '/entitlements',
  '/announcements',
  '/notifications',
  '/notifications/push',
  '/shifts/approvals',
];
const REPORTS = [
  'daily-sales',
  'payment-mix',
  'wet-stock',
  'attendants',
  'card-check',
  'cash-lodged',
  'gross-margin',
  'station-profit',
  'shop-stock',
  'shop-sales-by-category',
  'shop-sales-by-item',
  'slow-movers',
  'price-log',
  'pump-tests',
  'write-offs-by-reason',
  'count-differences-by-item',
  'count-differences-by-counter',
];
const OFFICE_ONLY = new Set(['gross-margin', 'station-profit', 'card-check', 'cash-lodged']);

/** The script numbers its stations; manager 1 is at the first one and sees no other. */
const stationNumber = (who, station) =>
  Number(/^manager(\d+)/.exec(who.email)?.[1] ?? who.stations.indexOf(station) + 1) - 1;

function pages(who, station) {
  const office = !who.email.startsWith('manager');
  const s = `stationId=${station}`;
  const fortnight = `from=${ago(13)}&to=${today}`;
  const day = ago(1);
  return {
    Home: [
      '/setup/progress',
      '/overview',
      '/overview/trend',
      '/devices',
      `/wet-stock/today?tradingDay=${today}`,
    ],
    'Needs attention': ['/sync/attention', '/sync/attention/summary'],
    Shifts: ['/overview'],
    'Shift reports': [`/shifts/reports?${s}&tradingDay=${day}`],
    Tanks: [
      `/wet-stock/reconciliation?${s}&tradingDay=${day}`,
      `/wet-stock/trend?${s}&to=${today}`,
      '/wet-stock/tolerances',
    ],
    Deliveries: [`/deliveries?${s}&${fortnight}`],
    Expenses: [`/expenses?from=${ago(6)}&to=${today}`, '/expenses/categories'],
    'Shop: tills': [`/mart/tills?${s}&tradingDay=${day}`, '/mart/settings'],
    'Shop: receipts': [`/mart/receipts?${s}&receiptNo=Y${stationNumber(who, station)}-29000`],
    'Stock: orders': [`/mart/purchase-orders?${s}`, '/mart/suppliers', `/mart/stock-items?${s}`],
    'Stock: in stock': [`/mart/stock?${s}`],
    'Stock: value': [`/mart/valuation?${s}`],
    'Stock: receipts': [
      `/mart/goods-receipts?${s}&limit=50`,
      `/mart/goods-receipts/to-approve?${s}`,
    ],
    'Stock: counts': [`/mart/stock-counts?${s}`, '/mart/stock-counts/categories'],
    'Stock: reorder': [`/mart/reorder?${s}`],
    'Stock: near expiry': [`/mart/near-expiry?${s}`],
    Products: ['/catalogue?archived=false&offset=0', '/catalogue/options'],
    'Products: search': ['/catalogue?archived=false&offset=0&search=Item%2002'],
    Prices: ['/prices', '/prices/history'],
    Station: [`/stations/${station}`, '/products', `/stations/${station}/licence`],
    Stations: ['/stations/details'],
    Devices: ['/devices'],
    ...(office && {
      Bank: [`/bank/lodgements?${fortnight}`, '/bank/accounts'],
      'Bank: transfers': [`/bank/matches?${fortnight}`, '/bank/statements'],
    }),
    ...(who.email.startsWith('owner') && {
      Staff: ['/staff', '/staff/invitations', '/devices'],
      'Audit log': ['/audit-log'],
      Plan: ['/billing'],
      Settings: ['/settings/daily-summary', '/notifications/preferences', '/support/grants'],
    }),
  };
}
const reports = (who) =>
  Object.fromEntries(
    REPORTS.filter((key) => !(who.email.startsWith('manager') && OFFICE_ONLY.has(key))).map(
      (key) => [`Report ${key}`, [`/reports/${key}?from=${ago(30)}&to=${today}`]],
    ),
  );

const times = new Map();
const note = (name, ms) => times.set(name, [...(times.get(name) ?? []), ms]);
const failed = new Map();
// The web asks only for what a role may see: a call this person was refused once is not made again.
async function open(who, name, calls) {
  const asked = [...new Set([...SHELL, ...calls])].filter(
    (path) => !who.refused.has(path.split('?')[0]),
  );
  const at = performance.now();
  await Promise.all(
    asked.map(async (path) => {
      const from = performance.now();
      try {
        await who.call(path);
      } catch (error) {
        if (error.message.startsWith('403 ')) who.refused.add(path.split('?')[0]);
        else
          failed.set(
            error.message.slice(0, 200),
            (failed.get(error.message.slice(0, 200)) ?? 0) + 1,
          );
      }
      note(`  ${path.split('?')[0].replace(/[0-9a-f-]{36}/, ':id')}`, performance.now() - from);
    }),
  );
  note(name, performance.now() - at);
}
function table() {
  const at = (list, share) =>
    Math.round(list[Math.min(list.length - 1, Math.ceil(list.length * share) - 1)]);
  const rows = [...times].map(([name, list]) => [name, list.sort((a, b) => a - b)]);
  console.log(
    '| What | Times | Middle, ms | 95th, ms | Slowest, ms |\n| --- | --- | --- | --- | --- |',
  );
  for (const endpoints of [false, true])
    for (const [name, list] of rows
      .filter(([name]) => name.startsWith('  ') === endpoints)
      .sort((a, b) => at(b[1], 0.95) - at(a[1], 0.95)))
      if (!endpoints || at(list, 0.95) >= 100)
        console.log(
          `| ${name.trim()} | ${list.length} | ${at(list, 0.5)} | ${at(list, 0.95)} | ${at(list, 1)} |`,
        );
  for (const [message, count] of failed) console.log(`FAILED ${count} times: ${message}`);
}

/** apps/web/lib/live-refresh.ts, and the part of Home that it loads again. */
const LEAST_MS = 30_000;
const SPREAD_MS = 10_000;
function dashboard(who, until) {
  const seen = { loads: 0, slowest: 0, told: 0 };
  let last = Date.now();
  let asked = null;
  const load = async () => {
    const from = asked;
    asked = null;
    last = Date.now();
    if (last > until) return;
    const at = performance.now();
    await Promise.all(
      [
        '/shifts/approvals',
        '/devices',
        '/settings',
        ...pages(who, who.stations[0]).Home.slice(1),
      ].map((path) =>
        who.call(path).catch((error) => {
          if (!error.message.startsWith('403 ')) failed.set(error.message.slice(0, 200), 1);
        }),
      ),
    );
    note('An open dashboard, loaded again', performance.now() - at);
    seen.loads += 1;
    seen.slowest = Math.max(seen.slowest, Date.now() - from);
  };
  const socket = new WebSocket(`${API.replace(/^http/, 'ws')}/live`, {
    headers: { origin: ORIGIN, cookie: who.cookie() },
  });
  socket.on('message', (data) => {
    if (data.toString() !== 'changed') return;
    seen.told += 1;
    if (asked !== null) return;
    asked = Date.now();
    setTimeout(load, Math.max(last + LEAST_MS - Date.now(), 0) + Math.random() * SPREAD_MS);
  });
  return { seen, close: () => socket.terminate() };
}

if (mode === 'people' || mode === 'open') {
  const everyone = [];
  for (let n = 0; n < 4; n += 1) everyone.push(await person('owner.year@example.com'));
  for (let n = 0; n < 3; n += 1) everyone.push(await person('accountant.year@example.com'));
  for (let n = 1; n <= 13; n += 1) everyone.push(await person(`manager${n}.year@example.com`));
  const until = Date.now() + Number(seconds) * 1000;
  const dashboards = mode === 'open' ? everyone.map((who) => dashboard(who, until)) : [];
  // Any request that is no GET tells the dashboards; this one only signs a link.
  const records = dashboards.length
    ? setInterval(
        () => void everyone[0].call('/settings/logo-upload', { contentType: 'image/png' }),
        2_000,
      )
    : undefined;
  await Promise.all(
    everyone.map(async (who, n) => {
      await new Promise((done) => setTimeout(done, n * 100));
      for (let turn = n; Date.now() < until; turn += 1) {
        const all = Object.entries(pages(who, who.stations[turn % who.stations.length]));
        // Everybody starts at Home, and comes back to it.
        const [name, calls] = turn === n ? all[0] : all[(turn * 7 + n) % all.length];
        await open(who, name, calls);
        await new Promise((done) => setTimeout(done, 1000 + ((turn * 997 + n * 331) % 2000)));
      }
    }),
  );
  clearInterval(records);
  for (const { close } of dashboards) close();
  if (dashboards.length) {
    const all = dashboards.map(({ seen }) => seen);
    const most = (of) => Math.max(...all.map(of));
    console.log(
      `20 open dashboards: told up to ${most(({ told }) => told)} times, loaded again up to ${most(({ loads }) => loads)} times; the oldest record waited ${Math.round(most(({ slowest }) => slowest) / 1000)} s to show.`,
    );
  }
} else {
  const who = await person('owner.year@example.com');
  for (const [name, calls] of Object.entries(
    mode === 'reports' ? reports(who) : pages(who, who.stations[3]),
  ))
    for (let turn = 0; turn < (mode === 'reports' ? 1 : 3); turn += 1) await open(who, name, calls);
}
table();
