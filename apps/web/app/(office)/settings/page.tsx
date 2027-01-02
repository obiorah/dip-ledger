'use client';

import { api } from '../../../components/api-client';
import { AllRecordsCard } from '../../../components/all-records';
import { useOffice } from '../../../components/BackOffice';
import { BusinessDetails } from '../../../components/BusinessForm';
import { DaySettings } from '../../../components/DaySettings';
import { DailySummaryCard } from '../../../components/daily-summary';
import { MyNumbers } from '../../../components/numbers';
import { PageHead } from '../../../components/PageHead';
import {
  choicesFor,
  PreferenceBlocks,
  PreferenceTable,
  PushSwitch,
} from '../../../components/settings';
import { StockRecordLayoutCard } from '../../../components/stock-record-layout';
import { SampleCard } from '../../../components/sample';
import { SupportAccessCard } from '../../../components/support';
import { Card, Loading, LoadError } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';
import { activeSample, can, roleText } from '../../../lib/session';

/**
 * NOT-02, NOT-07: the person's own settings, for everyone signed in, so it needs no permission.
 * How to tell me: choicesFor limits it to what this person can be told about.
 */
export default function SettingsPage() {
  const { me, push, turnPush } = useOffice();
  const {
    data: preferences,
    act,
    message,
    loadFailed,
    reload,
  } = useData(api.notificationPreferences);
  const choose = (type: string, channel: string, enabled: boolean) =>
    void act(
      () => api.chooseNotification({ type, channel, enabled }),
      'Saved. It applies from the next notification.',
    );
  const shown = preferences ? choicesFor(me, preferences) : null;
  return (
    <>
      <PageHead title="Settings" sub={[me.user?.name, roleText(me)].filter(Boolean).join(', ')} />
      {loadFailed ? null : <Outcome message={message} />}
      <Card
        className="settings-card"
        id="how-to-tell-me"
        title="How to tell me"
        sub="These are your own choices. Nobody else’s notifications change."
      >
        <PushSwitch
          state={push}
          onTurn={(on) =>
            void act(
              () => turnPush(on),
              on
                ? 'Push messages are on in this browser.'
                : 'Push messages are off in this browser.',
            )
          }
        />
        {shown ? (
          <>
            <div className="desk">
              <PreferenceTable preferences={shown} onChoose={choose} />
            </div>
            <div className="mob">
              <PreferenceBlocks preferences={shown} onChoose={choose} />
            </div>
          </>
        ) : loadFailed ? (
          <LoadError onRetry={reload}>Your notification choices did not load.</LoadError>
        ) : (
          <Loading lines={6} label="Loading your notification choices" />
        )}
      </Card>
      {me.support || activeSample(me) ? null : <MyNumbers />}
      {can(me, 'company.settings.manage') ? <DailySummaryCard /> : null}
      {can(me, 'company.settings.manage') ? <BusinessDetails /> : null}
      {can(me, 'company.settings.manage') ? <DaySettings /> : null}
      {can(me, 'company.settings.manage') ? <StockRecordLayoutCard /> : null}
      {can(me, 'company.settings.manage') && !me.support && !activeSample(me) ? (
        <SupportAccessCard />
      ) : null}
      {can(me, 'company.settings.manage') && !me.support ? <AllRecordsCard /> : null}
      <SampleCard />
    </>
  );
}
