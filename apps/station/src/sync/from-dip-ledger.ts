import { t } from '../i18n';
import type { Announcement, StoredAnswer, SyncToken } from '@dip-ledger/contracts';
import type { TillDb, TillTx } from '../till/till-store';

// BR-SUB-03, BR-SUB-09, ADM-08: what the server last said about the business's subscription and what Dip Ledger
// announces, kept on the device so that both hold offline and across a restart.

const ROW = 'subscription';

/** BR-SUB-03: the tables whose new rows start something. Everything else is recorded as before. */
export const STARTS_SOMETHING: readonly string[] = ['shifts', 'till_sessions'];

/** BR-SUB-03: nothing new may be started; the screens say why before anybody gets this far. */
export class ReadOnlyError extends Error {
  constructor() {
    super(t('readOnly.nothingNew'));
    this.name = 'ReadOnlyError';
  }
}

/** With every sync token. An older server says nothing, which is not read-only. */
export async function rememberEntitlements(
  tx: TillTx,
  { readOnly, features }: Pick<SyncToken, 'readOnly' | 'features'>,
) {
  // Local-only tables are views with triggers: replace the row by deleting it first.
  await tx.execute('DELETE FROM subscription_state WHERE id = ?', [ROW]);
  await tx.execute('INSERT INTO subscription_state (id, read_only, features) VALUES (?, ?, ?)', [
    ROW,
    readOnly ? 1 : 0,
    JSON.stringify(features),
  ]);
}

/** BR-SUB-09: what is kept here, for the server to know that its last answer arrived. */
export async function storedAnswer(db: Pick<TillDb, 'getAll'>): Promise<StoredAnswer> {
  const [row] = await db.getAll<{ read_only: number; features: string | null }>(
    'SELECT read_only, features FROM subscription_state WHERE id = ?',
    [ROW],
  );
  return {
    readOnly: row?.read_only === 1,
    features: JSON.parse(row?.features ?? '{}') as Record<string, boolean>,
  };
}

/** The last the server said; a device that never synced knows nothing and is not stopped. */
export async function isReadOnly(db: Pick<TillDb, 'getAll'>): Promise<boolean> {
  return (await storedAnswer(db)).readOnly;
}

/** ADM-08: an announcement on this device, and who has put it away here (the phone is shared). */
export interface AnnouncementState extends Announcement {
  putAwayBy: string[];
}

/** Replaces the announcements with the server's. One that ended or was stopped leaves the device. */
export async function rememberAnnouncements(db: TillDb, shown: readonly Announcement[]) {
  await db.writeTransaction(async (tx) => {
    await tx.execute('DELETE FROM announcements');
    for (const [position, each] of shown.entries())
      await tx.execute(
        'INSERT INTO announcements (id, position, kind, title, body, ends_at) VALUES (?, ?, ?, ?, ?, ?)',
        [each.id, position, each.kind, each.title, each.body, each.endsAt],
      );
    await tx.execute(
      'DELETE FROM announcements_put_away WHERE announcement_id NOT IN (SELECT id FROM announcements)',
    );
  });
}

export async function readAnnouncements(db: Pick<TillDb, 'getAll'>): Promise<AnnouncementState[]> {
  const rows = await db.getAll<{
    id: string;
    kind: string;
    title: string;
    body: string;
    ends_at: string;
  }>('SELECT id, kind, title, body, ends_at FROM announcements ORDER BY position');
  if (rows.length === 0) return [];
  const away = await db.getAll<{ announcement_id: string; user_id: string }>(
    'SELECT announcement_id, user_id FROM announcements_put_away',
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind === 'banner' ? 'banner' : 'release_note',
    title: row.title,
    body: row.body,
    endsAt: row.ends_at,
    putAwayBy: away.filter((each) => each.announcement_id === row.id).map((each) => each.user_id),
  }));
}

export async function putAway(db: TillDb, announcementId: string, userId: string) {
  await db.writeTransaction(async (tx) => {
    const id = `${announcementId}:${userId}`;
    await tx.execute('DELETE FROM announcements_put_away WHERE id = ?', [id]);
    await tx.execute(
      'INSERT INTO announcements_put_away (id, announcement_id, user_id) VALUES (?, ?, ?)',
      [id, announcementId, userId],
    );
  });
}

/** The one line to show this person: the newest that runs and that they have not put away. */
export function announcementFor(
  all: readonly AnnouncementState[],
  userId: string,
  now: Date,
): AnnouncementState | null {
  return (
    all.find((each) => new Date(each.endsAt) > now && !each.putAwayBy.includes(userId)) ?? null
  );
}
