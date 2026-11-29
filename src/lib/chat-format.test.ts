import { describe, it, expect } from "vitest";
import { formatReply, spans } from "./chat-format";

describe("chat replies - plain text", () => {
  it("one sentence is one paragraph", () => {
    expect(formatReply("You have no missed bookings right now.")).toEqual([
      { kind: "p", spans: [{ text: "You have no missed bookings right now." }] },
    ]);
  });

  it("blank lines split paragraphs; single line breaks join", () => {
    const b = formatReply("First line\nstill first.\n\nSecond.");
    expect(b.map((x) => x.kind)).toEqual(["p", "p"]);
    expect(b[0]).toEqual({ kind: "p", spans: [{ text: "First line still first." }] });
  });

  it("**bold** becomes a bold span, nothing else is treated as markup", () => {
    expect(spans("Room **A** is <b>free</b>")).toEqual([
      { text: "Room " }, { text: "A", bold: true }, { text: " is <b>free</b>" },
    ]);
  });
});

describe("chat replies - room rows from the server", () => {
  it("title + one row per room, with a tone for each", () => {
    const b = formatReply("Today (Thu 26 Nov) at 3:00 pm:\nCourt 1: Free\nCourt 2: Not free\nCourt 3: No free time");
    expect(b).toEqual([{
      kind: "rows", title: "Today (Thu 26 Nov) at 3:00 pm",
      rows: [
        { label: "Court 1", value: "Free", tone: "free" },
        { label: "Court 2", value: "Not free", tone: "busy" },
        { label: "Court 3", value: "No free time", tone: "none" },
      ],
    }]);
  });

  it("free windows keep their times; Malay rows work too", () => {
    const b = formatReply("Esok (Jum 27 Nov):\nBilik A: Kosong 3:00ptg - 5:00ptg\nBilik B: Tidak kosong\nBilik C: Tiada masa kosong");
    expect(b[0].kind).toBe("rows");
    if (b[0].kind !== "rows") return;
    expect(b[0].rows.map((r) => r.tone)).toEqual(["free", "busy", "none"]);
    expect(b[0].rows[0].value).toBe("Kosong 3:00ptg - 5:00ptg");
  });

  it("text after the rows stays a paragraph (or a list)", () => {
    const b = formatReply("Today:\nRoom A: Not free\nRoom B: Not free\nBest alternatives: Room A tomorrow, 3:00 pm to 4:00 pm; Room B tomorrow, 5:00 pm to 6:00 pm.");
    expect(b.map((x) => x.kind)).toEqual(["rows", "list"]);
  });

  it("a rule line with times is not mistaken for a row", () => {
    expect(formatReply("Court 1 (Badminton): open 08:00 to 22:00, bookings of 60 to 120 minutes.")[0].kind).toBe("p");
  });
});

describe("chat replies - lists", () => {
  it("'Lead: a; b; c.' after a sentence becomes sentence + list", () => {
    const b = formatReply("Court 1 is not free today at 3:00 pm for 60 minutes. Best alternatives: Court 2 today, 3:00 pm to 4:00 pm (off-peak, likely quieter); Court 1 today, 4:00 pm to 5:00 pm.");
    expect(b).toEqual([
      { kind: "p", spans: [{ text: "Court 1 is not free today at 3:00 pm for 60 minutes." }] },
      {
        kind: "list", lead: [{ text: "Best alternatives:" }],
        items: [[{ text: "Court 2 today, 3:00 pm to 4:00 pm (off-peak, likely quieter)" }], [{ text: "Court 1 today, 4:00 pm to 5:00 pm" }]],
      },
    ]);
  });

  it("upcoming bookings split into items", () => {
    const b = formatReply("Your upcoming bookings: Room A today, 3:00 pm to 4:00 pm, approved; Court 1 tomorrow, 9:00 am to 10:00 am, waiting for approval.");
    expect(b).toHaveLength(1);
    expect(b[0].kind === "list" && b[0].items.length).toBe(2);
  });

  it("bullet lines, with the line before as the lead", () => {
    const b = formatReply("Try asking:\n- Is the futsal court free tomorrow evening?\n- When is my next booking?\n\nOr in Malay.");
    expect(b[0]).toEqual({
      kind: "list", lead: [{ text: "Try asking:" }],
      items: [[{ text: "Is the futsal court free tomorrow evening?" }], [{ text: "When is my next booking?" }]],
    });
    expect(b[1].kind).toBe("p");
  });

  it("numbered lines are a list too", () => {
    expect(formatReply("1. First\n2. Second")[0]).toEqual({ kind: "list", lead: null, items: [[{ text: "First" }], [{ text: "Second" }]] });
  });
});
