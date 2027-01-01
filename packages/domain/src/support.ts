// ADM-06: support access. The owner opens the back office to Dip Ledger for a while; a platform admin then sees it
// read-only. Changing something needs a second grant.

export const SUPPORT_HOURS = [1, 4, 24] as const;
export type SupportHours = (typeof SUPPORT_HOURS)[number];
export type SupportAccess = 'read' | 'write';

/** Who a business sees in its records when Dip Ledger's support did something: no person of the business. */
export const SUPPORT_USER_ID = '00000000-0000-4000-8000-00000000d1b1';
export const SUPPORT_NAME = 'Dip Ledger support';

export interface SupportGrant {
  access: SupportAccess;
  expiresAt: Date;
  endedAt: Date | null;
}

/** Until when support may look and change things at this moment; null for what is not open. */
export function supportAccess(
  grants: readonly SupportGrant[],
  now: Date,
): { read: Date | null; write: Date | null } {
  const until = (access: SupportAccess) =>
    grants
      .filter((grant) => grant.access === access && !grant.endedAt && grant.expiresAt > now)
      .reduce<Date | null>(
        (latest, { expiresAt }) => (latest && latest > expiresAt ? latest : expiresAt),
        null,
      );
  const read = until('read');
  // Nobody changes what they may not see: without the first grant the second opens nothing.
  const write = read && until('write');
  return { read, write: read && write && write > read ? read : write };
}
