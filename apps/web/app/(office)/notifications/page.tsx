'use client';

import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import {
  choicesFor,
  InboxList,
  PreferenceTable,
  PushSwitch,
} from '../../../components/notifications';
import { Outcome, useData } from '../../../components/useData';

/** NOT-01, NOT-02: the person's inbox, and how they want to be told. */
export default function NotificationsPage() {
  const { me, inbox, reloadInbox, push, turnPush } = useOffice();
  const { data: preferences, act, message } = useData(api.notificationPreferences);
  const read = async (ids: string[]) => {
    await act(() => api.readNotifications(ids), 'Marked as read.');
    await reloadInbox();
  };
  return (
    <>
      <h1>Notifications</h1>
      <Outcome message={message} />
      {inbox ? (
        <InboxList me={me} items={inbox.items} onRead={(ids) => void read(ids)} />
      ) : (
        <p>Loading…</p>
      )}
      <h2>How to tell me</h2>
      <p className="muted">These are your own choices. Nobody else’s notifications change.</p>
      <PushSwitch
        state={push}
        onTurn={(on) =>
          void act(
            () => turnPush(on),
            on ? 'Push messages are on in this browser.' : 'Push messages are off in this browser.',
          )
        }
      />
      {preferences ? (
        <PreferenceTable
          preferences={choicesFor(me, preferences)}
          onChoose={(type, channel, enabled) =>
            void act(
              () => api.chooseNotification({ type, channel, enabled }),
              'Saved. It applies from the next notification.',
            )
          }
        />
      ) : null}
    </>
  );
}
