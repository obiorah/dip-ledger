'use client';

import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { PageHead } from '../../../components/PageHead';
import {
  choicesFor,
  PreferenceBlocks,
  PreferenceTable,
  PushSwitch,
} from '../../../components/settings';
import { Outcome, useData } from '../../../components/useData';
import { roleText } from '../../../lib/session';

/**
 * NOT-02, NOT-07: the person's own settings, for everyone signed in, so it needs no permission.
 * For now one card, How to tell me; choicesFor still limits it to what this person can be told about.
 */
export default function SettingsPage() {
  const { me, push, turnPush } = useOffice();
  const { data: preferences, act, message } = useData(api.notificationPreferences);
  const choose = (type: string, channel: string, enabled: boolean) =>
    void act(
      () => api.chooseNotification({ type, channel, enabled }),
      'Saved. It applies from the next notification.',
    );
  const shown = preferences ? choicesFor(me, preferences) : null;
  return (
    <>
      <PageHead title="Settings" sub={[me.user?.name, roleText(me)].filter(Boolean).join(', ')} />
      <Outcome message={message} />
      <section
        className="card settings-card"
        id="how-to-tell-me"
        aria-labelledby="how-to-tell-me-title"
      >
        <h2 id="how-to-tell-me-title">How to tell me</h2>
        <p className="muted">These are your own choices. Nobody else’s notifications change.</p>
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
        ) : message ? null : (
          <p className="muted">Loading…</p>
        )}
      </section>
    </>
  );
}
