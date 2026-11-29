import { describe, it, expect } from "vitest";
import {
  LIMIT_AT, StrikeRow, activeStrikes, canRelease, releaseDeadline, shortDate,
  strikeBanner, strikeProblem, strikeStatus,
} from "./strikes";

// Every time carries an explicit +08:00 so results do not depend on the machine's timezone.
const MY = (s: string) => new Date(`${s}+08:00`);
const NOW = MY("2026-11-26T15:00:00");

let seq = 0;
const missed = (start: string, over: Partial<StrikeRow> = {}): StrikeRow =>
  ({ id: `r${++seq}`, start_time: `${start}+08:00`, no_show: true, strike_cleared_at: null, ...over });

describe("which no-shows count", () => {
  it("only no-shows from the last 30 days, newest first", () => {
    const rows = [
      missed("2026-11-01T10:00:00"),
      missed("2026-11-20T10:00:00"),
      missed("2026-10-26T14:00:00"),                 // 31 days + 1 h ago: expired
      { ...missed("2026-11-21T10:00:00"), no_show: false },
    ];
    expect(activeStrikes(rows, NOW).map((r) => r.start_time)).toEqual(
      ["2026-11-20T10:00:00+08:00", "2026-11-01T10:00:00+08:00"]);
  });

  it("a strike staff removed, a room block, or a future booking does not count", () => {
    const rows = [
      missed("2026-11-20T10:00:00", { strike_cleared_at: "2026-11-21T09:00:00+08:00" }),
      missed("2026-11-20T12:00:00", { booking_kind: "block" }),
      missed("2026-11-27T10:00:00"),
    ];
    expect(activeStrikes(rows, NOW)).toHaveLength(0);
  });

  it("the 30-day edge: exactly 30 days old has expired", () => {
    expect(activeStrikes([missed("2026-10-27T15:00:00")], NOW)).toHaveLength(0);
    expect(activeStrikes([missed("2026-10-27T15:01:00")], NOW)).toHaveLength(1);
  });
});

describe("status", () => {
  it("0 and 1 strikes: nothing", () => {
    expect(strikeStatus([], NOW)).toEqual({ count: 0, level: "none", limitedUntil: null, nextExpiry: null });
    const one = strikeStatus([missed("2026-11-20T10:00:00")], NOW);
    expect(one.level).toBe("none");
    expect(one.nextExpiry).toEqual(MY("2026-12-20T10:00:00"));
  });

  it("2 strikes: a warning, no limits", () => {
    const st = strikeStatus([missed("2026-11-20T10:00:00"), missed("2026-11-10T10:00:00")], NOW);
    expect(st.level).toBe("warn");
    expect(st.limitedUntil).toBeNull();
  });

  it("3 strikes: limited until the third-newest expires", () => {
    const st = strikeStatus([missed("2026-11-25T10:00:00"), missed("2026-11-20T10:00:00"), missed("2026-11-05T09:00:00")], NOW);
    expect(st.level).toBe("limited");
    expect(st.limitedUntil).toEqual(MY("2026-12-05T09:00:00"));
  });

  it("with 4 strikes the limit holds until the count drops below 3", () => {
    const rows = [missed("2026-11-25T10:00:00"), missed("2026-11-20T10:00:00"), missed("2026-11-10T10:00:00"), missed("2026-11-01T10:00:00")];
    expect(strikeStatus(rows, NOW).limitedUntil).toEqual(MY("2026-12-10T10:00:00"));
    expect(LIMIT_AT).toBe(3);
  });
});

describe("booking while limited (same wording as the database)", () => {
  const limited = strikeStatus([missed("2026-11-25T10:00:00"), missed("2026-11-20T10:00:00"), missed("2026-11-05T09:00:00")], NOW);

  it("not limited: never a problem", () => {
    expect(strikeProblem(strikeStatus([], NOW), MY("2026-12-09T10:00:00"), 5, NOW)).toBeNull();
  });

  it("more than 2 days ahead is refused", () => {
    expect(strikeProblem(limited, MY("2026-11-28T15:01:00"), 0, NOW)).toBe(
      "You missed 3 bookings in the last 30 days, so until 5 Dec you can only book up to 2 days ahead.");
  });

  it("2 days ahead with nothing upcoming is fine", () => {
    expect(strikeProblem(limited, MY("2026-11-28T15:00:00"), 0, NOW)).toBeNull();
  });

  it("a second upcoming booking is refused", () => {
    expect(strikeProblem(limited, MY("2026-11-27T10:00:00"), 1, NOW)).toBe(
      "You missed 3 bookings in the last 30 days, so until 5 Dec you can hold only 1 upcoming booking at a time.");
  });
});

describe("banner", () => {
  it("nothing for 0-1, a warning for 2, the limits for 3", () => {
    expect(strikeBanner(strikeStatus([missed("2026-11-20T10:00:00")], NOW))).toBeNull();
    expect(strikeBanner(strikeStatus([missed("2026-11-20T10:00:00"), missed("2026-11-19T10:00:00")], NOW))?.tone).toBe("warn");
    const b = strikeBanner(strikeStatus([missed("2026-11-25T10:00:00"), missed("2026-11-20T10:00:00"), missed("2026-11-05T09:00:00")], NOW));
    expect(b?.tone).toBe("limited");
    expect(b?.text).toContain("Until 5 Dec");
  });

  it("dates are Malaysian: 23:30 UTC is already the next day", () => {
    expect(shortDate(new Date("2026-12-04T23:30:00Z"))).toBe("5 Dec");
  });
});

describe("Can't make it", () => {
  const b = (start: string, over: Partial<Parameters<typeof canRelease>[0]> = {}) =>
    ({ status: "approved", start_time: `${start}+08:00`, checked_in_at: null, no_show: false, ...over });

  it("deadline is start + grace, or start + 15 min without grace", () => {
    expect(releaseDeadline(MY("2026-11-26T15:00:00"), 10)).toEqual(MY("2026-11-26T15:10:00"));
    expect(releaseDeadline(MY("2026-11-26T15:00:00"), null)).toEqual(MY("2026-11-26T15:15:00"));
  });

  it("allowed before the deadline, even after the start", () => {
    expect(canRelease(b("2026-11-26T16:00:00"), 10, NOW)).toBe(true);
    expect(canRelease(b("2026-11-26T14:55:00"), 10, NOW)).toBe(true);
    expect(canRelease(b("2026-11-26T14:50:00"), 10, NOW)).toBe(false);
    expect(canRelease(b("2026-11-26T14:46:00"), null, NOW)).toBe(true);
  });

  it("not for checked-in, no-show, cancelled or block bookings", () => {
    expect(canRelease(b("2026-11-26T16:00:00", { checked_in_at: "x" }), 10, NOW)).toBe(false);
    expect(canRelease(b("2026-11-26T16:00:00", { no_show: true }), 10, NOW)).toBe(false);
    expect(canRelease(b("2026-11-26T16:00:00", { status: "cancelled" }), 10, NOW)).toBe(false);
    expect(canRelease(b("2026-11-26T16:00:00", { booking_kind: "block" }), 10, NOW)).toBe(false);
    expect(canRelease(b("2026-11-26T16:00:00", { status: "pending" }), 10, NOW)).toBe(true);
  });
});
