"use client";

import { Meter } from "@/components/booking-ui";
import { fmtDay } from "@/lib/time";
import { pickerWeeks, type DayLevel } from "@/lib/week";

const BARS: Record<DayLevel, number> = { closed: 0, full: 0, few: 1, some: 2, plenty: 3 };
const SPOKEN: Record<DayLevel, string> = { closed: "no times", full: "full", few: "few times left", some: "some times free", plenty: "plenty free" };

/** The bookable days as a calendar, each with how free it is, so days can be compared before picking one. */
export default function DayPicker({ today, maxAdvanceDays, value, onPick, levelOf }: {
  today: string;
  maxAdvanceDays: number;
  value: string | null;
  onPick: (dateKey: string) => void;
  /** null while the day is still loading */
  levelOf: (dateKey: string) => DayLevel | null;
}) {
  const weeks = pickerWeeks(today, maxAdvanceDays);
  return (
    <section aria-label="Pick a date" className="animate-field-in space-y-3 rounded-2xl border bg-muted/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-display text-lg font-semibold">Pick a date</p>
        <ul className="flex items-center gap-3 text-[11px] text-muted-foreground" aria-label="Key">
          <li className="flex items-center gap-1.5"><Meter free={3} />Plenty free</li>
          <li className="flex items-center gap-1.5"><Meter free={1} />Few left</li>
          <li className="line-through">Full</li>
        </ul>
      </div>
      <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] text-muted-foreground" aria-hidden>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <span key={d}>{d}</span>)}
      </div>
      <div className="grid max-h-80 grid-cols-7 gap-1.5 overflow-y-auto p-0.5">
        {weeks.flat().map((d, i) => {
          if (!d) return <span key={`gap-${i}`} aria-hidden />;
          const [, num, mon] = fmtDay(d).split(" ");
          const level = levelOf(d);
          const on = d === value;
          const off = level === "full" || level === "closed";
          const showMonth = d === today || num === "1";
          return (
            <button key={d} type="button" aria-pressed={on} disabled={level === "closed"}
              aria-label={`${fmtDay(d)}${level ? `, ${SPOKEN[level]}` : ""}`} onClick={() => onPick(d)}
              className={`flex h-14 flex-col items-center justify-center gap-1 rounded-xl border text-sm font-medium transition-colors ${
                on ? "border-primary bg-primary text-primary-foreground"
                  : off ? "border-dashed bg-transparent text-muted-foreground"
                  : "bg-card hover:border-primary"} ${level === "closed" ? "cursor-not-allowed" : ""}`}>
              <span className="flex flex-col items-center leading-none sm:flex-row sm:gap-1">
                <span className={level === "full" ? "line-through" : ""}>{num}</span>
                {showMonth && <>{" "}<span className="order-first text-[10px] sm:order-none sm:text-sm">{mon}</span></>}
              </span>
              {level && !off && <Meter free={BARS[level]} inverted={on} narrow />}
            </button>
          );
        })}
      </div>
    </section>
  );
}
