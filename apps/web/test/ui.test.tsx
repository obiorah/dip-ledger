import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  Card,
  Chip,
  DataTable,
  Empty,
  Loading,
  LoadError,
  Panel,
  Switch,
  Toast,
  type Column,
} from '../components/ui';
import { Outcome } from '../components/useData';
import { formatLagos } from '../lib/time';

const nothing = () => undefined;

interface Shift {
  id: string;
  who: string;
  pump: string;
  sales: string;
}

const columns: Column<Shift>[] = [
  { label: 'Attendant', cell: (s) => s.who, title: true },
  { label: 'Pump', cell: (s) => s.pump },
  { label: 'Sales', cell: (s) => s.sales, figure: true },
];

const shifts: Shift[] = [
  { id: 's-1', who: 'Musa Bello', pump: 'Pump 1', sales: '₦95,000.00' },
  { id: 's-2', who: 'Ada Eze', pump: 'Pump 2', sales: '₦40,500.00' },
];

function table(extra: Partial<Parameters<typeof DataTable<Shift>>[0]> = {}) {
  return renderToStaticMarkup(
    <DataTable
      columns={columns}
      rows={shifts}
      rowKey={(s) => s.id}
      empty="Shifts appear here once they close."
      caption="Shifts"
      {...extra}
    />,
  );
}

describe('shared table', () => {
  it('NFR-18 is a table on a desk and stacked rows on a phone, with every column as a line', () => {
    const html = table();
    expect(html).toContain('<div class="desk"><table class="t">');
    expect(html).toContain('<th scope="col" class="r">Sales</th>');
    expect(html).toContain('<td class="r num">₦95,000.00</td>');
    expect(html).toContain('<ul class="mob stack-rows" aria-label="Shifts">');
    // Each stacked row: the title line, then every other column with its label. None is left out.
    const rows = html.split('<li class="stack-row">').slice(1);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('<div class="stack-row-title">Musa Bello</div>');
    expect(rows[0]).toContain('<dt class="muted">Pump</dt><dd>Pump 1</dd>');
    expect(rows[0]).toContain('<dt class="muted">Sales</dt><dd class="num">₦95,000.00</dd>');
  });

  it('NFR-18 stacks a totals row too, under an ink rule', () => {
    const html = table({ footer: ['Total', '', '₦135,500.00'] });
    expect(html).toContain('<tfoot><tr><td>Total</td><td></td><td class="r num">₦135,500.00</td>');
    expect(html).toContain(
      '<li class="stack-row stack-row-sum"><div class="stack-row-title">Total</div><dl>',
    );
    expect(html).not.toContain('<dt class="muted">Attendant</dt><dd>Total</dd>');
    expect(html).toContain('<dt class="muted">Sales</dt><dd class="num">₦135,500.00</dd>');
  });

  it('NFR-25 an empty table is one sentence inside the card, not an empty grid', () => {
    const html = table({ rows: [] });
    expect(html).toBe('<p class="muted empty">Shifts appear here once they close.</p>');
  });

  it('NFR-18 tables print as tables whatever the paper width, without buttons or messages', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    expect(print).toMatch(/\.desk \{\s*display: block;/);
    expect(print).toMatch(/\.mob \{\s*display: none;/);
    for (const hidden of ['.page-head', '.toast', '.note-error', '.btn', 'dialog', '.side']) {
      expect(print.slice(0, print.indexOf('display: none'))).toContain(hidden);
    }
  });

  it('SHF-15 NFR-18 an entry form is never printed, even one laid out as a row (form.row)', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    const start = print.indexOf('  form {');
    expect(start).toBeGreaterThan(0);
    const hide = print.slice(start, print.indexOf('}', start));
    // A class (`.row { display: flex }`) outranks `form`; only !important keeps the form off paper.
    expect(hide).toContain('display: none !important;');
  });

  it('SHF-15 each printed shift starts a page of its own, on white paper to the foot of the page', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    const print = css.slice(css.indexOf('@media print'));
    // The first report too, after the station's card terminals: a long one cannot leave a near-blank page.
    expect(print).toMatch(/\.report-day ~ \.report \{\s*break-before: page;/);
    expect(print).toMatch(/:root,\s*body \{\s*background: var\(--dl-surface\);/);
  });

  it('NFR-18 the stacked row has class names of its own, apart from the old form row (.row)', () => {
    const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8');
    const rules = [...css.matchAll(/(^|\})\s*([^{}@]+)\{/g)].map((m) => m[2]!.trim());
    const withRow = rules.filter((selector) => /(^|[\s,>+~])\.rows?(?![\w-])/.test(selector));
    // The only rule for `.row` is the old one: a form laid out in a line, next to `.filters`.
    expect(withRow).toEqual(['.row,\n.filters']);
    const html = renderToStaticMarkup(
      <DataTable
        columns={[{ label: 'Name', cell: (r: { n: string }) => r.n, title: true }]}
        rows={[{ n: 'Musa' }]}
        rowKey={(r) => r.n}
        empty="None."
        footer={['Total']}
      />,
    );
    const tokens = [...html.matchAll(/class="([^"]*)"/g)].flatMap((m) => m[1]!.split(' '));
    expect(tokens).toContain('stack-row');
    expect(tokens).not.toContain('row');
    expect(tokens).not.toContain('rows');
  });
});

describe('shared parts', () => {
  it('NFR-25 a card has its title as the section name, a quiet line under it and its actions', () => {
    const html = renderToStaticMarkup(
      <Card title="Shifts" sub="Today" actions={<button type="button">Export</button>}>
        <p>Body</p>
      </Card>,
    );
    expect(html).toMatch(
      /^<section class="card" aria-labelledby="([^"]+)"><div class="head card-head">/,
    );
    expect(html).toMatch(/<h2 id="([^"]+)">Shifts<\/h2><p class="muted">Today<\/p>/);
    expect(html).toContain('<div class="actions"><button type="button">Export</button></div>');
  });

  it('NFR-25 a chip names its state in words, in its tone', () => {
    expect(renderToStaticMarkup(<Chip tone="wait">Waiting for you</Chip>)).toBe(
      '<span class="chip wait">Waiting for you</span>',
    );
    for (const tone of ['closed', 'open', 'back', 'stale'] as const) {
      expect(renderToStaticMarkup(<Chip tone={tone}>x</Chip>)).toContain(`class="chip ${tone}"`);
    }
  });

  it('NFR-25 a switch is a labelled group of buttons, the chosen one pressed', () => {
    const html = renderToStaticMarkup(
      <Switch
        label="Show"
        value="litres"
        onChange={nothing}
        options={[
          { value: 'value', label: 'Value' },
          { value: 'litres', label: 'Litres' },
        ]}
      />,
    );
    expect(html).toBe(
      '<div class="seg" role="group" aria-label="Show">' +
        '<button type="button" aria-pressed="false">Value</button>' +
        '<button type="button" aria-pressed="true">Litres</button></div>',
    );
  });

  it('NFR-18 a closed panel adds nothing to the page; an open one is named and has Close', () => {
    const closed = renderToStaticMarkup(
      <Panel open={false} onClose={nothing} title="Shift details">
        <p>Inside</p>
      </Panel>,
    );
    expect(closed).toBe('<dialog class="sheet right" aria-label="Shift details"></dialog>');
    const open = renderToStaticMarkup(
      <Panel open onClose={nothing} title="Shift details" sub="Ikeja, 2:14 pm">
        <p>Inside</p>
      </Panel>,
    );
    expect(open).toContain(
      '<div class="side-panel"><div class="side-panel-head"><div><h2>Shift details</h2>',
    );
    expect(open).toContain('<p class="muted">Ikeja, 2:14 pm</p>');
    expect(open).toContain('<button type="button" class="x" aria-label="Close">');
    expect(open).toContain('<p>Inside</p>');
  });

  it('NFR-25 loading shows quiet blocks and says it is loading, never a zero', () => {
    const html = renderToStaticMarkup(<Loading lines={2} label="Loading shifts" />);
    expect(html).toBe(
      '<div class="loading" role="status" aria-label="Loading shifts">' +
        '<span class="block" aria-hidden="true"></span><span class="block" aria-hidden="true"></span></div>',
    );
    expect(html).not.toMatch(/\d/);
  });

  it('NFR-25 a card that failed says so in one sentence with Try again, and shows no figure', () => {
    const html = renderToStaticMarkup(
      <LoadError onRetry={nothing}>Today’s sales did not load.</LoadError>,
    );
    expect(html).toBe(
      '<div class="load-error" role="alert"><p>Today’s sales did not load.</p>' +
        '<button type="button" class="btn alt">Try again</button></div>',
    );
    expect(renderToStaticMarkup(<Empty>No shift has closed today.</Empty>)).toBe(
      '<p class="muted empty">No shift has closed today.</p>',
    );
  });
});

describe('results of an action', () => {
  it('NFR-25 a success is a message at the foot of the screen that is not printed', () => {
    expect(renderToStaticMarkup(<Toast>Saved.</Toast>)).toBe(
      '<div role="status" class="toast no-print">Saved.</div>',
    );
    expect(
      renderToStaticMarkup(
        <Outcome message={{ kind: 'ok', text: 'Saved.', problems: [], seq: 1 }} />,
      ),
    ).toBe('<div role="status" class="toast no-print">Saved.</div>');
  });

  it('SET-03 NFR-25 an error stays beside the form with its table of problems', () => {
    const html = renderToStaticMarkup(
      <Outcome
        message={{
          kind: 'error',
          text: 'The file has 1 problem.',
          problems: [{ row: 3, column: 'price', message: 'Not a price' }],
          seq: 2,
        }}
      />,
    );
    expect(html).toContain('<div role="alert" class="note-error"><p>The file has 1 problem.</p>');
    expect(html).toContain('<table class="t problems">');
    expect(html).toContain('<td>3</td><td>price</td><td>Not a price</td>');
  });
});

describe('times', () => {
  it('BR-NUM shows times in Lagos as "2:14 pm"', () => {
    expect(formatLagos('2026-12-16T13:05:00Z')).toBe('16 Dec 2026, 2:05 pm');
    expect(formatLagos('2026-12-16T11:00:00Z')).toBe('16 Dec 2026, 12:00 pm');
    expect(formatLagos('2026-12-16T23:30:00Z')).toBe('17 Dec 2026, 12:30 am');
    expect(formatLagos('2026-12-16T08:00:00Z')).toBe('16 Dec 2026, 9:00 am');
    expect(formatLagos(null)).toBe('');
  });
});
