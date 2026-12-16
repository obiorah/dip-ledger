import { expect, it } from 'vitest';
import { hello } from './index.js';

it('greets with the app name', () => {
  expect(hello('api')).toBe('Hello from Dip Ledger api');
});
