import { body, FACES, figures, heading } from './type';

// The station tsconfig has no Node types (the app never runs on Node); this test does.
declare const __dirname: string;
const fs = jest.requireActual<{ readFileSync(path: string): Uint8Array }>('node:fs');
const path = jest.requireActual<{ join(...parts: string[]): string }>('node:path');

const NAIRA = 0x20a6;

const PACKAGE: Record<string, string> = {
  PlusJakartaSans: 'plus-jakarta-sans',
  Inter: 'inter',
  IBMPlexMono: 'ibm-plex-mono',
};

function fontFile(face: string): string {
  const [family, weight] = face.split('_') as [string, string];
  return path.join(
    __dirname,
    '..',
    'node_modules',
    '@expo-google-fonts',
    PACKAGE[family]!,
    weight,
    `${face}.ttf`,
  );
}

/** The glyph index a TrueType font maps `codePoint` to through its Unicode cmap, or 0 if none. */
function glyphFor(bytes: Uint8Array, codePoint: number): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = view.getUint16(4);
  let cmap = -1;
  for (let i = 0; i < tables; i++) {
    const record = 12 + i * 16;
    const tag = String.fromCharCode(...bytes.slice(record, record + 4));
    if (tag === 'cmap') cmap = view.getUint32(record + 8);
  }
  if (cmap < 0) return 0;
  const subtables = view.getUint16(cmap + 2);
  for (let i = 0; i < subtables; i++) {
    const at = cmap + view.getUint32(cmap + 4 + i * 8 + 4);
    const format = view.getUint16(at);
    if (format === 12) {
      const groups = view.getUint32(at + 12);
      for (let g = 0; g < groups; g++) {
        const group = at + 16 + g * 12;
        const start = view.getUint32(group);
        const end = view.getUint32(group + 4);
        if (codePoint >= start && codePoint <= end) {
          return view.getUint32(group + 8) + (codePoint - start);
        }
      }
    }
    if (format === 4) {
      const segments = view.getUint16(at + 6) / 2;
      const ends = at + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const offsets = deltas + segments * 2;
      for (let s = 0; s < segments; s++) {
        const end = view.getUint16(ends + s * 2);
        const start = view.getUint16(starts + s * 2);
        if (codePoint < start || codePoint > end) continue;
        const delta = view.getInt16(deltas + s * 2);
        const rangeOffset = view.getUint16(offsets + s * 2);
        if (rangeOffset === 0) return (codePoint + delta) & 0xffff;
        const glyph = view.getUint16(offsets + s * 2 + rangeOffset + (codePoint - start) * 2);
        return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
      }
    }
  }
  return 0;
}

describe('NFR-16 station type faces', () => {
  it.each(Object.values(FACES))('NFR-16 %s has a glyph for the naira sign ₦', (face) => {
    const bytes = fs.readFileSync(fontFile(face));
    expect(glyphFor(bytes, NAIRA)).toBeGreaterThan(0);
    expect(glyphFor(bytes, '0'.codePointAt(0)!)).toBeGreaterThan(0);
  });

  it('NFR-16 sets the family per weight, never a weight on top of a family', () => {
    expect(heading()).toEqual({ fontFamily: 'PlusJakartaSans_700Bold' });
    expect(body(600)).toEqual({ fontFamily: 'Inter_600SemiBold' });
    expect(body()).toEqual({ fontFamily: 'Inter_400Regular' });
    expect(figures(600).fontFamily).toBe('IBMPlexMono_600SemiBold');
    for (const style of [heading(), heading(800), body(500), figures()]) {
      expect(style.fontWeight).toBeUndefined();
    }
  });

  it('NFR-16 every face app.json embeds is one the helpers use, and the reverse', () => {
    const config = JSON.parse(
      new TextDecoder().decode(fs.readFileSync(path.join(__dirname, '..', 'app.json'))),
    ) as { expo: { plugins: unknown[] } };
    const plugin = config.expo.plugins.find(
      (p): p is [string, { fonts: string[] }] => Array.isArray(p) && p[0] === 'expo-font',
    );
    const embedded = plugin![1].fonts.map((f) => f.split('/').pop()!.replace('.ttf', '')).sort();
    expect(embedded).toEqual(Object.values(FACES).sort());
  });
});
