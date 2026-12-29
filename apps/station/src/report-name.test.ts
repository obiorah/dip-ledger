import { enteredInShifts } from './sync/reports';
import { reportFileName } from './report-pdf';

describe('SHF-15 the shared shift report has a readable file name (P1.4 walk)', () => {
  it('SHF-15 names the file by station, trading day and worker', () => {
    expect(
      reportFileName({ tradingDay: '2026-12-28', attendantName: 'Halima Sani' }, 'Ikeja'),
    ).toBe('Shift report Ikeja 2026-12-28 Halima Sani.pdf');
  });

  it('SHF-15 leaves out characters Android refuses in a file name, and the worker when unknown', () => {
    expect(
      reportFileName(
        { tradingDay: '2026-12-28', attendantName: 'Ade "Kola" O/K' },
        'Lekki: Phase 1 | Gate?',
      ),
    ).toBe('Shift report Lekki Phase 1 Gate 2026-12-28 Ade Kola O K.pdf');
    expect(reportFileName({ tradingDay: '2026-12-28', attendantName: null }, 'Ikeja')).toBe(
      'Shift report Ikeja 2026-12-28.pdf',
    );
  });

  it('SHF-15 keeps a long name short, never ending in a dot or space', () => {
    const name = reportFileName(
      { tradingDay: '2026-12-28', attendantName: `${'A'.repeat(200)}` },
      'Ikeja.',
    );
    expect(name.length).toBeLessThanOrEqual(124);
    expect(name.endsWith('.pdf')).toBe(true);
    expect(name).not.toMatch(/[\s.]\.pdf$/);
  });
});

describe('SHF-13 BR-SHF-09 the day card when each total was entered in its shift (P1.4 walk)', () => {
  it('SHF-13 says the card totals were entered in the shifts when no day terminal exists', () => {
    expect(
      enteredInShifts(
        [],
        [
          { cardKobo: 500_000n, terminals: [{}] },
          { cardKobo: 0n, terminals: [] },
        ],
      ),
    ).toBe(true);
  });

  it('SHF-13 keeps the day check when a shift with card sales has no terminal of its own', () => {
    expect(enteredInShifts([], [{ cardKobo: 500_000n, terminals: [] }])).toBe(false);
    expect(enteredInShifts([{}], [{ cardKobo: 500_000n, terminals: [{}] }])).toBe(false);
    expect(enteredInShifts([], [])).toBe(false);
  });
});
