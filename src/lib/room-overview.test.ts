import { describe, it, expect } from "vitest";
import { barWindow, clampDay, dayLoad, fmtSpan, openHours, roomNow, stripDays, type OvBooking } from "./room-overview";
import { myAt } from "./time";

const day = "2026-11-23";
const t = (hhmm: string) => myAt(day, hhmm).getTime();
const iso = (hhmm: string) => myAt(day, hhmm).toISOString();
const bk = (id: string, from: string, to: string, over: Partial<OvBooking> = {}): OvBooking =>
  ({ id, start_time: iso(from), end_time: iso(to), status: "approved", checked_in_at: null, ...over });

describe("bar window", () => {
  const { open, close } = openHours(day, "00:00", "23:59");
  it("a 24-hour room shows about 3 h back to 6 h ahead, from a whole hour", () => {
    const w = barWindow(open, close, t("16:18"), true);
    expect(w).toEqual({ from: t("13:00"), to: t("22:00") });
  });
  it("slides to stay inside opening hours near either end", () => {
    const { open: o, close: c } = openHours(day, "08:00", "22:00");
    expect(barWindow(o, c, t("08:30"), true)).toEqual({ from: t("08:00"), to: t("17:00") });
    expect(barWindow(o, c, t("21:00"), true)).toEqual({ from: t("13:00"), to: t("22:00") });
  });
  it("short opening hours and other days show the whole day", () => {
    const { open: o, close: c } = openHours(day, "10:00", "16:00");
    expect(barWindow(o, c, t("12:00"), true)).toEqual({ from: o, to: c });
    expect(barWindow(open, close, t("12:00"), false)).toEqual({ from: open, to: close });
  });
});

describe("room now", () => {
  const { open, close } = openHours(day, "08:00", "22:00");
  const base = { open, close, active: true };
  it("running: time left and how far through", () => {
    const r = roomNow({ ...base, now: t("16:00"), bookings: [bk("a", "15:00", "17:00")] });
    expect(r).toMatchObject({ kind: "running", leftMs: 3_600_000, progress: 0.5 });
  });
  it("free with a next booking: ring = what is left of the gap since the last one", () => {
    const r = roomNow({ ...base, now: t("16:00"), bookings: [bk("a", "14:00", "15:00"), bk("b", "17:00", "18:00", { status: "pending" })] });
    expect(r).toMatchObject({ kind: "free", freeMs: 3_600_000, progress: 0.5 });
    if (r.kind === "free") expect(r.next?.id).toBe("b");
  });
  it("free for the rest of the day: no ring", () => {
    expect(roomNow({ ...base, now: t("20:00"), bookings: [] })).toMatchObject({ kind: "free", next: null, freeMs: 2 * 3_600_000, progress: null });
  });
  it("closed before and after hours; inactive rooms say so", () => {
    expect(roomNow({ ...base, now: t("07:00"), bookings: [] })).toEqual({ kind: "closed", opensAt: open });
    expect(roomNow({ ...base, now: t("22:30"), bookings: [] })).toEqual({ kind: "closed", opensAt: null });
    expect(roomNow({ ...base, active: false, now: t("12:00"), bookings: [] })).toEqual({ kind: "inactive" });
  });
  it("pending, cancelled and no-show bookings do not make it in use", () => {
    const now = t("16:00");
    for (const over of [{ status: "pending" }, { status: "cancelled" }, { no_show: true }])
      expect(roomNow({ ...base, now, bookings: [bk("a", "15:00", "17:00", over)] }).kind).toBe("free");
  });
});

describe("day load, picker range, strip", () => {
  it("counts approved and pending time inside opening hours", () => {
    const { open, close } = openHours(day, "08:00", "18:00");
    expect(dayLoad([bk("a", "07:00", "09:00"), bk("b", "12:00", "14:00", { status: "pending" }), bk("c", "15:00", "16:00", { status: "cancelled" })], open, close)).toBeCloseTo(0.3);
  });
  it("keeps the picked day within a week back and a month ahead", () => {
    expect(clampDay(day, "2026-11-01")).toBe("2026-11-16");
    expect(clampDay(day, "2027-01-30")).toBe("2026-12-23");
    expect(clampDay(day, "2026-11-25")).toBe("2026-11-25");
  });
  it("shows the 7-day page that holds the picked day, counted from today", () => {
    expect(stripDays(day, day)[0]).toBe(day);
    expect(stripDays(day, "2026-11-29")).toHaveLength(7);
    expect(stripDays(day, "2026-11-30")[0]).toBe("2026-11-30");
    expect(stripDays(day, "2026-11-22")[0]).toBe("2026-11-16");
  });
  it("formats spans", () => {
    expect(fmtSpan(45 * 60_000)).toBe("45 min");
    expect(fmtSpan(72 * 60_000)).toBe("1 h 12 min");
    expect(fmtSpan(3 * 3_600_000)).toBe("3 h");
  });
});
