import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import ErrorPage from '../app/error';
import NotFound from '../app/not-found';

const read = (...path: string[]) => readFileSync(join(__dirname, '..', 'app', ...path), 'utf8');

it('PLT-03 W142 W143 sign in offers a password or an emailed code through the shared switch, in one card', () => {
  const source = read('sign-in', 'page.tsx');
  expect(source).toContain('<div className="card auth-card">');
  expect(source).toContain('<Switch');
  expect(source).toContain("{ value: 'password', label: 'Password' }");
  expect(source).toContain("{ value: 'code', label: 'Email me a code' }");
  expect(source).toContain('className="setup-form"');
  expect(source).not.toContain('role="tab"');
});

it('PLT-04 W144 accepting an invitation sits in the same card, before and after joining', () => {
  const source = read('invitations', 'accept', 'page.tsx');
  expect(source.match(/<div className="card auth-card">/g)).toHaveLength(2);
  expect(source).toContain('className="setup-form"');
});

it('NFR-16 W145 W146 the error page and page not found are cards with real buttons', () => {
  const failed = renderToStaticMarkup(<ErrorPage error={new Error('x')} reset={() => undefined} />);
  expect(failed).toContain('class="card auth-card"');
  expect(failed).toContain('class="btn">Try again</button>');
  expect(failed).toMatch(/class="btn alt" href="\/">Back to the start</);
  const missing = renderToStaticMarkup(<NotFound />);
  expect(missing).toContain('class="card auth-card"');
  expect(missing).toMatch(/class="btn" href="\/">Back to the start</);
});
