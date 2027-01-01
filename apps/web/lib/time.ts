// Times are stored in UTC and shown in Africa/Lagos (BR-NUM). Lagos is UTC+1 all year, with no
// daylight saving, so a Lagos calendar day starts at 00:00+01:00.

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The instant a Lagos calendar day (YYYY-MM-DD) starts, as an ISO string with offset. */
export function lagosDayStart(day: string): string {
  if (!DAY.test(day)) throw new Error(`Not a date: ${day}`);
  return `${day}T00:00:00+01:00`;
}

/** The instant the Lagos day after `day` starts: the exclusive end of a "to" date filter. */
export function lagosDayEnd(day: string): string {
  if (!DAY.test(day)) throw new Error(`Not a date: ${day}`);
  const next = new Date(`${day}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return lagosDayStart(next.toISOString().slice(0, 10));
}

/** A `datetime-local` value, meant as Lagos time, as an ISO string with offset (SET-10). */
export function lagosInstant(local: string): string {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new Error('Choose a date and time.');
  return `${local}:00+01:00`;
}

const date = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** e.g. "16 Dec 2026, 2:05 pm", in Lagos time (BR-NUM; the redesign shows times as "2:14 pm"). */
export function formatLagos(iso: string | null): string {
  if (!iso) return '';
  const at = new Date(iso);
  return `${date.format(at)}, ${formatClock(at)}`;
}

/** The day in Lagos, e.g. "16 Dec 2026". */
export const formatLagosDay = (at: Date): string => date.format(at);

const longDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/** A trading day (YYYY-MM-DD) in words, e.g. "Tuesday 22 December 2026". */
export function formatDay(day: string): string {
  if (!DAY.test(day)) throw new Error(`Not a date: ${day}`);
  return longDay.format(new Date(`${day}T00:00:00Z`)).replace(',', '');
}

const shortDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/** A trading day for a table's column, e.g. "Tue 22 Dec 2026", as the PDF has it. */
export function formatShortDay(day: string): string {
  if (!DAY.test(day)) throw new Error(`Not a date: ${day}`);
  return shortDay.format(new Date(`${day}T00:00:00Z`)).replace(',', '');
}

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Lagos',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

/** The time of day in Lagos, e.g. "4:40 pm". */
export function formatClock(at: Date): string {
  return clock.format(at).replace(/\s/g, ' ').toLowerCase();
}
