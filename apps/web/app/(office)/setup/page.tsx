'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { SETUP_STEPS, type SetupStepKey } from '@dip-ledger/domain';
import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { PageHead } from '../../../components/PageHead';
import { SampleCard } from '../../../components/sample';
import { SETUP_GUIDE, stepHref, StepList, StepStatus } from '../../../components/setup-checklist';
import { StepBody } from '../../../components/setup-steps';
import { Card, LoadError, Loading } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';
import { can } from '../../../lib/session';

/** ONB-03: the setup wizard. Each step saves by itself, so it can be left and taken up again anywhere. */
export default function SetupPage() {
  const { me } = useOffice();
  if (!can(me, 'company.settings.manage'))
    return (
      <>
        <PageHead title="Set up your business" />
        <Card>
          <p>Only the owner sets the business up.</p>
        </Card>
      </>
    );
  return (
    <Suspense fallback={<PageHead title="Set up your business" />}>
      <Wizard />
    </Suspense>
  );
}

function Wizard() {
  const asked = useSearchParams().get('step');
  const { data, act, message, loadFailed, reload, refresh } = useData(api.setupProgress);
  const [began, setBegan] = useState<SetupStepKey | null>(null);
  if (!data)
    return (
      <>
        <PageHead title="Set up your business" />
        <Card>
          {loadFailed ? (
            <LoadError onRetry={reload}>{message?.text ?? 'The setup did not load.'}</LoadError>
          ) : (
            <Loading lines={6} label="Loading the setup" />
          )}
        </Card>
      </>
    );
  // Without a step in the address: the first one still to do when the page opened. It stays there after a
  // save, so the person sees that it worked and goes on when they choose to.
  const step =
    data.steps.find((one) => one.key === (asked ?? began)) ??
    data.steps.find((one) => !one.done && !one.dismissed) ??
    data.steps[0]!;
  if (!asked && !began) setBegan(step.key);
  const at = SETUP_STEPS.indexOf(step.key);
  const next = SETUP_STEPS[at + 1];
  const { title, guide } = SETUP_GUIDE[step.key];
  return (
    <>
      <PageHead
        title="Set up your business"
        sub="Every step saves by itself. Leave any time and carry on later."
        actions={
          <Link className="btn alt" href="/">
            Go to Home
          </Link>
        }
      />
      <Outcome message={message} />
      <div className="setup-wizard">
        <Card title="Steps">
          <StepList steps={data.steps} current={step.key} />
        </Card>
        <div className="cards setup-body">
          <Card
            title={
              <>
                {at + 1}. {title} <StepStatus step={step} />
              </>
            }
          >
            {guide.map((text) => (
              <p key={text}>{text}</p>
            ))}
            {step.videoUrl ? (
              <p>
                <a href={step.videoUrl} target="_blank" rel="noreferrer">
                  Watch the video for this step
                </a>
              </p>
            ) : null}
            <div className="form-row">
              {next ? (
                <Link className={step.done ? 'btn' : 'btn alt'} href={stepHref(next)}>
                  Next: {SETUP_GUIDE[next].title}
                </Link>
              ) : null}
              {step.done ? null : (
                <button
                  type="button"
                  className="btn alt"
                  onClick={() =>
                    void act(
                      () => api.dismissSetupStep(step.key, !step.dismissed),
                      step.dismissed ? 'Back on the checklist.' : 'Step put away.',
                    )
                  }
                >
                  {step.dismissed ? 'Put back on the checklist' : 'Put this step away'}
                </button>
              )}
            </div>
          </Card>
          <StepBody key={step.key} step={step.key} onSaved={() => void refresh()} />
        </div>
      </div>
      <SampleCard />
    </>
  );
}
