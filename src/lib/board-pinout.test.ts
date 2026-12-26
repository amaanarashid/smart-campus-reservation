import { describe, expect, it } from "vitest";
import { BOARDS, S3_REAL_DOOR_KIT, kitConfig, type Board } from "./room-config";
import { PINOUTS, pinStates, wireLabel } from "./board-pinout";

describe("board pictures", () => {
  it("every pin a part may use is on its board's picture (header or on-board)", () => {
    for (const b of Object.keys(BOARDS) as Board[]) {
      const po = PINOUTS[b];
      const shown = new Set<number>([...po.left, ...po.right, ...(po.onboard ?? []).map((o) => o.pin)].filter((p): p is number => typeof p === "number"));
      for (const p of BOARDS[b].pins) expect(shown.has(p), `${b} GPIO ${p}`).toBe(true);
    }
  });
  it("no GPIO is printed twice on a header", () => {
    for (const b of Object.keys(BOARDS) as Board[]) {
      const g = [...PINOUTS[b].left, ...PINOUTS[b].right].filter((p) => typeof p === "number");
      expect(new Set(g).size, b).toBe(g.length);
    }
  });
  it("the S3 board has 2 x 22 pins, the 38-pin DevKit 2 x 19, the CAM 2 x 8", () => {
    expect([PINOUTS["esp32-s3"].left.length, PINOUTS["esp32-s3"].right.length]).toEqual([22, 22]);
    expect([PINOUTS["esp32-devkit"].left.length, PINOUTS["esp32-devkit"].right.length]).toEqual([19, 19]);
    expect([PINOUTS["esp32-cam"].left.length, PINOUTS["esp32-cam"].right.length]).toEqual([8, 8]);
  });
});

describe("pin states", () => {
  it("marks the real S3 door kit's pins with their part", () => {
    const st = pinStates("esp32-s3", S3_REAL_DOOR_KIT);
    expect(st.get(16)).toEqual({ kind: "used", part: "lock", label: "Servo", clash: false });
    expect(st.get(47)).toMatchObject({ kind: "used", part: "keypad", label: "Key C1" });
    expect(st.get(12)).toMatchObject({ kind: "used", part: "display", label: "Screen SCK" });
    expect(st.get(5)).toMatchObject({ kind: "used", part: "ac", label: "IR receiver" });
    expect(st.get(15)).toEqual({ kind: "free" });             // the Wokwi occupants switch is not on the real board
    expect(st.get(35)).toEqual({ kind: "reserved" });         // octal PSRAM
    expect(st.get("5V")).toEqual({ kind: "power", text: "5V" });
  });
  it("flags two parts on one pin", () => {
    const st = pinStates("esp32-devkit", { buzzer: { pin: 5 }, lights: { pin: 5 } });
    expect(st.get(5)).toMatchObject({ kind: "used", clash: true });
  });
  it("every kit fits its board's picture", () => {
    for (const b of Object.keys(BOARDS) as Board[])
      for (const k of ["door", "controller"] as const) {
        const cfg = kitConfig(k, b);
        if (!cfg) continue;
        const st = pinStates(b, cfg);
        const used = [...st.values()].filter((s) => s.kind === "used").length;
        expect(used, `${k} on ${b}`).toBeGreaterThan(0);
      }
  });
  it("short wire labels", () => {
    expect(wireLabel("keypad", "column 4")).toBe("Key C4");
    expect(wireLabel("display", "MOSI (SDA)")).toBe("Screen MOSI");
    expect(wireLabel("presence", "PIR")).toBe("Motion (PIR)");
  });
});
