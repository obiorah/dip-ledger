'use client';

import { api } from '../../../components/api-client';
import { useOffice } from '../../../components/BackOffice';
import { InboxList, PushLine } from '../../../components/notifications';
import { PageHead } from '../../../components/PageHead';
import { Card, Loading } from '../../../components/ui';
import { Outcome, useData } from '../../../components/useData';
import { useToday } from '../../../components/useToday';

// The inbox itself comes from useOffice; useData is only for the result of Mark as read.
const nothingToLoad = () => Promise.resolve(null);

/**
 * NOT-01 (web redesign step 7, README section 7): the person's inbox in one card, then one line on push in this
 * browser with the way to Settings. How they are told is on Settings (NOT-02, NOT-07).
 */
export default function NotificationsPage() {
  const { me, inbox, reloadInbox, push, stations } = useOffice();
  const { act, message } = useData(nothingToLoad);
  // The counts waiting for a decision, so a row reads as Needs you does. Without them it keeps the server's words.
  const { data } = useToday(me, inbox);
  const read = async (ids: string[]) => {
    await act(() => api.readNotifications(ids), 'Marked as read.');
    await reloadInbox();
  };
  return (
    <>
      <PageHead title="Notifications" />
      <Outcome message={message} />
      {inbox ? (
        <InboxList
          me={me}
          items={inbox.items}
          approvals={data?.approvals ?? []}
          several={stations.length > 1}
          onRead={(ids) => void read(ids)}
        />
      ) : (
        // useInbox keeps trying; until the inbox comes the card shows quiet blocks.
        <Card title="Inbox" className="inbox-card">
          <Loading lines={4} label="Loading your notifications" />
        </Card>
      )}
      <PushLine state={push} />
    </>
  );
}
