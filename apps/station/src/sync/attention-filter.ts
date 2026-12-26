import type { AttentionItem } from './outbox';

/**
 * DEV-09: which of the phone's refused or held changes this person sees in "Needs attention" and in the
 * Needs you count. With `sync.attention.view` (station managers and owners) they see every change of the
 * phone; anyone else sees only the changes they made. Nothing is deleted: the other items stay on the
 * phone, and the server still reports every one to managers.
 *
 * TODO(PRD-GAP): DEV-09 does not say whether a person without `sync.attention.view` sees their own refused
 * changes. Meanwhile: they see their own (`created_by`), and never someone else's.
 */
export function visibleAttention<T extends Pick<AttentionItem, 'createdBy'>>(
  items: readonly T[],
  viewer: { userId: string; seesAll: boolean },
): T[] {
  return viewer.seesAll ? [...items] : items.filter((item) => item.createdBy === viewer.userId);
}
