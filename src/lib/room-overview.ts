import { addDays, daysBetween, myAt } from "./time";

/**
 * Maths for the manager's room overview (the tile page): which part of the
 * day the booking bar shows, what the room is doing right now, how full a
 * day is, and which days the day picker offers. Pure, so it is tested.
 */
export interface OvBooking {
  id: string; start_time: string; end_time: string; status: string;
  checked_in_at: string | null; no_show?: boolean | null; booking_kind?: string | null;
}

const HOUR = 3_600_000;
/** Today's bar looks this far back and ahead of now. */
export const BACK_MS = 3 * HOUR;
export const AHEAD_MS = 6 * HOUR;
/** How far the day picker goes: a week back (attendance, no-shows), a month ahead. */
export const DAYS_BACK = 7;
export const DAYS_AHEAD = 30;

const ms = (iso: string) => new Date(iso).getTime();
const holds = (b: OvBooking) => b.status === "approved" || b.status === "pending";

/** Opening hours of a day in epoch ms; defaults match the rest of the app. */
export function openHours(dayKey: string, open = "08:00", close = "22:00"): { open: number; close: number } {
  return { open: myAt(dayKey, open.slice(0, 5)).getTime(), close: myAt(dayKey, close.slice(0, 5)).getTime() };
}

/**
 * The stretch of the day the bar draws. Today: from about 3 h ago to 6 h
 * ahead, starting on a whole hour, slid (not cut) to stay inside opening
 * hours. A 24-hour room no longer shows mostly the past. Other days: all
 * of the opening hours.
 */
export function barWindow(open: number, close: number, now: number, isToday: boolean): { from: number; to: number } {
  if (!isToday || close <= open) return { from: open, to: close };
  const len = Math.min(BACK_MS + AHEAD_MS, close - open);
  let from = Math.floor((now - BACK_MS) / HOUR) * HOUR;   // Malaysia is a whole-hour offset
  from = Math.max(open, Math.min(from, close - len));
  return { from, to: Math.min(close, from + len) };
}

export type RoomNow<B extends OvBooking = OvBooking> =
  | { kind: "inactive" }
  | { kind: "running"; booking: B; leftMs: number; progress: number }
  | { kind: "free"; next: B | null; freeMs: number; progress: number | null }
  | { kind: "closed"; opensAt: number | null };

/**
 * What the status tile says. Running = an approved booking covers now.
 * Free: time until the next booking (approved or pending), and how much of
 * the gap since the last one is left (the ring); with nothing else today,
 * free until closing and no ring.
 */
export function roomNow<B extends OvBooking>(o: { bookings: B[]; now: number; open: number; close: number; active: boolean }): RoomNow<B> {
  if (!o.active) return { kind: "inactive" };
  const running = o.bookings.find((b) => b.status === "approved" && !b.no_show && ms(b.start_time) <= o.now && o.now < ms(b.end_time));
  if (running) {
    const s = ms(running.start_time), e = ms(running.end_time);
    return { kind: "running", booking: running, leftMs: e - o.now, progress: (o.now - s) / (e - s) };
  }
  if (o.now < o.open) return { kind: "closed", opensAt: o.open };
  if (o.now >= o.close) return { kind: "closed", opensAt: null };
  const next = o.bookings.filter((b) => holds(b) && ms(b.start_time) > o.now && ms(b.start_time) < o.close)
    .sort((a, b) => ms(a.start_time) - ms(b.start_time))[0] ?? null;
  if (!next) return { kind: "free", next: null, freeMs: o.close - o.now, progress: null };
  const lastEnd = Math.max(o.open, ...o.bookings.filter((b) => holds(b) && ms(b.end_time) <= o.now).map((b) => ms(b.end_time)));
  const freeMs = ms(next.start_time) - o.now;
  return { kind: "free", next, freeMs, progress: freeMs / Math.max(1, ms(next.start_time) - lastEnd) };
}

/** Share of the opening hours held by approved or pending bookings (0-1). */
export function dayLoad(bookings: OvBooking[], open: number, close: number): number {
  if (close <= open) return 0;
  const held = bookings.filter(holds).reduce((n, b) =>
    n + Math.max(0, Math.min(ms(b.end_time), close) - Math.max(ms(b.start_time), open)), 0);
  return Math.min(1, held / (close - open));
}

/** Keep a picked day inside the picker's range. */
export function clampDay(todayKey: string, dayKey: string): string {
  const d = daysBetween(todayKey, dayKey);
  if (d < -DAYS_BACK) return addDays(todayKey, -DAYS_BACK);
  if (d > DAYS_AHEAD) return addDays(todayKey, DAYS_AHEAD);
  return dayKey;
}

/** The 7 days the strip shows: weeks counted from today, so today's week starts today. */
export function stripDays(todayKey: string, dayKey: string): string[] {
  const page = Math.floor(daysBetween(todayKey, dayKey) / 7);
  const start = addDays(todayKey, page * 7);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** "1 h 12 min", "45 min", "3 h". */
export function fmtSpan(msLeft: number): string {
  const m = Math.max(0, Math.round(msLeft / 60_000));
  const h = Math.floor(m / 60), r = m % 60;
  if (h === 0) return `${r} min`;
  return r === 0 ? `${h} h` : `${h} h ${r} min`;
}
