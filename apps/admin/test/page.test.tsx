import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import Page from '../app/page';

it('says hello', () => {
  expect(renderToStaticMarkup(<Page />)).toBe('<h1>Hello from Dip Ledger admin</h1>');
});
