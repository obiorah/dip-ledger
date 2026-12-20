'use client';

import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { ApprovalList, LimitsForm, limitsOf } from '../../../components/shifts';
import { Outcome, useData } from '../../../components/useData';
import { can } from '../../../lib/session';

const load = async () => {
  const [approvals, settings] = await Promise.all([api.shiftApprovals(), api.settings()]);
  return { approvals, settings };
};

/** SHF-11, SHF-12, BR-SHF-08: closed shifts whose cash difference someone must accept, and the limits. */
export default function ShiftsPage() {
  const { me } = useOffice();
  const { data, act, message } = useData(load);
  return (
    <>
      <h1>Shifts</h1>
      <h2>Waiting for approval</h2>
      <Outcome message={message} />
      {data ? (
        <>
          <ApprovalList
            approvals={data.approvals}
            onDecide={(declarationId, decision, comment) =>
              void act(
                () => api.decideVariance(declarationId, { decision, comment }),
                decision === 'approve'
                  ? 'Approved. The shift is closed.'
                  : 'Sent back. The manager counts the cash again on the station app.',
              )
            }
          />
          {can(me, 'company.settings.manage') ? (
            <LimitsForm
              limits={data.settings}
              onSave={(first, second) =>
                void act(
                  async () => api.updateSettings(limitsOf(first, second)),
                  'Limits saved. Devices use them after their next sync.',
                )
              }
            />
          ) : null}
        </>
      ) : message ? null : (
        <p>Loading…</p>
      )}
    </>
  );
}
