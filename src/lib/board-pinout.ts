import { BOARDS, PART_LABEL, pinUses, type Board, type Part, type RoomConfig } from "./room-config";

/**
 * The header pins of each board, as printed on it, for the board picture in
 * Room setup (components/board-diagram.tsx). Top to bottom with the antenna at
 * the top and the USB socket at the bottom; `left` and `right` as seen from
 * the component side. A number is a GPIO; a string is power, ground or reset.
 * Pure, so it is tested against BOARDS: every pin a part may use must be on
 * the picture.
 */
export type HeaderPin = number | "3V3" | "5V" | "GND" | "EN" | "RST" | "VCC";

export interface Pinout {
  name: string;
  left: HeaderPin[];
  right: HeaderPin[];
  /** GPIOs with a fixed job on the board itself (shown under the board) */
  onboard?: { pin: number; label: string }[];
  /** printed names that are not "GPIO n" */
  names?: Record<number, string>;
}

const S3: Pinout = {
  name: "ESP32-S3-DevKitC-1 (N16R8)",
  left: ["3V3", "3V3", "RST", 4, 5, 6, 7, 15, 16, 17, 18, 8, 3, 46, 9, 10, 11, 12, 13, 14, "5V", "GND"],
  right: ["GND", 43, 44, 1, 2, 42, 41, 40, 39, 38, 37, 36, 35, 0, 45, 48, 47, 21, 20, 19, "GND", "GND"],
  onboard: [{ pin: 48, label: "RGB LED" }],
  names: { 43: "TX", 44: "RX" },
};

const DEVKIT: Pinout = {
  name: "ESP32 DevKitC (38 pins)",
  left: ["3V3", "EN", 36, 39, 34, 35, 32, 33, 25, 26, 27, 14, 12, "GND", 13, 9, 10, 11, "5V"],
  right: ["GND", 23, 22, 1, 3, 21, "GND", 19, 18, 5, 17, 16, 4, 0, 2, 15, 8, 7, 6],
  names: { 1: "TX", 3: "RX", 36: "VP", 39: "VN" },
};

const CAM: Pinout = {
  name: "ESP32-CAM (AI-Thinker)",
  left: ["5V", "GND", 12, 13, 15, 14, 2, 4],
  right: ["3V3", 16, 0, "GND", "VCC", 3, 1, "GND"],
  onboard: [{ pin: 33, label: "red LED" }, { pin: 4, label: "flash LED" }],
  names: { 1: "TX", 3: "RX" },
};

export const PINOUTS: Record<Board, Pinout> = {
  "wokwi-door": DEVKIT,
  "wokwi-s3": S3,
  "esp32-s3": S3,
  "esp32-devkit": DEVKIT,
  "esp32-cam": CAM,
};

/** Short name of one wire, for a label beside the pin ("Key R1", "TFT SCK"). */
export function wireLabel(part: Part, what: string): string {
  switch (part) {
    case "lock": return what === "servo" ? "Servo" : "Door switch";
    case "keypad": return `Key ${what.startsWith("row") ? "R" : "C"}${what.replace(/\D/g, "")}`;
    case "display": return `Screen ${what.replace(/ \(.*\)/, "")}`;
    case "leds": return what === "green" ? "Green LED" : "Red LED";
    case "buzzer": return "Buzzer";
    case "presence": return what === "PIR" ? "Motion (PIR)" : "Occupants";
    case "lights": return "Lights relay";
    case "ac": return what === "relay" ? "AC relay" : what === "IR LED" ? "IR LED" : "IR receiver";
    case "temperature": return "DHT22";
    case "ring": return "LED ring";
    case "status_led": return "Status LED";
    default: return PART_LABEL[part];
  }
}

export type PinState =
  | { kind: "power"; text: string }
  | { kind: "used"; part: Part; label: string; clash: boolean }
  | { kind: "free" }
  | { kind: "reserved" };

/** What each header pin is doing with this setup on this board. */
export function pinStates(board: Board, cfg: RoomConfig): Map<HeaderPin, PinState> {
  const out = new Map<HeaderPin, PinState>();
  const free = new Set<number>(BOARDS[board].pins);
  const uses = pinUses(cfg);
  const po = PINOUTS[board];
  for (const p of [...po.left, ...po.right]) {
    if (typeof p === "string") { out.set(p, { kind: "power", text: p }); continue; }
    const here = uses.filter((u) => u.pin === p);
    if (here.length) out.set(p, { kind: "used", part: here[0].part, label: wireLabel(here[0].part, here[0].what), clash: here.length > 1 });
    else out.set(p, { kind: free.has(p) ? "free" : "reserved" });
  }
  return out;
}
