'use client';

import Link from 'next/link';
import type { SetupProgress, SetupStepKey } from '@dip-ledger/domain';
import { activeSample, can } from '../lib/session';
import { api } from './api-client';
import { useOffice } from './BackOffice';
import { Card, Chip } from './ui';
import { useData } from './useData';

type Step = SetupProgress['steps'][number];

/** ONB-03, ONB-04: each step's name and its short guide. */
export const SETUP_GUIDE: Record<SetupStepKey, { title: string; guide: readonly string[] }> = {
  business: {
    title: 'Business details',
    guide: [
      'The RC number is on your CAC certificate, and the TIN on your tax certificate.',
      'The name, address and logo go on receipts, invoices and reports.',
    ],
  },
  stations: {
    title: 'Stations',
    guide: [
      'Add every station you run. The short code, such as IKJ, goes on its receipts and reports.',
      'Choose how the station records sales: each sale as it happens, or totals at the end of a shift.',
    ],
  },
  tanks: {
    title: 'Tanks and dip charts',
    guide: [
      'Add each underground tank with its product and capacity.',
      'The dip chart turns a dip in millimetres into litres. Copy it from the tank’s calibration certificate: two columns, dip and litres, in a CSV file or typed.',
    ],
  },
  pumps: {
    title: 'Pumps and nozzles',
    guide: [
      'Add each pump, and for every nozzle the tank it draws from.',
      'The starting meter is the number on the nozzle’s totaliser now. It is set once, so read it carefully.',
    ],
  },
  prices: {
    title: 'Fuel products and prices',
    guide: [
      'Petrol, diesel, kerosene and gas are there already. Add a product only if you sell another.',
      'Set a price for the whole company first. A station that sells at another price gets its own.',
    ],
  },
  catalogue: {
    title: 'Mart items (optional)',
    guide: [
      'Download the template, fill in one row per item, then check the file. Nothing is made until you confirm.',
      'No shop at your stations? Put this step away.',
    ],
  },
  staff: {
    title: 'Staff',
    guide: [
      'Managers and accountants get an email and use this back office.',
      'Attendants and cashiers get a code for the station app, where they choose a PIN.',
    ],
  },
  devices: {
    title: 'Station phones',
    guide: [
      'Install the Dip Ledger app on the phone that stays at the station, then scan the code shown here.',
      'Each code works once and for one phone.',
    ],
  },
  first_shift: {
    title: 'First shift',
    guide: [
      'On the station phone, an attendant signs in with their PIN and opens a shift with the meter readings.',
      'At the end they enter the closing meters and the money they have. The manager accepts any difference.',
      'Dip each tank before the first shift, so that the first day’s stock is right.',
    ],
  },
};

export const stepHref = (key: SetupStepKey) => `/setup?step=${key}`;

export function StepStatus({ step }: { step: Step }) {
  if (step.done) return <Chip tone="closed">Done</Chip>;
  if (step.dismissed) return <Chip tone="plain">Put away</Chip>;
  return <Chip tone="wait">To do</Chip>;
}

/** The steps as a list, each a link to its place in the wizard. */
export function StepList({ steps, current }: { steps: readonly Step[]; current?: SetupStepKey }) {
  return (
    <ol className="setup-steps">
      {steps.map((step) => (
        <li key={step.key}>
          <Link href={stepHref(step.key)} aria-current={step.key === current ? 'step' : undefined}>
            {SETUP_GUIDE[step.key].title}
          </Link>
          <StepStatus step={step} />
          {step.missing && !step.dismissed ? (
            <span className="muted sm">{step.missing}</span>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** ONB-04: the checklist itself, or nothing once every step is done or put away. */
export function ChecklistCard({ progress }: { progress: SetupProgress | null }) {
  if (!progress?.open) return null;
  const left = progress.steps.filter((step) => !step.done && !step.dismissed);
  return (
    <Card
      title="Set up your business"
      sub={`${progress.steps.length - left.length} of ${progress.steps.length} steps done. Come back to any step when it suits you.`}
      actions={
        <Link className="btn" href={stepHref(left[0]!.key)}>
          Continue
        </Link>
      }
    >
      <StepList steps={progress.steps} />
    </Card>
  );
}

/** ONB-04: on Home, for whoever may set the business up. It says nothing when it cannot load. */
export function SetupChecklist() {
  const { me } = useOffice();
  // ONB-05: sample data is set up already.
  return can(me, 'company.settings.manage') && !activeSample(me) ? <LoadedChecklist /> : null;
}

function LoadedChecklist() {
  const { data } = useData(api.setupProgress);
  return <ChecklistCard progress={data} />;
}
