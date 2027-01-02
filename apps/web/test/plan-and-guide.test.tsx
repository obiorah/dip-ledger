// BIL-08, ONB-04: two parts that show only what they have loaded. Markup is drawn once here, without a browser,
// so what they would load is given to them.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { SETUP_STEPS } from '@dip-ledger/domain';
import { PlanHint } from '../components/plan-hint';
import SetupPage from '../app/(office)/setup/page';

const given = vi.hoisted(() => ({ hint: null as unknown, setup: null as unknown }));

vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>();
  // PlanHint's only state is what it loaded.
  return { ...react, useState: (first: unknown) => react.useState(given.hint ?? first) };
});
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('step=tanks') }));
vi.mock('../components/BackOffice', () => ({
  useOffice: () => ({ me: { permissions: { 'company.settings.manage': 'all' } } }),
}));
vi.mock('../components/setup-steps', () => ({ StepBody: () => null }));
vi.mock('../components/sample', () => ({ SampleCard: () => null }));
vi.mock('../components/useData', () => ({
  Outcome: () => null,
  useData: () => ({ data: given.setup, message: null, loadFailed: false }),
}));

it('BIL-08 at a limit or a missing feature it says what the plan includes and where to change it', () => {
  const plan = {
    plan: { key: 'starter', name: 'Starter', version: 1 },
    status: 'active',
    features: { 'forecourt.shifts': true, 'mart.pos': false },
    limits: { stations: null, users: '30', devices: '6' },
  };
  const hint = (code: string | undefined, owner: boolean) => {
    given.hint = { plan, owner };
    try {
      return renderToStaticMarkup(<PlanHint code={code} />);
    } finally {
      given.hint = null;
    }
  };
  for (const code of ['PLAN_LIMIT_REACHED', 'FEATURE_NOT_IN_PLAN']) {
    expect(hint(code, true)).toContain(
      'Your Starter plan includes Fuel shifts, unlimited stations, 30 users',
    );
    expect(hint(code, true)).toContain('<a href="/billing">See the plans</a>');
    expect(hint(code, false)).toContain('Ask the owner to change the plan.');
    expect(hint(code, false)).not.toContain('href');
  }
  expect(hint('PERMISSION_DENIED', true)).toBe('');
  expect(hint(undefined, true)).toBe('');
});

it('ONB-04 a step shows its guide, and links to its video once there is one', () => {
  const page = (videoUrl: string | null) => {
    const step = { done: false, dismissed: false, missing: 'To do' };
    given.setup = { open: true, steps: SETUP_STEPS.map((key) => ({ ...step, key, videoUrl })) };
    return renderToStaticMarkup(<SetupPage />);
  };
  expect(page('https://v.example/tanks')).toContain('Add each underground tank');
  expect(page('https://v.example/tanks')).toMatch(
    /<a href="https:\/\/v\.example\/tanks"[^>]*>Watch the video for this step<\/a>/,
  );
  expect(page(null)).not.toContain('Watch the video');
});
