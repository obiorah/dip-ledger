import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AccountExists, SignUpCode, SignUpForm } from '../components/sign-up';
import { createApi } from '../lib/api';

it('ONB-01 asks for the owner, the business and its stations, and says what the trial gives', () => {
  const html = renderToStaticMarkup(
    <SignUpForm initial={null} trialDays={30} onSubmit={async () => undefined} />,
  );
  for (const label of [
    'Your name',
    'Email',
    'Phone number',
    'Password (at least 8 characters)',
    'Name of the business',
    'Number of stations',
  ])
    expect(html).toContain(label);
  expect(html).toContain('30 days, up to 3 stations');
  expect(html).toContain('href="/sign-in"');
});

it('ONB-01 NFR-08 says what the numbers are for, offers the same one for WhatsApp, and ticks nothing about offers', () => {
  const html = renderToStaticMarkup(
    <SignUpForm initial={null} trialDays={30} onSubmit={async () => undefined} />,
  );
  expect(html).toContain('We use these numbers to help you with Dip Ledger.');
  expect(html).toMatch(/checked=""[^>]*\/><span>My WhatsApp number is the same/);
  expect(html).not.toContain('WhatsApp number (optional)');
  expect(html).toMatch(/<input type="checkbox"\/><span>You may also call or WhatsApp me/);
});

it('ONB-01 asks for the 6-digit code, and can send another or go back', () => {
  const nothing = async () => undefined;
  const html = renderToStaticMarkup(
    <SignUpCode
      email="owner@example.com"
      onVerify={nothing}
      onResend={nothing}
      onBack={() => undefined}
    />,
  );
  expect(html).toContain('owner@example.com');
  expect(html).toContain('autoComplete="one-time-code"');
  expect(html).toContain('Send another code');
  expect(html).toContain('Change my details');
});

it('PLT-08 tells someone who already has an account to use their usual password', () => {
  expect(renderToStaticMarkup(<AccountExists />)).toContain('usual password');
});

it('ONB-01 sends the form, then the code', async () => {
  const fetched = vi.fn(async () => new Response('{"signUpId":"x"}', { status: 202 }));
  const api = createApi('http://api.test', fetched as unknown as typeof fetch);
  await api.resendSignUpCode('x');
  await api.verifySignUp('x', '123456');
  const calls = fetched.mock.calls as unknown as [string, RequestInit][];
  expect(calls.map(([url, init]) => [url, init.body])).toEqual([
    ['http://api.test/sign-up/resend', '{"signUpId":"x"}'],
    ['http://api.test/sign-up/verify', '{"signUpId":"x","code":"123456"}'],
  ]);
});
