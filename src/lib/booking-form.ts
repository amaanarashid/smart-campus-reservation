import { addDays, myAt, myDateKey } from "./time";
import type { FacilityRule } from "./types";

/**
 * What the booking form offers. These only decide which choices to show, so a
 * student picks from options that fit the room instead of typing a time and
 * being told off afterwards. The checks themselves stay where they were: the
 * student page's validateRules and the database trigger.
 */
export type FormRule = Pick<FacilityRule,
  "open_time" | "close_time" | "slot_minutes" | "min_duration_mins" | "max_duration_mins" | "max_advance_days">;

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
const toMins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

const slotStep = (rule: Pick<FormRule, "slot_minutes"> | null | undefined) =>
  rule?.slot_minutes && rule.slot_minutes >= 15 ? rule.slot_minutes : 30;

/** Durations the facility actually allows, in steps of its slot size. */
export function durationOptions(rule: FormRule | null | undefined): number[] {
  const min = rule?.min_duration_mins ?? 30;
  const max = rule?.max_duration_mins ?? 120;
  const step = slotStep(rule);
  const out: number[] = [];
  for (let d = Math.ceil(min / step) * step; d <= max && out.length < 16; d += step) out.push(d);
  if (out.length === 0) out.push(min);
  return out;
}

export function clampDuration(want: number, rule: FormRule | null | undefined): number {
  const opts = durationOptions(rule);
  return opts.reduce((best, d) => (Math.abs(d - want) < Math.abs(best - want) ? d : best), opts[0]);
}

/** "30 min", "1 h", "1 h 30 min". */
export function fmtDuration(mins: number): string {
  if (mins < 60) return `${mins} min`;
  return mins % 60 === 0 ? `${mins / 60} h` : `${Math.floor(mins / 60)} h ${mins % 60} min`;
}

/**
 * Start times ("HH:MM") that fit on a day: on the room's slot grid, inside its
 * opening hours for the whole booking, not already past, and within how far
 * ahead it can be booked. Empty when nothing fits (closed, or too late today).
 */
export function timeOptions(rule: FormRule | null | undefined, dateKey: string, durationMins: number, now: Date): string[] {
  if (!rule) return [];
  const close = toMins(rule.close_time);
  const step = slotStep(rule);
  const latest = now.getTime() + rule.max_advance_days * DAY_MS;
  const out: string[] = [];
  for (let t = toMins(rule.open_time); t + durationMins <= close; t += step) {
    const hhmm = `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
    const start = myAt(dateKey, hhmm).getTime();
    if (start > now.getTime() && start <= latest) out.push(hhmm);
  }
  return out;
}

/** The option closest to `want`, or the first one if there is no wish yet. */
export function nearestTime(options: string[], want: string): string {
  if (options.length === 0) return "";
  if (!want) return options[0];
  return options.reduce((best, t) =>
    Math.abs(toMins(t) - toMins(want)) < Math.abs(toMins(best) - toMins(want)) ? t : best, options[0]);
}

/** Sensible default: the soonest bookable start, today if possible. */
export function firstSlot(rule: FormRule | null | undefined, durationMins: number, now: Date): { date: string; time: string } {
  const today = myDateKey(now);
  for (let i = 0; i <= (rule?.max_advance_days ?? 0); i++) {
    const date = addDays(today, i);
    const options = timeOptions(rule, date, durationMins, now);
    if (options.length > 0) return { date, time: options[0] };
  }
  return { date: today, time: "" };
}

/** Rooms booked before, newest first, for one-click "book again". */
export function recentFacilityIds(bookings: { facility_id: string; status: string }[], limit = 3): string[] {
  const out: string[] = [];
  for (const b of bookings) {
    if ((b.status === "approved" || b.status === "pending") && !out.includes(b.facility_id)) out.push(b.facility_id);
    if (out.length === limit) break;
  }
  return out;
}

/** An earlier booking as a request to repeat: where, what kind, how many, how long. */
export interface RecentRequest {
  venue: string;
  categoryId: string;
  categoryName: string;
  participants: number;
  duration: number;
}

/**
 * "Book again" without naming a room: rooms are picked for you, so what is
 * worth repeating is the request. Newest first, no repeats.
 */
export function recentRequests(
  bookings: { facility_id: string; status: string; participants: number; start_time: string; end_time: string }[],
  rooms: { id: string; venue: string; category_id: string; category_name: string }[],
  limit = 3,
): RecentRequest[] {
  const out: RecentRequest[] = [];
  for (const b of bookings) {
    if (b.status !== "approved" && b.status !== "pending") continue;
    const room = rooms.find((r) => r.id === b.facility_id);
    if (!room) continue;
    const duration = Math.round((new Date(b.end_time).getTime() - new Date(b.start_time).getTime()) / 60_000);
    const req = { venue: room.venue, categoryId: room.category_id, categoryName: room.category_name, participants: b.participants, duration };
    if (out.some((o) => o.venue === req.venue && o.categoryId === req.categoryId &&
      o.participants === req.participants && o.duration === req.duration)) continue;
    out.push(req);
    if (out.length === limit) break;
  }
  return out;
}

/**
 * Big buttons for "How many of you?". Up to 8 people: one button per number
 * (exact, nothing to type). More: four even ranges, each set to its lowest
 * number, with an exact stepper beside them.
 */
export function peopleChoices(max: number): { value: number; label: string }[] {
  if (max <= 0) return [];
  if (max <= 8) return Array.from({ length: max }, (_, i) => ({ value: i + 1, label: i === 0 ? "Just me" : String(i + 1) }));
  const out: { value: number; label: string }[] = [{ value: 1, label: "Just me" }];
  const step = Math.ceil((max - 1) / 3);
  for (let lo = 2; lo <= max; lo += step) {
    const hi = Math.min(max, lo + step - 1);
    out.push({ value: lo, label: lo === hi ? String(lo) : `${lo} - ${hi}` });
  }
  return out;
}

export type DayPart = "Early hours" | "Morning" | "Afternoon" | "Evening" | "Night";

/** Start times ("HH:MM") grouped by part of the day, in time order; empty parts left out. */
export function timeGroups(times: string[]): { part: DayPart; times: string[] }[] {
  const partOf = (t: string): DayPart => {
    const h = Number(t.slice(0, 2));
    return h < 6 ? "Early hours" : h < 12 ? "Morning" : h < 17 ? "Afternoon" : h < 21 ? "Evening" : "Night";
  };
  const order: DayPart[] = ["Early hours", "Morning", "Afternoon", "Evening", "Night"];
  return order
    .map((part) => ({ part, times: times.filter((t) => partOf(t) === part) }))
    .filter((g) => g.times.length > 0);
}

/** How free a time is, from the number of rooms that could take the booking. */
export function freeLevel(freeRooms: number): "plenty" | "last" | "full" {
  return freeRooms >= 2 ? "plenty" : freeRooms === 1 ? "last" : "full";
}
