// SHF-15 (station redesign, Shift reports): trading days as "YYYY-MM-DD" in words and on a calendar.
// A trading day is a name, not an instant, so it is worked out in UTC and needs no time zone.

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

/** The calendar's columns: the week starts on Monday. */
export const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

const asDate = (day: string) => new Date(`${day}T00:00:00Z`);
const asDay = (date: Date) => date.toISOString().slice(0, 10);

/** The day `count` days after `day` (before it when negative). */
export function addDays(day: string, count: number): string {
  const date = asDate(day);
  date.setUTCDate(date.getUTCDate() + count);
  return asDay(date);
}

/** "Tuesday 22 December"; with the year when it is not today's year. */
export function dayTitle(day: string, today: string): string {
  const date = asDate(day);
  const year =
    date.getUTCFullYear() === asDate(today).getUTCFullYear() ? '' : ` ${date.getUTCFullYear()}`;
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}${year}`;
}

/** "15 Dec", for the day picker's third button. */
export function shortDay(day: string): string {
  const date = asDate(day);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]!.slice(0, 3)}`;
}

/** A month as "2026-12". */
export type Month = string;

export const monthOf = (day: string): Month => day.slice(0, 7);

export function addMonths(month: Month, count: number): Month {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + count);
  return asDay(date).slice(0, 7);
}

/** "December 2026" */
export function monthTitle(month: Month): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The month's weeks, Monday first; null where a week runs into the month before or after. */
export function monthWeeks(month: Month): (string | null)[][] {
  const first = new Date(`${month}-01T00:00:00Z`);
  const lead = (first.getUTCDay() + 6) % 7;
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let date = first; asDay(date).startsWith(month); date = asDate(addDays(asDay(date), 1)))
    cells.push(asDay(date));
  while (cells.length % 7 !== 0) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, week) => cells.slice(week * 7, week * 7 + 7));
}
