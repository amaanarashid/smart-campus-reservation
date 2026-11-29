import { fmtDay, myDateKey } from "./time";

/**
 * Missed-booking strikes: "cancelling is free, not turning up costs you".
 *
 * The database enforces all of this (supabase/upgrade-strikes.sql); these
 * helpers let the pages show it and give the same message before a request
 * is sent. Change a number here and in strike_rules() together.
 *
 *  - A strike is one of your bookings marked no-show in the last 30 days
 *    (not removed by staff). Strikes expire on their own.
 *  - 2 strikes: a warning. 3 strikes: until the third-newest expires, book
 *    at most 2 days ahead and hold 1 upcoming booking at a time.
 *  - "Can't make it" releases your own booking up to the check-in deadline
 *    and is never a strike.
 *  - The no-show model never gives strikes; only recorded no-shows do.
 */
export const STRIKE_DAYS = 30;
export const WARN_AT = 2;
export const LIMIT_AT = 3;
export const LIMITED_ADVANCE_DAYS = 2;
export const LIMITED_MAX_UPCOMING = 1;
/** Rooms with no check-in grace can still be released up to this long after the start. */
export const NO_GRACE_RELEASE_MINS = 15;

const DAY_MS = 86_400_000;

export interface StrikeRow {
  id: string;
  start_time: string;
  no_show: boolean;
  strike_cleared_at?: string | null;
  booking_kind?: string | null;
}

export interface StrikeStatus {
  count: number;
  level: "none" | "warn" | "limited";
  /** When the limits lift; null when not limited. */
  limitedUntil: Date | null;
  /** When the soonest strike runs out; null with no strikes. */
  nextExpiry: Date | null;
}

export const expiresAt = (r: StrikeRow): Date => new Date(new Date(r.start_time).getTime() + STRIKE_DAYS * DAY_MS);

/** Live strikes, newest first. Same filter as active_strikes() in SQL. */
export function activeStrikes(rows: StrikeRow[], now: Date): StrikeRow[] {
  const t = now.getTime();
  return rows
    .filter((r) => {
      if (!r.no_show || r.strike_cleared_at || r.booking_kind === "block") return false;
      const s = new Date(r.start_time).getTime();
      return s <= t && s > t - STRIKE_DAYS * DAY_MS;
    })
    .sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
}

export function strikeStatus(rows: StrikeRow[], now: Date): StrikeStatus {
  const live = activeStrikes(rows, now);
  const count = live.length;
  const limitedUntil = count >= LIMIT_AT ? expiresAt(live[LIMIT_AT - 1]) : null;
  return {
    count,
    level: limitedUntil ? "limited" : count >= WARN_AT ? "warn" : "none",
    limitedUntil,
    nextExpiry: count ? expiresAt(live[count - 1]) : null,
  };
}

/** "12 Dec" in Malaysia time, like to_char(..., 'FMDD Mon') in SQL. */
export function shortDate(d: Date): string {
  const [, day, mon] = fmtDay(myDateKey(d)).split(" ");
  return `${day} ${mon}`;
}

/**
 * The message the database would give for a new booking, or null.
 * `upcoming` = the person's pending/approved bookings that have not ended (any type).
 */
export function strikeProblem(st: StrikeStatus, start: Date, upcoming: number, now: Date): string | null {
  if (!st.limitedUntil) return null;
  const until = shortDate(st.limitedUntil);
  const lead = `You missed ${st.count} bookings in the last ${STRIKE_DAYS} days, so until ${until}`;
  if (start.getTime() > now.getTime() + LIMITED_ADVANCE_DAYS * DAY_MS)
    return `${lead} you can only book up to ${LIMITED_ADVANCE_DAYS} days ahead.`;
  if (upcoming >= LIMITED_MAX_UPCOMING)
    return `${lead} you can hold only ${LIMITED_MAX_UPCOMING} upcoming booking at a time.`;
  return null;
}

/** One line for the student's page, or null when there is nothing to say. */
export function strikeBanner(st: StrikeStatus): { tone: "warn" | "limited"; text: string } | null {
  if (st.level === "limited" && st.limitedUntil)
    return {
      tone: "limited",
      text: `You missed ${st.count} bookings in the last ${STRIKE_DAYS} days. Until ${shortDate(st.limitedUntil)} you can book only up to ${LIMITED_ADVANCE_DAYS} days ahead and hold ${LIMITED_MAX_UPCOMING} booking at a time.`,
    };
  if (st.level === "warn")
    return {
      tone: "warn",
      text: `You missed ${st.count} bookings in the last ${STRIKE_DAYS} days. One more and your booking will be limited for a while. If you can't come, release the booking instead - that never counts.`,
    };
  return null;
}

/** Last moment the booker may release a booking: start + grace (or 15 min without grace). */
export function releaseDeadline(start: Date, graceMins: number | null | undefined): Date {
  return new Date(start.getTime() + (graceMins ?? NO_GRACE_RELEASE_MINS) * 60_000);
}

export interface ReleasableBooking {
  status: string;
  start_time: string;
  checked_in_at: string | null;
  no_show: boolean;
  booking_kind?: string | null;
}

/** Same conditions as release_my_booking() in SQL. */
export function canRelease(b: ReleasableBooking, graceMins: number | null | undefined, now: Date): boolean {
  if (b.status !== "pending" && b.status !== "approved") return false;
  if (b.checked_in_at || b.no_show || b.booking_kind === "block") return false;
  return now.getTime() < releaseDeadline(new Date(b.start_time), graceMins).getTime();
}
