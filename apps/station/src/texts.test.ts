const { execFileSync } = jest.requireActual<{
  execFileSync(file: string, args: string[], options: { encoding: 'utf8' }): string;
}>('node:child_process');

// NFR-17: the lint rule that keeps texts in src/i18n/en.ts finds the kinds of text the app once had in its code.
const lint = (code: string): number => {
  const script = `
    import { ESLint } from 'eslint';
    const [result] = await new ESLint().lintText(
      ${JSON.stringify(code)}, { filePath: 'src/screens/Example.tsx' });
    const found = result.messages.filter((m) => m.ruleId === 'no-restricted-syntax');
    process.stdout.write(String(new Set(found.map((m) => m.line)).size));`;
  return Number(
    execFileSync('node', ['--input-type=module', '-e', script], {
      encoding: 'utf8',
    }),
  );
};

it('NFR-17 a text written in the code is a lint error, and one from en.ts is not', () => {
  expect(
    lint(
      [
        "export const a = 'Nothing was saved. Try again.';",
        'export const b = (n: number) => `You have ${n} changes`;',
        'export const c = <Text>Hello</Text>;',
        'export const d = <Button title="Save" />;',
      ].join('\n'),
    ),
  ).toBe(4);
  expect(
    lint(
      [
        "export const a = t('common.notSaved');",
        "export const b = 'SELECT id FROM shifts';",
        "console.warn('Photos were not sent', a);",
        'export const d = <Button title={a} />;',
      ].join('\n'),
    ),
  ).toBe(0);
}, 60_000);
