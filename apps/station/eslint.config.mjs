import base from '@dip-ledger/config/eslint';

// NFR-17: every text a person reads comes from src/i18n/en.ts, so that it can be translated.
const message = 'NFR-17: put this text in src/i18n/en.ts and show it with t().';
/** Words: two letters in a row. */
const WORDS = '/[A-Za-z]{2}/';
/** A sentence: a capitalised word and another one. Code, SQL and keys do not look like that. */
const SENTENCE = "/^[^A-Za-z]*([A-Z][a-z'’]+|I|A) [A-Za-z]/";
/** What goes to the log is for a developer. */
const NOT_LOGGED = ":not(CallExpression[callee.object.name='console'] > Literal)";
const SHOWN =
  '/^(title|subtitle|label|hint|placeholder|note|notice|message|accessibilityLabel|accessibilityHint)$/';

export default [
  ...base,
  {
    files: ['App.tsx', 'src/**/*.{ts,tsx}'],
    ignores: [
      'src/**/*.test.{ts,tsx}',
      'src/testing/**',
      // The files of texts themselves.
      'src/i18n/en.ts',
      'src/**/strings.ts',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: `JSXText[value=${WORDS}]`, message },
        { selector: `JSXAttribute[name.name=${SHOWN}] > Literal[value=${WORDS}]`, message },
        { selector: `Literal[value=${SENTENCE}]${NOT_LOGGED}`, message },
        { selector: `TemplateElement[value.raw=${SENTENCE}]`, message },
      ],
    },
  },
];
