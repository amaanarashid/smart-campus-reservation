"use client";

import { PART_LABEL, pinUses, type Board, type Part, type RoomConfig } from "@/lib/room-config";
import { PINOUTS, pinStates, wireLabel, type HeaderPin, type PinState } from "@/lib/board-pinout";

export const partColour = (p: Part) => `var(--part-${p})`;

const P = 17;          // pin pitch
const TOP = 84;        // first pin row (the module and antenna sit above)
const XL = 152, XR = 268;
const W = 420;

/**
 * The board as it lies on the desk, with every part's wires on their pins:
 * coloured pins and labels for what is wired, outlined pins that are free,
 * greyed pins the board keeps for itself (flash, PSRAM, USB, serial).
 * Hovering a part (here or in the list) lights up only its pins.
 */
export default function BoardDiagram({ board, config, highlight, onHover }: {
  board: Board;
  config: RoomConfig;
  highlight?: Part | null;
  onHover?: (p: Part | null) => void;
}) {
  const po = PINOUTS[board];
  const states = pinStates(board, config);
  const rows = Math.max(po.left.length, po.right.length);
  const H = TOP + rows * P + 56;
  const used = [...states.values()].filter((s): s is Extract<PinState, { kind: "used" }> => s.kind === "used");
  const summary = used.length
    ? `${po.name}: ${used.map((u) => `${u.label}`).join(", ")}`
    : `${po.name}: nothing wired yet`;

  const pin = (p: HeaderPin, i: number, side: "l" | "r") => {
    const x = side === "l" ? XL : XR;
    const y = TOP + i * P;
    const st = states.get(p) ?? { kind: "reserved" as const };
    const dim = !!highlight && !(st.kind === "used" && st.part === highlight);
    const name = typeof p === "number" ? (po.names?.[p] ?? String(p)) : p;
    const fill = st.kind === "used" ? partColour(st.part)
      : st.kind === "power" ? (p === "GND" ? "var(--foreground)" : "var(--destructive)")
      : st.kind === "free" ? "var(--card)" : "var(--muted)";
    const stroke = st.kind === "used" && st.clash ? "var(--destructive)" : st.kind === "free" ? "var(--muted-foreground)" : "var(--border)";
    const enter = st.kind === "used" && onHover ? () => onHover(st.part) : undefined;
    const lx = side === "l" ? x - 22 : x + 22;
    return (
      <g key={`${side}${i}`} opacity={dim ? 0.25 : 1} onMouseEnter={enter} onMouseLeave={enter && (() => onHover?.(null))}
        style={{ transition: "opacity 150ms", cursor: enter ? "default" : undefined }}>
        <circle cx={x} cy={y} r={5.5} fill={fill} stroke={stroke} strokeWidth={st.kind === "used" && st.clash ? 2.5 : 1.2}
          opacity={st.kind === "reserved" ? 0.6 : 1} />
        <text x={side === "l" ? x + 10 : x - 10} y={y + 3.5} fontSize={10} textAnchor={side === "l" ? "start" : "end"}
          fontFamily="ui-monospace, monospace" fill={st.kind === "reserved" ? "var(--muted-foreground)" : "var(--foreground)"}
          opacity={st.kind === "reserved" ? 0.6 : 1}>{name}</text>
        {st.kind === "used" && (() => {
          const tw = st.label.length * 6.4 + 14;
          const px = side === "l" ? lx - tw : lx;
          return (
            <>
              <line x1={side === "l" ? x - 5 : x + 5} y1={y} x2={lx} y2={y} stroke={partColour(st.part)} strokeWidth={1.5} />
              <rect x={px} y={y - 8} width={tw} height={16} rx={8} fill={partColour(st.part)} />
              <text x={px + tw / 2} y={y + 4} fontSize={11} fontWeight={600} textAnchor="middle" fill="var(--part-ink)">
                {st.label}
              </text>
              {st.clash && <title>Two parts on one pin</title>}
            </>
          );
        })()}
      </g>
    );
  };

  return (
    <figure className="space-y-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="mx-auto w-full max-w-[420px]" role="img" aria-label={summary}>
        {/* the board */}
        <rect x={138} y={16} width={144} height={H - 34} rx={10} fill="var(--accent)" stroke="var(--border)" />
        {/* module with its antenna */}
        <rect x={170} y={24} width={80} height={board === "esp32-cam" ? 40 : 46} rx={4} fill="var(--muted)" stroke="var(--border)" />
        <path d={`M180 32 h10 v8 h10 v-8 h10 v8 h10 v-8 h10`} fill="none" stroke="var(--muted-foreground)" strokeWidth={1.2} />
        <text x={210} y={62} fontSize={10} fontWeight={700} textAnchor="middle" fill="var(--foreground)">
          {board === "esp32-cam" ? "ESP32-CAM" : po.name.startsWith("ESP32-S3") ? "ESP32-S3" : "ESP32"}
        </text>
        {/* USB socket */}
        <rect x={194} y={H - 30} width={32} height={16} rx={3} fill="var(--muted)" stroke="var(--muted-foreground)" />
        <text x={210} y={H - 36} fontSize={8} textAnchor="middle" fill="var(--muted-foreground)">USB</text>
        {po.left.map((p, i) => pin(p, i, "l"))}
        {po.right.map((p, i) => pin(p, i, "r"))}
      </svg>
      <figcaption className="space-y-1.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full border border-muted-foreground bg-card" /> free</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full border border-border bg-muted" /> used by the board</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-destructive" /> power</span>
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full bg-foreground" /> ground</span>
        </div>
        <p className="text-center">{po.name}, antenna at the top, seen from the side with the chip.</p>
        {po.onboard?.map((o) => {
          const u = pinUses(config).find((x) => x.pin === o.pin);
          return (
            <p key={o.pin} className="text-center">
              GPIO {o.pin} is also the board&apos;s own {o.label}{u ? <>: used as <b style={{ color: partColour(u.part) }}>{wireLabel(u.part, u.what)}</b></> : null}.
            </p>
          );
        })}
        {used.some((u) => u.clash) && (
          <p className="text-center font-medium text-destructive">A pin with a red ring has two parts on it.</p>
        )}
        <span className="sr-only">{used.map((u) => `${PART_LABEL[u.part]}`).join(", ")}</span>
      </figcaption>
    </figure>
  );
}
