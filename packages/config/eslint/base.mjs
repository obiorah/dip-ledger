import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import tseslint from 'typescript-eslint';

/** Shared flat config. Spread it, then add framework rules per app. */
export default tseslint.config(
  { ignores: ['dist/**', '.next/**', '.expo/**', 'coverage/**', 'next-env.d.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
);
