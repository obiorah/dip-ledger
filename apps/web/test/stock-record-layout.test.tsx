import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { StockRecordLayoutSettings } from '@dip-ledger/contracts';
import { stockRecordLayout } from '@dip-ledger/domain';
import { LayoutForm, moved } from '../components/stock-record-layout';

describe('RPT-10 the columns of the NMDPRA records', () => {
  it('RPT-10 moves a column up and down', () => {
    expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moved(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
  });

  it('RPT-10 shows every column with its name, and saves only when one is shown', () => {
    const layout = stockRecordLayout(null) as StockRecordLayoutSettings;
    const draw = (shown: StockRecordLayoutSettings) =>
      renderToStaticMarkup(<LayoutForm layout={shown} onSave={() => undefined} />);
    const html = draw(layout);
    for (const { label } of [...layout.daily, ...layout.monthly])
      expect(html).toContain(`value="${label}"`);
    expect(html).not.toContain('Show at least one column');
    const none = { ...layout, daily: layout.daily.map((each) => ({ ...each, shown: false })) };
    expect(draw(none)).toContain('Show at least one column');
  });
});
