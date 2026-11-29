import { describe, expect, it } from "vitest";
import {
  allocate, bestFitRoom, isTaken, maxCapacity, mergeRules, noRoomReason, roomProblem, spreadTimes,
  type AllocRoom, type AllocRule,
} from "./allocate";
import type { BusySlot } from "./types";

const rule: AllocRule = {
  open_time: "08:00:00", close_time: "22:00:00",
  min_duration_mins: 30, max_duration_mins: 120, max_advance_days: 14,
};
const room = (id: string, capacity: number, name = id): AllocRoom => ({ id, name, capacity, status: "active" });
const A = room("a", 8, "Discussion Room A");
const B = room("b", 6, "Discussion Room B");
const T = room("t", 3, "Room T");
const rooms = [A, B, T];
const rules = { a: rule, b: rule, t: rule };
const now = new Date("2026-11-23T12:00:00+08:00");
const want = (people: number, start = "2026-11-23T20:00:00+08:00", mins = 60) => {
  const s = new Date(start);
  return { start: s, end: new Date(s.getTime() + mins * 60_000), participants: people };
};
const busy = (facility_id: string, start: string, end: string, status: BusySlot["status"] = "approved"): BusySlot => ({
  id: `${facility_id}-${start}`, facility_id, start_time: new Date(start).toISOString(), end_time: new Date(end).toISOString(), status,
});

describe("allocate", () => {
  it("gives the smallest room that fits the group", () => {
    expect(allocate(rooms, rules, [], want(3), now).map((r) => r.id)).toEqual(["t", "b", "a"]);
    expect(allocate(rooms, rules, [], want(5), now).map((r) => r.id)).toEqual(["b", "a"]);
    expect(allocate(rooms, rules, [], want(7), now).map((r) => r.id)).toEqual(["a"]);
  });

  it("skips rooms taken at that time, but not ones free again by then", () => {
    const b = [busy("t", "2026-11-23T19:30:00+08:00", "2026-11-23T20:30:00+08:00")];
    expect(allocate(rooms, rules, b, want(2), now)[0].id).toBe("b");
    const ended = [busy("t", "2026-11-23T19:00:00+08:00", "2026-11-23T20:00:00+08:00")];
    expect(allocate(rooms, rules, ended, want(2), now)[0].id).toBe("t");
  });

  it("ignores cancelled and rejected bookings", () => {
    const b = [busy("t", "2026-11-23T20:00:00+08:00", "2026-11-23T21:00:00+08:00", "cancelled")];
    expect(allocate(rooms, rules, b, want(2), now)[0].id).toBe("t");
  });

  it("spreads use between rooms of the same size", () => {
    const twins = [room("x", 6, "X"), room("y", 6, "Y")];
    const r = { x: rule, y: rule };
    expect(allocate(twins, r, [], want(4), now)[0].id).toBe("x");
    const b = [busy("x", "2026-11-23T09:00:00+08:00", "2026-11-23T11:00:00+08:00")];
    expect(allocate(twins, r, b, want(4), now)[0].id).toBe("y");
  });

  it("puts rooms with an urgent problem last, but still offers them", () => {
    const order = allocate(rooms, rules, [], want(2), now, { avoid: new Set(["t"]) });
    expect(order.map((r) => r.id)).toEqual(["b", "a", "t"]);
  });

  it("follows each room's own rules", () => {
    const early = { ...rule, close_time: "20:00:00" };
    expect(allocate(rooms, { ...rules, t: early }, [], want(2), now)[0].id).toBe("b");
    const short = { ...rule, max_duration_mins: 60 };
    expect(allocate(rooms, { ...rules, t: short }, [], want(2, "2026-11-23T20:00:00+08:00", 90), now)[0].id).toBe("b");
    expect(allocate(rooms, { a: rule, b: rule }, [], want(2), now).map((r) => r.id)).toEqual(["b", "a"]);
    expect(allocate([{ ...T, status: "maintenance" }, B], rules, [], want(2), now)[0].id).toBe("b");
  });

  it("finds nothing in the past or past the booking window", () => {
    expect(allocate(rooms, rules, [], want(2, "2026-11-23T11:00:00+08:00"), now)).toEqual([]);
    expect(allocate(rooms, rules, [], want(2, "2026-12-20T10:00:00+08:00"), now)).toEqual([]);
  });
});

describe("roomProblem", () => {
  it("names the first rule a request breaks", () => {
    expect(roomProblem(T, rule, want(4), now)).toBe("size");
    expect(roomProblem(T, rule, want(2, "2026-11-23T21:30:00+08:00"), now)).toBe("hours");
    expect(roomProblem(T, rule, want(2, "2026-11-23T07:30:00+08:00"), new Date("2026-11-23T06:00:00+08:00"))).toBe("hours");
    expect(roomProblem(T, rule, want(2, "2026-11-23T20:00:00+08:00", 15), now)).toBe("length");
    expect(roomProblem(T, undefined, want(2), now)).toBe("rules");
    expect(roomProblem(T, rule, want(2), now)).toBeNull();
  });
});

describe("isTaken", () => {
  it("treats touching bookings as free", () => {
    const b = [busy("a", "2026-11-23T21:00:00+08:00", "2026-11-23T22:00:00+08:00")];
    expect(isTaken("a", b, want(2))).toBe(false);
    expect(isTaken("a", b, want(2, "2026-11-23T20:30:00+08:00"))).toBe(true);
  });
});

describe("noRoomReason", () => {
  it("says the group is too big before anything else", () => {
    expect(noRoomReason(rooms, rules, [], want(9), now)).toContain("holds 8");
  });
  it("says when everything that fits is taken", () => {
    const b = [busy("a", "2026-11-23T20:00:00+08:00", "2026-11-23T21:00:00+08:00")];
    expect(noRoomReason(rooms, rules, b, want(7), now)).toContain("taken");
  });
  it("says when nothing is open then", () => {
    expect(noRoomReason(rooms, rules, [], want(2, "2026-11-23T21:30:00+08:00"), now)).toContain("open");
  });
});

describe("mergeRules", () => {
  it("offers the widest hours, lengths and window of the rooms", () => {
    const m = mergeRules([
      { ...rule, slot_minutes: 60 },
      { ...rule, open_time: "09:00:00", close_time: "23:00:00", slot_minutes: 30, min_duration_mins: 60, max_duration_mins: 180, max_advance_days: 7 },
    ]);
    expect(m).toEqual({
      open_time: "08:00:00", close_time: "23:00:00", slot_minutes: 30,
      min_duration_mins: 30, max_duration_mins: 180, max_advance_days: 14,
    });
    expect(mergeRules([null, undefined])).toBeNull();
  });
});

describe("bestFitRoom and maxCapacity", () => {
  it("picks the smallest that fits, else the biggest", () => {
    expect(bestFitRoom(rooms, 4)?.id).toBe("b");
    expect(bestFitRoom(rooms, 1)?.id).toBe("t");
    expect(bestFitRoom(rooms, 20)?.id).toBe("a");
    expect(bestFitRoom([], 2)).toBeNull();
    expect(maxCapacity(rooms)).toBe(8);
  });
});

describe("spreadTimes", () => {
  it("drops the same hour in another room", () => {
    const at = (h: number, id: string) => ({
      id, start: new Date(`2026-11-23T${h}:00:00+08:00`), end: new Date(`2026-11-23T${h + 1}:00:00+08:00`),
    });
    const out = spreadTimes([at(20, "a"), at(20, "b"), at(21, "a"), at(18, "t")], 3);
    expect(out.map((s) => s.id)).toEqual(["a", "a", "t"]);
  });
});
