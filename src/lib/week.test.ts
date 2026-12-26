import { describe, expect, it } from "vitest";
import { dayLevel, hourRange, pickerWeeks, placeWeek, weekLabel, weekStart } from "./week";

const b = (id: string, day: string, from: string, to: string, endDay = day) =>
  ({ id, start_time: `${day}T${from}:00+08:00`, end_time: `${endDay}T${to}:00+08:00` });

describe("weekStart", () => {
  it("is the Monday, for every day of the week", () => {
    for (const d of ["2026-12-21", "2026-12-24", "2026-12-26", "2026-12-27"]) expect(weekStart(d)).toBe("2026-12-21");
    expect(weekStart("2026-12-28")).toBe("2026-12-28");
  });
  it("crosses the new year", () => expect(weekStart("2027-01-02")).toBe("2026-12-28"));
});

describe("weekLabel", () => {
  it("names the month once, or both months", () => {
    expect(weekLabel("2026-12-21")).toBe("21 - 27 Dec");
    expect(weekLabel("2026-12-28")).toBe("28 Dec - 3 Jan");
  });
});

describe("hourRange", () => {
  it("shows the working day, and stretches for early and late bookings", () => {
    expect(hourRange([])).toEqual({ from: 9, to: 18 });
    expect(hourRange([b("a", "2026-12-22", "07:30", "08:30"), b("c", "2026-12-23", "20:00", "21:30")])).toEqual({ from: 7, to: 22 });
  });
  it("handles a booking that ends at midnight", () => {
    expect(hourRange([b("a", "2026-12-22", "22:00", "00:00", "2026-12-23")]).to).toBe(24);
  });
});

describe("placeWeek", () => {
  it("puts bookings on their Malaysia day, whatever the UTC date is", () => {
    // 7 am in Malaysia is still the day before in UTC
    const early = { id: "a", start_time: "2026-12-21T23:00:00Z", end_time: "2026-12-22T00:00:00Z" };
    expect(placeWeek([early], "2026-12-21")[0]).toMatchObject({ day: "2026-12-22", from: 7, to: 8 });
  });
  it("leaves out other weeks", () => {
    expect(placeWeek([b("a", "2026-12-28", "10:00", "11:00")], "2026-12-21")).toEqual([]);
  });
  it("puts overlapping bookings side by side and back-to-back ones full width", () => {
    const p = placeWeek([
      b("a", "2026-12-22", "10:00", "12:00"), b("c", "2026-12-22", "11:00", "13:00"), b("d", "2026-12-22", "12:00", "13:00"),
      b("e", "2026-12-22", "13:00", "14:00"),
    ], "2026-12-21");
    expect(p.map((x) => [x.item.id, x.lane, x.lanes])).toEqual([["a", 0, 2], ["c", 1, 2], ["d", 0, 2], ["e", 0, 1]]);
  });
});

describe("dayLevel", () => {
  it("goes from closed to plenty", () => {
    expect([dayLevel(0, 0), dayLevel(0, 10), dayLevel(3, 10), dayLevel(5, 10), dayLevel(8, 10)])
      .toEqual(["closed", "full", "few", "some", "plenty"]);
  });
});

describe("pickerWeeks", () => {
  it("covers today to the last bookable day in Mon-Sun rows", () => {
    const rows = pickerWeeks("2026-12-26", 14);           // a Saturday
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual([null, null, null, null, null, "2026-12-26", "2026-12-27"]);
    expect(rows[2]).toEqual(["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", null]);
  });
  it("still shows today when nothing can be booked ahead", () => {
    expect(pickerWeeks("2026-12-26", 0).flat().filter(Boolean)).toEqual(["2026-12-26"]);
  });
});
