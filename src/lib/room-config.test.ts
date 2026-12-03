import { describe, expect, it } from "vitest";
import {
  BOARDS, DOOR_KIT, KITS, S3_CONTROLLER, S3_DOOR_KIT, applyIrLearned, capabilities, defaultConfig, defaultPart, defaultScreen,
  checkConfig, isSim, kitConfig, kitsFor, parseConfig, parseReport, partProblems, pinUses, type Board, type RoomConfig,
  S3_REAL_DOOR_KIT,
} from "./room-config";

describe("kits", () => {
  it("every kit is valid on every board it lists", () => {
    for (const k of KITS)
      for (const [board, cfg] of Object.entries(k.configs)) {
        const r = checkConfig(board as Board, cfg!);
        expect(r.errors, `${k.id} on ${board}`).toEqual([]);
      }
  });
  it("matches the Wokwi circuit pins", () => {
    expect(DOOR_KIT.lock).toEqual({ servo: 18, door: 4 });
    expect(DOOR_KIT.keypad).toEqual({ rows: [13, 16, 14, 27], cols: [26, 25, 33, 32] });
    expect(DOOR_KIT.ring).toEqual({ pin: 12, pixels: 16 });
  });
  it("real S3 door kit: bench keypad column order, no Wokwi occupants switch", () => {
    expect(S3_REAL_DOOR_KIT.keypad).toEqual({ rows: [1, 2, 42, 41], cols: [47, 39, 38, 40] });
    expect(S3_REAL_DOOR_KIT.presence).toEqual({ pir: 7 });
    expect(S3_DOOR_KIT.keypad?.cols).toEqual([40, 39, 38, 47]);   // Wokwi unchanged
  });
  it("offers only kits that fit the board", () => {
    expect(kitsFor("esp32-cam").map((k) => k.id)).toEqual(["controller"]);
    expect(kitsFor("wokwi-door").map((k) => k.id)).toEqual(["door"]);
    expect(kitsFor("esp32-devkit").map((k) => k.id)).toEqual(["door", "controller"]);
    expect(kitsFor("wokwi-s3").map((k) => k.id)).toEqual(["door", "controller"]);
    expect(kitsFor("esp32-s3").map((k) => k.id)).toEqual(["door", "controller"]);
  });
  it("hands out copies, not the template", () => {
    const a = kitConfig("door", "wokwi-door")!;
    a.lock!.servo = 99;
    expect(DOOR_KIT.lock!.servo).toBe(18);
  });
});

describe("pin checks", () => {
  it("refuses pins the ESP32-CAM camera uses", () => {
    const r = checkConfig("esp32-cam", { lights: { pin: 21 } });
    expect(r.errors.join(" ")).toMatch(/GPIO 21 is not free on the ESP32-CAM/);
  });
  it("refuses a pin used twice", () => {
    const r = checkConfig("esp32-cam", { lights: { pin: 13 }, presence: { pir: 13 } });
    expect(r.errors.join(" ")).toMatch(/GPIO 13 is used twice/);
  });
  it("refuses outputs on input-only pins, allows sensors there", () => {
    expect(checkConfig("esp32-devkit", { lights: { pin: 34 } }).errors.join(" ")).toMatch(/can only read/);
    expect(checkConfig("esp32-devkit", { presence: { pir: 34 } }).errors).toEqual([]);
    expect(checkConfig("esp32-devkit", { lock: { servo: 18, door: 35 } }).errors.join(" ")).toMatch(/no pull-up/);
  });
  it("warns about start-up pins, except a plain output on 12", () => {
    expect(checkConfig("esp32-cam", { lights: { pin: 12 } }).warnings).toEqual([expect.stringMatching(/motion sensor/)]);
    expect(checkConfig("esp32-cam", { presence: { pir: 12 } }).warnings.join(" ")).toMatch(/GPIO 12 must be low/);
    expect(checkConfig("esp32-cam", { temperature: { type: "dht22", pin: 2 } }).warnings.join(" ")).toMatch(/installing firmware/);
  });
  it("needs a lock for a keypad and 4x4 pins", () => {
    const r = checkConfig("esp32-devkit", { keypad: { rows: [13, 16, 14], cols: [26, 25, 33, 32] } });
    expect(r.errors.join(" ")).toMatch(/4 row pins/);
    expect(r.errors.join(" ")).toMatch(/add the door lock/);
  });
  it("checks the air-con settings", () => {
    const bad: RoomConfig = { ac: { type: "ir", tx: 14, temp: 40, mode: "cool", fan: "auto", protocol: "daikin;" } };
    const r = checkConfig("esp32-cam", bad);
    expect(r.errors.join(" ")).toMatch(/16 to 30/);
    expect(r.errors.join(" ")).toMatch(/Unknown air-con make/);
    const unset = checkConfig("esp32-cam", { ac: { type: "ir", tx: 14, rx: 15, temp: 24, mode: "cool", fan: "auto" } });
    expect(unset.warnings.join(" ")).toMatch(/Learn/);
  });
  it("lists every pin with its use", () => {
    expect(pinUses(DOOR_KIT)).toHaveLength(2 + 8 + 2 + 2 + 1 + 2 + 1 + 1 + 1);
    expect(new Set(pinUses(DOOR_KIT).map((u) => u.pin)).size).toBe(20);
  });
  it("board tables never offer flash, PSRAM, USB, serial or S3 strapping pins", () => {
    for (const b of Object.values(BOARDS)) {
      const taken = b.chip === "esp32s3"
        ? [0, 3, 19, 20, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 43, 44, 45, 46]   // N16R8: octal PSRAM on 33-37
        : [1, 3, 6, 7, 8, 9, 10, 11];
      for (const p of taken) expect(b.pins, `${b.label} GPIO ${p}`).not.toContain(p);
    }
  });
});

describe("capabilities", () => {
  it("treats a device with no stored config as the door kit", () => {
    expect(capabilities(null)).toMatchObject({ door: true, checkIn: true, message: true, ac: "relay", acReady: true });
  });
  it("a room controller has no door, so check-in moves to the app", () => {
    const c = capabilities(kitConfig("controller", "esp32-cam"));
    expect(c).toMatchObject({ door: false, checkIn: false, message: false, lights: true, ac: "ir", irLearn: true, acReady: false });
  });
  it("IR air-con is ready once the make is known", () => {
    const cfg = kitConfig("controller", "esp32-cam")!;
    if (cfg.ac?.type === "ir") cfg.ac.protocol = "DAIKIN";
    expect(capabilities(cfg).acReady).toBe(true);
  });
});

describe("reading configs and reports from outside", () => {
  it("round-trips a kit and drops unknown keys", () => {
    const cfg = kitConfig("controller", "esp32-cam")!;
    expect(parseConfig(JSON.parse(JSON.stringify({ ...cfg, camera: { x: 1 } })))).toEqual(cfg);
    expect(parseConfig(JSON.parse(JSON.stringify(DOOR_KIT)))).toEqual(DOOR_KIT);
  });
  it("turns bad pin values into errors, not crashes", () => {
    const c = parseConfig({ lights: { pin: "17" } })!;
    expect(checkConfig("esp32-devkit", c).errors.join(" ")).toMatch(/needs a pin number/);
    expect(parseConfig(null)).toBeNull();
    expect(parseConfig([1])).toBeNull();
  });
  it("keeps only known report fields", () => {
    const r = parseReport({ board: "esp32-cam", firmware: "2.0.0", i2c: [60, 999, "x"], parts: { lights: "ok", ac: "weird", foo: "ok" },
      ir: { protocol: "DAIKIN", model: 1, raw_on: true }, config_version: 3 }, "wokwi-door");
    expect(r).toEqual({ board: "esp32-cam", firmware: "2.0.0", i2c: [60], parts: { lights: "ok" }, config_version: 3,
      ir: { protocol: "DAIKIN", model: 1, raw_on: true } });
    expect(parseReport("nope", "esp32-devkit")).toEqual({ board: "esp32-devkit" });
  });
  it("names parts that are configured but not working", () => {
    const cfg: RoomConfig = { lights: { pin: 12 }, temperature: { type: "dht22", pin: 2 } };
    expect(partProblems(cfg, { board: "esp32-cam", parts: { lights: "ok", temperature: "missing", display: "missing" } }))
      .toEqual(["Temperature sensor: not found. Check the wiring."]);
  });
});

describe("default setups", () => {
  it("a door kit where the board can take it, the room controller on an ESP32-CAM", () => {
    expect(defaultConfig("wokwi-door")).toEqual(DOOR_KIT);
    expect(defaultConfig("esp32-devkit")).toEqual(DOOR_KIT);
    expect(defaultConfig("esp32-cam")).toEqual(kitConfig("controller", "esp32-cam"));
  });
});

describe("learning the air-con remote", () => {
  const cam = () => kitConfig("controller", "esp32-cam");
  it("saves a recognised make and model", () => {
    const next = applyIrLearned(cam(), { protocol: "DAIKIN", model: 1, temp: 22 });
    expect(next?.ac).toMatchObject({ type: "ir", protocol: "DAIKIN", model: 1, temp: 24 });
  });
  it("uses a recorded signal only once both on and off are recorded", () => {
    expect(applyIrLearned(cam(), { protocol: "RAW", raw_on: true, raw_off: false })).toBeNull();
    expect(applyIrLearned(cam(), { protocol: "RAW", raw_on: true, raw_off: true })?.ac).toMatchObject({ protocol: "RAW" });
  });
  it("ignores rooms without IR, junk, and no-change", () => {
    expect(applyIrLearned(DOOR_KIT, { protocol: "DAIKIN" })).toBeNull();
    expect(applyIrLearned(cam(), { protocol: "x; drop" })).toBeNull();
    expect(applyIrLearned(cam(), null)).toBeNull();
    const once = applyIrLearned(cam(), { protocol: "GREE" })!;
    expect(applyIrLearned(once, { protocol: "GREE" })).toBeNull();
  });
});

describe("ESP32-S3 (Wokwi) and the colour screen", () => {
  it("is a simulated board with the S3 pin rules", () => {
    expect(isSim("wokwi-s3")).toBe(true);
    expect(isSim("wokwi-door")).toBe(true);
    expect(isSim("esp32-devkit")).toBe(false);
    // 34-39 are plain pins on the S3 (only 38 and 39 are free on an N16R8)
    expect(checkConfig("wokwi-s3", { lights: { pin: 38 }, leds: { ok: 39, no: 40 } }).errors).toEqual([]);
    // and the ESP32's start-up pin warnings don't apply
    expect(checkConfig("wokwi-s3", { lights: { pin: 2 }, presence: { pir: 12 } }).warnings.join(" ")).not.toMatch(/start/);
    expect(checkConfig("wokwi-s3", { lights: { pin: 35 } }).errors.join(" ")).toMatch(/GPIO 35 is not free on the Simulated ESP32-S3/);
  });
  it("both S3 kits use the colour screen and IR with its receiver", () => {
    for (const kit of [S3_DOOR_KIT, S3_CONTROLLER]) {
      expect(kit.display?.type).toBe("st7789");
      expect(kit.ac).toMatchObject({ type: "ir", tx: 4, rx: 5 });
      expect(capabilities(kit)).toMatchObject({ message: true, ac: "ir", irLearn: true });
    }
    expect(capabilities(S3_DOOR_KIT).checkIn).toBe(true);
    expect(capabilities(S3_CONTROLLER).checkIn).toBe(false);
  });
  it("the S3 door kit fits in the firmware's setup slot", () => {
    for (const kit of [S3_DOOR_KIT, S3_CONTROLLER]) expect(JSON.stringify(kit).length).toBeLessThanOrEqual(1024);
    expect(new Set(pinUses(S3_DOOR_KIT).map((u) => u.pin)).size).toBe(pinUses(S3_DOOR_KIT).length);
  });
  it("lists the TFT's pins, backlight optional", () => {
    const tft = { type: "st7789", sck: 12, mosi: 11, cs: 10, dc: 14, rst: 13 } as const;
    expect(pinUses({ display: tft }).map((u) => u.pin)).toEqual([12, 11, 10, 14, 13]);
    expect(pinUses({ display: { ...tft, bl: 21 } })).toHaveLength(6);
    expect(checkConfig("wokwi-s3", { display: { ...tft, cs: 12 } }).errors.join(" ")).toMatch(/GPIO 12 is used twice/);
    expect(checkConfig("wokwi-s3", { display: { ...tft, dc: Number.NaN } }).errors.join(" ")).toMatch(/needs a pin number/);
  });
  it("reads both screen types, and old setups as the OLED", () => {
    expect(parseConfig({ display: { sda: 21, scl: 22 } })!.display).toEqual({ sda: 21, scl: 22 });
    expect(parseConfig({ display: { type: "ssd1306", sda: 8, scl: 9 } })!.display).toEqual({ type: "ssd1306", sda: 8, scl: 9 });
    expect(parseConfig({ display: { type: "st7789", sck: 12, mosi: 11, cs: 10, dc: 14, rst: 13, bl: 21, x: 1 } })!.display)
      .toEqual({ type: "st7789", sck: 12, mosi: 11, cs: 10, dc: 14, rst: 13, bl: 21 });
    expect(parseConfig({ display: { type: "hologram", pin: 1 } })!.display).toBeUndefined();
  });
  it("a fresh screen of either type is valid on every board", () => {
    for (const b of Object.keys(BOARDS) as Board[])
      for (const t of ["ssd1306", "st7789"] as const)
        expect(checkConfig(b, { display: defaultScreen(b, t) }).errors, `${t} on ${b}`).toEqual([]);
  });
  it("every part can be switched on, on the S3, with valid pins", () => {
    for (const part of ["lock", "keypad", "display", "leds", "buzzer", "presence", "lights", "ac", "temperature", "ring", "status_led"] as const) {
      const v = defaultPart("wokwi-s3", part);
      expect(v, part).toBeDefined();
      const cfg = { [part]: v } as RoomConfig;
      if (part === "keypad") cfg.lock = defaultPart("wokwi-s3", "lock") as RoomConfig["lock"];
      expect(checkConfig("wokwi-s3", cfg).errors, part).toEqual([]);
    }
  });
  it("defaults to the S3 door kit", () => {
    expect(defaultConfig("wokwi-s3")).toEqual(S3_DOOR_KIT);
  });
  it("the real S3 has the same pins and kits, without the Wokwi occupants switch (keypad columns per the bench)", () => {
    expect(BOARDS["esp32-s3"].pins).toEqual(BOARDS["wokwi-s3"].pins);
    expect(isSim("esp32-s3")).toBe(false);
    const door = kitConfig("door", "esp32-s3")!;
    expect(door.presence).toEqual({ pir: 7 });
    expect({ ...door, presence: S3_DOOR_KIT.presence, keypad: S3_DOOR_KIT.keypad }).toEqual(S3_DOOR_KIT);
    expect(kitConfig("controller", "esp32-s3")!.presence).toEqual({ pir: 7 });
    for (const k of ["door", "controller"] as const) expect(checkConfig("esp32-s3", kitConfig(k, "esp32-s3")!).errors).toEqual([]);
  });
});
