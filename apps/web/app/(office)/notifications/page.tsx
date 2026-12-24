'use client';

import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { InboxList, PushLine } from '../../../components/notifications';
import { PageHead } from '../../../components/PageHead';
import { Outcome, useData } from '../../../components/useData';

// The inbox itself comes from useOffice; useData is only for the result of Mark as read.
const nothingToLoad = () => Promise.resolve(null);

/** NOT-01: the person's inbox. How they are told is on Settings (NOT-02, NOT-07). */
export default function NotificationsPage() {
  const { me, inbox, reloadInbox, push } = useOffice();
  const { act, message } = useData(nothingToLoad);
  const read = async (ids: string[]) => {
    await act(() => api.readNotifications(ids), 'Marked as read.');
    await reloadInbox();
  };
  return (
    <>
      <PageHead title="Notifications" />
      <Outcome message={message} />
      {inbox ? (
        <InboxList me={me} items={inbox.items} onRead={(ids) => void read(ids)} />
      ) : (
        <p>Loading…</p>
      )}
      <PushLine state={push} />
    </>
  );
}
