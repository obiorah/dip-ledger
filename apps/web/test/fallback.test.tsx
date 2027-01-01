import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import ErrorPage from '../app/error';
import NotFound from '../app/not-found';

it('NFR-16 a missing page carries the logo, says so plainly and links back to the start', () => {
  const html = renderToStaticMarkup(<NotFound />);
  expect(html).toContain('/brand/dipledger-logo.svg');
  expect(html).toContain('<h1>Page not found</h1>');
  expect(html).toContain('href="/"');
});

it('NFR-16 a failed page offers a retry and a way back, and never shows the error itself', () => {
  const html = renderToStaticMarkup(<ErrorPage error={new Error('x')} reset={() => undefined} />);
  expect(html).toContain('/brand/dipledger-logo.svg');
  expect(html).toContain('<h1>Something went wrong</h1>');
  expect(html).toContain('Try again');
  expect(html).toContain('href="/"');
  expect(html).not.toMatch(/stack|digest|Error:/i);
});
