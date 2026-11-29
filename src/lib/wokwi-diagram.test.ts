import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { DOOR_KIT, S3_CONTROLLER, S3_DOOR_KIT, checkConfig, kitConfig, type RoomConfig } from "./room-config";
import { wokwiDiagram } from "./wokwi-diagram";

const key = (c: unknown[]) => `${c[0]}>${c[1]}`;

describe("Wokwi circuit from a setup", () => {
  it("the door kit gives back the hand-made circuit", () => {
    const path = "firmware/door-wokwi/diagram.json";
    if (!existsSync(path)) return;
    const hand = JSON.parse(readFileSync(path, "utf8"));
    const made = wokwiDiagram(DOOR_KIT);
    const sortParts = (ps: { id: string }[]) => [...ps].sort((a, b) => a.id.localeCompare(b.id));
    expect(sortParts(made.parts)).toEqual(sortParts(hand.parts));
    expect(made.connections.map(key).sort()).toEqual(hand.connections.map(key).sort());
  });

  it("has only the parts the room has, wired to the chosen pins", () => {
    const cfg: RoomConfig = {
      presence: { pir: 35 }, lights: { pin: 25 },
      ac: { type: "ir", tx: 26, rx: 36, temp: 24, mode: "cool", fan: "auto" },
      temperature: { type: "dht22", pin: 27 },
    };
    expect(checkConfig("wokwi-door", cfg).errors).toEqual([]);
    const d = wokwiDiagram(cfg);
    expect(d.parts.map((p) => p.id).sort()).toEqual(["ac", "dht", "esp", "irrx", "lights", "pir", "rA", "rL", "remote"]);
    const wires = d.connections.map(key);
    expect(wires).toContain("pir:OUT>esp:35");
    expect(wires).toContain("esp:25>rL:1");
    expect(wires).toContain("esp:26>rA:1");
    expect(wires).toContain("irrx:DAT>esp:VP");       // GPIO 36 is "VP" on the Wokwi board
    expect(wires).toContain("dht:SDA>esp:27");
    expect(wires.some((w) => w.startsWith("keypad") || w.startsWith("oled"))).toBe(false);
  });

  it("every wire ends at a part that exists, and parts don't share a spot", () => {
    for (const cfg of [DOOR_KIT, kitConfig("controller", "esp32-devkit")!, { status_led: { pin: 2, active_low: true } } as RoomConfig]) {
      const d = wokwiDiagram(cfg);
      const ids = new Set([...d.parts.map((p) => p.id), "$serialMonitor"]);
      for (const [a, b] of d.connections) {
        expect(ids.has(a.split(":")[0])).toBe(true);
        expect(ids.has(b.split(":")[0])).toBe(true);
      }
      const spots = d.parts.map((p) => `${p.top},${p.left}`);
      expect(new Set(spots).size).toBe(spots.length);
    }
  });

  it("draws the S3 board (8 MB flash, as the build; no PSRAM, the firmware does not use it) with its own pin names", () => {
    const d = wokwiDiagram(S3_CONTROLLER, "x", "wokwi-s3");
    expect(d.parts[0]).toEqual({ type: "board-esp32-s3-devkitc-1", id: "esp", top: 0, left: 0, attrs: { flashSize: "8" } });
    const wires = d.connections.map(key);
    expect(wires).toContain("esp:TX>$serialMonitor:RX");
    expect(wires).toContain("irrx:VCC>esp:3V3.1");        // the S3 board has 3V3.1 / 3V3.2, no plain 3V3
    expect(wires.some((w) => w.includes("esp:3V3>") || w.endsWith(">esp:3V3"))).toBe(false);
    expect(wires).toContain("esp:4>rA:1");                // IR LED (a white LED stands in)
    expect(wires).toContain("irrx:DAT>esp:5");
  });

  it("draws the colour screen as Wokwi's ILI9341 on the TFT's pins", () => {
    const d = wokwiDiagram(S3_DOOR_KIT, "x", "wokwi-s3");
    expect(d.parts.find((p) => p.id === "tft")?.type).toBe("wokwi-ili9341");
    expect(d.parts.some((p) => p.id === "oled")).toBe(false);
    const wires = d.connections.map(key);
    for (const w of ["tft:SCK>esp:12", "tft:MOSI>esp:11", "tft:CS>esp:10", "tft:D/C>esp:14", "tft:RST>esp:13", "tft:LED>esp:21"])
      expect(wires).toContain(w);
    // no backlight pin: the screen's LED goes to 3.3 V
    const noBl = wokwiDiagram({ display: { type: "st7789", sck: 12, mosi: 11, cs: 10, dc: 14, rst: 13 } }, "x", "wokwi-s3");
    expect(noBl.connections.map(key)).toContain("tft:LED>esp:3V3.1");
  });

  it("S3 circuits: every wire ends at a real part and pin, and parts don't share a spot", () => {
    const S3_PINS = new Set(["3V3.1", "3V3.2", "5V", "GND.1", "GND.2", "GND.3", "GND.4", "TX", "RX", "RST",
      ...[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 35, 36, 37, 38, 39, 40, 41, 42, 45, 46, 47, 48].map(String)]);
    for (const cfg of [S3_DOOR_KIT, S3_CONTROLLER]) {
      expect(checkConfig("wokwi-s3", cfg).errors).toEqual([]);
      const d = wokwiDiagram(cfg, "x", "wokwi-s3");
      const ids = new Set([...d.parts.map((p) => p.id), "$serialMonitor"]);
      for (const [a, b] of d.connections)
        for (const end of [a, b]) {
          const [id, pin] = end.split(":");
          expect(ids.has(id), end).toBe(true);
          if (id === "esp") expect(S3_PINS.has(pin), end).toBe(true);
        }
      const spots = d.parts.map((p) => `${p.top},${p.left}`);
      expect(new Set(spots).size).toBe(spots.length);
    }
  });
});
