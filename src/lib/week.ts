import { addDays, daysBetween, myAt, myDateKey, myHour, myWeekday } from "./time";

/**
 * Layout for the weekly calendar in "My bookings" and the day picker on the
 * "When?" step. Pure: the components only draw what these return.
 */
export interface WeekItem { id: string; start_time: string; end_time: string }

/** Monday of the week a day falls in. */
export function weekStart(dateKey: string): string {
  return addDays(dateKey, -((myWeekday(myAt(dateKey, "12:00")) + 6) % 7));
}

export const weekDays = (monday: string): string[] => Array.from({ length: 7 }, (_, i) => addDays(monday, i));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (key: string) => Number(key.slice(8));
const monthOf = (key: string) => MONTHS[Number(key.slice(5, 7)) - 1];

/** "21 - 27 Dec", or "28 Dec - 3 Jan" across two months. */
export function weekLabel(monday: string): string {
  const sunday = addDays(monday, 6);
  return monthOf(monday) === monthOf(sunday)
    ? `${dayOf(monday)} - ${dayOf(sunday)} ${monthOf(sunday)}`
    : `${dayOf(monday)} ${monthOf(monday)} - ${dayOf(sunday)} ${monthOf(sunday)}`;
}

/** Whole hours to draw: 9 am - 6 pm at least, stretched to fit every booking. */
export function hourRange(items: WeekItem[]): { from: number; to: number } {
  let from = 9, to = 18;
  for (const b of items) {
    const s = new Date(b.start_time), e = new Date(b.end_time);
    from = Math.min(from, Math.floor(myHour(s)));
    // a booking ending at midnight belongs to the day it started on
    to = Math.max(to, myDateKey(e) === myDateKey(s) ? Math.ceil(myHour(e)) : 24);
  }
  return { from, to };
}

export interface Placed<T> { item: T; day: string; from: number; to: number; lane: number; lanes: number }

/**
 * Where each booking goes: its day, its hours, and a lane when two overlap,
 * so nothing is hidden behind anything else.
 */
export function placeWeek<T extends WeekItem>(items: T[], monday: string): Placed<T>[] {
  const out: Placed<T>[] = [];
  for (const day of weekDays(monday)) {
    const todays = items
      .filter((b) => myDateKey(new Date(b.start_time)) === day)
      .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time));
    let group: Placed<T>[] = [];
    let groupEnd = -1;
    const close = () => {
      const lanes = Math.max(0, ...group.map((g) => g.lane + 1));
      group.forEach((g) => { g.lanes = lanes; });
      out.push(...group);
      group = [];
    };
    for (const item of todays) {
      const s = new Date(item.start_time), e = new Date(item.end_time);
      const from = myHour(s);
      const to = myDateKey(e) === day ? myHour(e) : 24;
      if (from >= groupEnd) close();
      const taken = new Set(group.filter((g) => g.to > from).map((g) => g.lane));
      let lane = 0;
      while (taken.has(lane)) lane++;
      group.push({ item, day, from, to, lane, lanes: 1 });
      groupEnd = Math.max(groupEnd, to);
    }
    close();
  }
  return out;
}

export type DayLevel = "closed" | "full" | "few" | "some" | "plenty";

/** How free a day is, from how many of its start times still have a room. */
export function dayLevel(freeTimes: number, allTimes: number): DayLevel {
  if (allTimes === 0) return "closed";
  if (freeTimes === 0) return "full";
  const share = freeTimes / allTimes;
  return share < 0.34 ? "few" : share < 0.67 ? "some" : "plenty";
}

/** Calendar rows (Mon-Sun) that cover every bookable day; days outside the window are null. */
export function pickerWeeks(today: string, maxAdvanceDays: number): (string | null)[][] {
  const last = addDays(today, Math.max(0, maxAdvanceDays));
  const rows: (string | null)[][] = [];
  for (let m = weekStart(today); m <= last; m = addDays(m, 7)) {
    rows.push(weekDays(m).map((d) => (daysBetween(today, d) >= 0 && d <= last ? d : null)));
  }
  return rows;
}
