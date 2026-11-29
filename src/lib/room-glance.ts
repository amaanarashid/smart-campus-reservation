import { twinReading, type TwinBooking, type TwinEvent } from "./twin-state";
import { AC_KW, LIGHT_KW } from "./energy";
import type { Capabilities } from "./room-config";

/**
 * The small live strip on a manager's room card: what the room's device last
 * reported (people, lights, air-con, power draw) plus one warning when that
 * does not match the bookings. Read-only; the full tiles and the remote
 * control stay on the room page (facility-detail.tsx). Pure, so it is tested.
 *
 * Warnings only fire while the device is online - old readings from a board
 * that went quiet are not evidence of anything.
 */
export type GlanceFlag = "unbooked_use" | "power_empty" | "booked_empty";

export const FLAG_TEXT: Record<GlanceFlag, string> = {
  unbooked_use: "In use, not booked",
  power_empty: "Power on, room empty",
  booked_empty: "Booked, nobody there",
};

/** People may arrive early: check-in opens 15 min before the start. */
export const ARRIVE_EARLY_MS = 15 * 60_000;
/** The air-con pre-cools before a booking, so power is expected this close to one. */
export const PRECOOL_MS = 10 * 60_000;
/** Lights and air-con wait out the device's vacancy timer after people leave. */
export const VACANCY_GRACE_MS = 5 * 60_000;
/** A booked room counts as empty once nobody has shown up for this long. */
export const NOBODY_AFTER_MS = 10 * 60_000;

export interface RoomGlance {
  online: boolean;
  /** null = the room has no part for it, so the card leaves it out */
  people: boolean | null;
  lights: boolean | null;
  ac: boolean | null;
  kw: number;
  flag: GlanceFlag | null;
}

export function roomGlance(opts: {
  events: TwinEvent[];        // newest first; presence / lights / air-con events are enough
  bookings: TwinBooking[];    // this room's bookings around now (approved + pending)
  caps: Pick<Capabilities, "presence" | "lights" | "ac">;
  lastSeenAt: string | null;
  now: Date;
}): RoomGlance {
  const t = opts.now.getTime();
  const r = twinReading({
    events: opts.events, bookings: opts.bookings, facilityActive: true,
    hasDevice: true, lastSeenAt: opts.lastSeenAt, now: opts.now,
  });
  const people = opts.caps.presence ? r.people : null;
  const lights = opts.caps.lights ? r.lights : null;
  const ac = opts.caps.ac ? r.ac : null;
  const kw = (lights ? LIGHT_KW : 0) + (ac ? AC_KW : 0);

  const startsWithin = (ms: number) => opts.bookings.some((b) =>
    (b.status === "approved" || b.status === "pending") &&
    new Date(b.start_time).getTime() > t && new Date(b.start_time).getTime() - t <= ms);
  const presenceAt = opts.events.find((e) => e.kind === "presence_on" || e.kind === "presence_off")?.at;
  const quietFor = (ms: number) => !presenceAt || t - new Date(presenceAt).getTime() >= ms;

  let flag: GlanceFlag | null = null;
  if (r.online && people !== null) {
    if (people && !r.running && !startsWithin(ARRIVE_EARLY_MS)) flag = "unbooked_use";
    else if (!people && r.running && t - new Date(r.running.start_time).getTime() >= NOBODY_AFTER_MS && quietFor(NOBODY_AFTER_MS))
      flag = "booked_empty";
    else if (!people && !r.running && kw > 0 && !startsWithin(PRECOOL_MS) && quietFor(VACANCY_GRACE_MS))
      flag = "power_empty";
  }
  return { online: r.online, people, lights, ac, kw, flag };
}

/** Event kinds the strip needs, newest one of each pair is enough. */
export const GLANCE_PAIRS = [
  ["presence_on", "presence_off"], ["lights_on", "lights_off"], ["ac_on", "ac_off"],
] as const;
