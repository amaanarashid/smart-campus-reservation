import type { BusySlot, Facility, FacilityRule } from "./types";
import type { FormRule } from "./booking-form";
import { myAt, myDateKey } from "./time";

/**
 * Auto-assigning a room. The student says where, what kind, when, how long and
 * how many; this picks the room. Rooms of one kind differ only in size, so the
 * choice is "smallest free room that fits": a group of 3 does not take the
 * 8-seat room while a group of 7 is turned away.
 *
 * Pure: the page fetches the busy slots, tries the rooms in this order and
 * moves to the next one if the database says a room was taken in the same
 * moment. The database trigger still checks every rule on the insert.
 */

export type AllocRoom = Pick<Facility, "id" | "name" | "capacity" | "status">;
export type AllocRule = Pick<FacilityRule,
  "open_time" | "close_time" | "min_duration_mins" | "max_duration_mins" | "max_advance_days">;

export interface Want {
  start: Date;
  end: Date;
  participants: number;
}

const DAY_MS = 86_400_000;
const LIVE = new Set(["pending", "approved"]);

/**
 * Why one room cannot take the request under its own rules, or null when it
 * can. Same checks as enforce_booking_rules(), so a room picked here is not
 * then refused by the database (rooms of one kind may have their own hours).
 */
export function roomProblem(room: AllocRoom, rule: AllocRule | null | undefined, want: Want, now: Date):
  "rules" | "inactive" | "size" | "length" | "past" | "advance" | "hours" | null {
  if (!rule) return "rules";
  if (room.status !== "active") return "inactive";
  if (want.participants > room.capacity) return "size";
  const mins = (want.end.getTime() - want.start.getTime()) / 60_000;
  if (mins < rule.min_duration_mins || mins > rule.max_duration_mins) return "length";
  if (want.start.getTime() <= now.getTime()) return "past";
  if (want.start.getTime() > now.getTime() + rule.max_advance_days * DAY_MS) return "advance";
  const day = myDateKey(want.start);
  const open = myAt(day, rule.open_time.slice(0, 5));
  const close = myAt(day, rule.close_time.slice(0, 5));
  if (want.start < open || want.end > close) return "hours";
  return null;
}

/** A live booking that overlaps the request in that room. */
export function isTaken(roomId: string, busy: BusySlot[], want: Want): boolean {
  return busy.some((b) => b.facility_id === roomId && LIVE.has(b.status) &&
    new Date(b.start_time) < want.end && want.start < new Date(b.end_time));
}

/** Booked minutes in a room on the request's day: used to spread use across equal rooms. */
function bookedMinutes(roomId: string, busy: BusySlot[], day: string): number {
  let total = 0;
  for (const b of busy) {
    if (b.facility_id !== roomId || !LIVE.has(b.status) || myDateKey(new Date(b.start_time)) !== day) continue;
    total += (new Date(b.end_time).getTime() - new Date(b.start_time).getTime()) / 60_000;
  }
  return total;
}

/**
 * Rooms that can take the request, best first:
 *   1. not on the avoid list (an urgent known problem), unless nothing else is free
 *   2. smallest that fits the group
 *   3. less booked that day, so equal rooms wear evenly
 *   4. name, so the order is stable
 * Empty when no room is free and allowed at that time.
 */
export function allocate<R extends AllocRoom>(
  rooms: R[],
  rules: Record<string, AllocRule | undefined>,
  busy: BusySlot[],
  want: Want,
  now: Date,
  opts: { avoid?: Set<string> } = {},
): R[] {
  const avoid = opts.avoid ?? new Set<string>();
  const day = myDateKey(want.start);
  return rooms
    .filter((r) => roomProblem(r, rules[r.id], want, now) === null && !isTaken(r.id, busy, want))
    .map((r) => ({ r, avoid: avoid.has(r.id) ? 1 : 0, used: bookedMinutes(r.id, busy, day) }))
    .sort((a, b) =>
      a.avoid - b.avoid ||
      a.r.capacity - b.r.capacity ||
      a.used - b.used ||
      a.r.name.localeCompare(b.r.name))
    .map((x) => x.r);
}

/** Plain-English reason when allocate() found nothing. */
export function noRoomReason(
  rooms: AllocRoom[],
  rules: Record<string, AllocRule | undefined>,
  busy: BusySlot[],
  want: Want,
  now: Date,
): string {
  if (rooms.length === 0) return "There is nothing here you can book.";
  const biggest = maxCapacity(rooms);
  if (want.participants > biggest) return `The biggest one here holds ${biggest}. Make the group smaller.`;
  const problems = rooms.map((r) => roomProblem(r, rules[r.id], want, now));
  if (problems.every((p) => p === "past")) return "That time has already started.";
  if (problems.every((p) => p !== null)) return "None of these are open for that time and length.";
  return "Everything that fits your group is taken at that time.";
}

/**
 * One form for every room of a kind: the widest hours, lengths and booking
 * window any of them allows. allocate() then keeps only the rooms whose own
 * rules fit the request, so offering the union never books outside a rule.
 */
export function mergeRules(rules: (FormRule | null | undefined)[]): FormRule | null {
  const rs = rules.filter((r): r is FormRule => !!r);
  if (rs.length === 0) return null;
  const pick = (key: keyof FormRule, fn: (a: number, b: number) => number) =>
    rs.map((r) => r[key] as number).reduce((a, b) => fn(a, b));
  return {
    open_time: rs.map((r) => r.open_time).reduce((a, b) => (b < a ? b : a)),
    close_time: rs.map((r) => r.close_time).reduce((a, b) => (b > a ? b : a)),
    slot_minutes: pick("slot_minutes", Math.min),
    min_duration_mins: pick("min_duration_mins", Math.min),
    max_duration_mins: pick("max_duration_mins", Math.max),
    max_advance_days: pick("max_advance_days", Math.max),
  };
}

export function maxCapacity(rooms: Pick<AllocRoom, "capacity">[]): number {
  return rooms.reduce((m, r) => Math.max(m, r.capacity), 0);
}

/**
 * The room the group would get if everything were free: smallest that fits,
 * else the biggest. The recommender treats it as the "requested" room.
 */
export function bestFitRoom<R extends Pick<AllocRoom, "capacity" | "name">>(rooms: R[], participants: number): R | null {
  if (rooms.length === 0) return null;
  const fits = rooms.filter((r) => r.capacity >= participants)
    .sort((a, b) => a.capacity - b.capacity || a.name.localeCompare(b.name));
  if (fits.length > 0) return fits[0];
  return [...rooms].sort((a, b) => b.capacity - a.capacity || a.name.localeCompare(b.name))[0];
}

/**
 * Keep the ranking order but drop any slot that overlaps a better one, in any
 * room. The student never sees room names when picking a time, so 2:00 in
 * Room A and 2:00 in Room B would look like the same card twice.
 */
export function spreadTimes<T extends { start: Date; end: Date }>(ranked: T[], limit: number): T[] {
  const out: T[] = [];
  for (const s of ranked) {
    if (out.length >= limit) break;
    if (!out.some((o) => o.start < s.end && s.start < o.end)) out.push(s);
  }
  return out;
}
