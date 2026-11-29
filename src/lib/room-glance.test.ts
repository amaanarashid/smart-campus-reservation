import { describe, it, expect } from "vitest";
import { roomGlance } from "./room-glance";
import type { TwinBooking, TwinEvent } from "./twin-state";
import { myAt } from "./time";

const day = "2026-11-23";
const at = (hhmm: string) => myAt(day, hhmm).toISOString();
const ev = (hhmm: string, kind: string): TwinEvent => ({ at: at(hhmm), kind });
const booking = (from: string, to: string, over: Partial<TwinBooking> = {}): TwinBooking =>
  ({ start_time: at(from), end_time: at(to), status: "approved", checked_in_at: null, ...over });
const caps = { presence: true, lights: true, ac: "ir" as const };
const now = new Date(at("21:00"));
const base = { caps, lastSeenAt: at("20:59"), now, bookings: [] as TwinBooking[] };

describe("room glance", () => {
  it("reads people, lights and air-con from the latest events, with the power draw", () => {
    const g = roomGlance({ ...base, events: [ev("20:50", "ac_on"), ev("20:40", "lights_off"), ev("20:30", "presence_on")],
      bookings: [booking("20:30", "22:00", { checked_in_at: at("20:31") })] });
    expect(g).toMatchObject({ online: true, people: true, lights: false, ac: true, kw: 1.1, flag: null });
  });

  it("leaves out parts the room does not have", () => {
    const g = roomGlance({ ...base, caps: { presence: false, lights: true, ac: null }, events: [ev("20:50", "lights_on")] });
    expect(g).toMatchObject({ people: null, lights: true, ac: null, kw: 0.12, flag: null });
  });

  it("flags people in a room with no booking (the screenshot case)", () => {
    const events = [ev("20:55", "ac_on"), ev("20:55", "lights_on"), ev("20:54", "presence_on")];
    expect(roomGlance({ ...base, events }).flag).toBe("unbooked_use");
  });

  it("does not flag people who arrive up to 15 min before their booking", () => {
    const events = [ev("20:55", "presence_on")];
    expect(roomGlance({ ...base, events, bookings: [booking("21:10", "22:00")] }).flag).toBeNull();
    expect(roomGlance({ ...base, events, bookings: [booking("21:20", "22:00")] }).flag).toBe("unbooked_use");
  });

  it("flags a booking nobody turned up to after 10 min", () => {
    const events = [ev("20:40", "ac_on")];
    expect(roomGlance({ ...base, events, bookings: [booking("20:45", "22:00")] }).flag).toBe("booked_empty");
    expect(roomGlance({ ...base, events, bookings: [booking("20:55", "22:00")] }).flag).toBeNull();
    // people left 3 min ago: too soon to say
    expect(roomGlance({ ...base, events: [ev("20:57", "presence_off")], bookings: [booking("20:00", "22:00")] }).flag).toBeNull();
  });

  it("flags lights or air-con left on in an empty, unbooked room", () => {
    expect(roomGlance({ ...base, events: [ev("20:30", "presence_off"), ev("20:00", "ac_on")] }).flag).toBe("power_empty");
    // within the vacancy timer
    expect(roomGlance({ ...base, events: [ev("20:58", "presence_off"), ev("20:00", "ac_on")] }).flag).toBeNull();
    // pre-cooling for a booking at 21:05
    expect(roomGlance({ ...base, events: [ev("20:56", "ac_on")], bookings: [booking("21:05", "22:00")] }).flag).toBeNull();
  });

  it("never flags from an offline device or a room without a presence sensor", () => {
    const events = [ev("20:00", "presence_on")];
    const off = roomGlance({ ...base, lastSeenAt: at("20:50"), events });
    expect(off).toMatchObject({ online: false, people: true, flag: null });
    expect(roomGlance({ ...base, caps: { ...caps, presence: false }, events: [ev("20:00", "ac_on")] }).flag).toBeNull();
  });
});
