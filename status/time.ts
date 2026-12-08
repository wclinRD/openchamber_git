// Shared date/time formatting for both surfaces. The service returns absolute
// ISO timestamps (%aI); every relative label ("5 minutes ago") is derived here
// on the client, on each render and on each poll tick, so a label can never
// freeze at a snapshot string from the last fetch.

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY; // arithmetic approximation, like git's own relative dates
const YEAR = 365 * DAY; // arithmetic approximation

const ago = (count: number, unit: string): string => `${count} ${unit}${count === 1 ? '' : 's'} ago`;

/**
 * "0 seconds ago" → "1 minute ago" → "2 hours ago" → "3 days ago"
 * → "1 month ago" → "2 years ago". Clock-skewed future timestamps read as
 * "0 seconds ago" rather than a negative count.
 */
export const relativeTime = (iso: string, now: number = Date.now()): string => {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return iso;
  const delta = Math.max(0, now - ts);
  if (delta < MINUTE) return ago(Math.floor(delta / SECOND), 'second');
  if (delta < HOUR) return ago(Math.floor(delta / MINUTE), 'minute');
  if (delta < DAY) return ago(Math.floor(delta / HOUR), 'hour');
  if (delta < WEEK) return ago(Math.floor(delta / DAY), 'day');
  if (delta < MONTH) return ago(Math.floor(delta / WEEK), 'week');
  if (delta < YEAR) return ago(Math.floor(delta / MONTH), 'month');
  return ago(Math.floor(delta / YEAR), 'year');
};

/** Localized absolute date, e.g. "Dec 8, 2026, 10:19 PM". */
export const absoluteDate = (iso: string, locale: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
};
