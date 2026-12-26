"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { addDays, fmtDay, fmtTime, myDateKey, myHour } from "@/lib/time";
import { hourRange, placeWeek, weekDays, weekLabel, weekStart } from "@/lib/week";
import type { Reservation } from "@/lib/types";

const HOUR_PX = 44;
const hourLabel = (h: number) => `${h % 12 || 12} ${h % 24 < 12 ? "am" : "pm"}`;

/**
 * One week of someone's own bookings. Wide screens get a timetable; phones
 * get the same week as a list, because seven columns do not fit.
 * Solid = confirmed, dashed = waiting for approval.
 */
export default function WeekCalendar({ monday, onWeek, bookings, loading, roomName, nowMs, selectedId, onSelect }: {
  monday: string;
  onWeek: (monday: string) => void;
  /** Bookings of this week, pending and approved. */
  bookings: Reservation[];
  loading: boolean;
  roomName: (b: Reservation) => string;
  nowMs: number;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
}) {
  const now = new Date(nowMs);
  const today = myDateKey(now);
  const thisWeek = weekStart(today);
  const days = weekDays(monday);
  const placed = placeWeek(bookings, monday);
  const { from, to } = hourRange(bookings);
  const hours = Array.from({ length: to - from }, (_, i) => from + i);
  const nowHour = myHour(now);

  const look = (b: Reservation) => {
    const past = new Date(b.end_time).getTime() <= nowMs;
    const on = b.id === selectedId;
    return `${b.status === "pending" ? "border-dashed border-primary bg-card text-foreground"
      : past ? "border-transparent bg-muted text-muted-foreground"
      : "border-transparent bg-primary text-primary-foreground"} ${on ? "ring-2 ring-ring ring-offset-2 ring-offset-card" : ""}`;
  };
  // read out in full; the drawing leaves the day and the status to position and colour
  const dayPart = (b: Reservation) => <span className="sr-only">{`, ${fmtDay(myDateKey(new Date(b.start_time)))}, `}</span>;
  const statusPart = (b: Reservation) => b.status === "pending" ? <span className="sr-only">, waiting for approval</span> : null;
  const pick = (b: Reservation) => onSelect(b.id === selectedId ? null : b.id);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="h-9 w-9 p-0" aria-label="Previous week" onClick={() => onWeek(addDays(monday, -7))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <Button variant="outline" className="h-9 w-9 p-0" aria-label="Next week" onClick={() => onWeek(addDays(monday, 7))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <p className="font-display text-lg font-semibold" aria-live="polite">{weekLabel(monday)}</p>
        {monday !== thisWeek && (
          <Button variant="ghost" size="sm" className="h-9" onClick={() => onWeek(thisWeek)}>This week</Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground" role="status">
          {loading ? "Loading..." : placed.length === 0 ? "No bookings this week" : `${placed.length} booking${placed.length === 1 ? "" : "s"}`}
        </span>
      </div>

      {/* phones: the week as a list */}
      <ol className="divide-y rounded-xl border sm:hidden" aria-label={`Bookings ${weekLabel(monday)}`}>
        {days.map((d) => {
          const [name, num] = fmtDay(d).split(" ");
          const mine = placed.filter((p) => p.day === d);
          return (
            <li key={d} className="flex gap-3 p-2.5">
              <span className={`flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-lg text-xs ${
                d === today ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}>
                <span className="leading-none">{name}</span>
                <span className="font-display text-base font-semibold leading-tight">{num}</span>
              </span>
              <span className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
                {mine.length === 0 && <span className="text-xs text-muted-foreground">Nothing booked</span>}
                {mine.map(({ item }) => (
                  <button key={item.id} type="button" aria-pressed={item.id === selectedId} onClick={() => pick(item)}
                    className={`rounded-lg border px-3 py-2 text-left text-sm font-medium ${look(item)}`}>
                    {roomName(item)}{dayPart(item)}
                    <span className="block text-xs font-normal">{fmtTime(new Date(item.start_time))} - {fmtTime(new Date(item.end_time))}</span>
                    {statusPart(item)}
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ol>

      {/* wider screens: a timetable */}
      <div className="hidden overflow-hidden rounded-xl border sm:block">
        <div className="grid grid-cols-[3.25rem_repeat(7,minmax(0,1fr))] border-b bg-muted/50 text-center text-xs">
          <span aria-hidden />
          {days.map((d) => {
            const [name, num] = fmtDay(d).split(" ");
            return (
              <span key={d} className="flex items-center justify-center gap-1.5 border-l py-2">
                <span className="text-muted-foreground">{name}</span>
                <span className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1 font-semibold ${
                  d === today ? "bg-primary text-primary-foreground" : ""}`}>{num}</span>
              </span>
            );
          })}
        </div>
        <div className="grid grid-cols-[3.25rem_repeat(7,minmax(0,1fr))]" style={{ height: hours.length * HOUR_PX }}>
          <div className="relative" aria-hidden>
            {hours.map((h, i) => i > 0 && (
              <span key={h} className="absolute right-2 -translate-y-1/2 text-[11px] text-muted-foreground" style={{ top: i * HOUR_PX }}>
                {hourLabel(h)}
              </span>
            ))}
          </div>
          {days.map((d) => (
            <div key={d} className={`relative border-l ${d === today ? "bg-accent/30" : ""}`}>
              {hours.map((h, i) => i > 0 && (
                <span key={h} className="absolute inset-x-0 border-t border-border/70" style={{ top: i * HOUR_PX }} aria-hidden />
              ))}
              {d === today && nowHour > from && nowHour < to && (
                <span className="absolute inset-x-0 z-10 h-0.5 bg-foreground/60" style={{ top: (nowHour - from) * HOUR_PX }} aria-hidden />
              )}
              {placed.filter((p) => p.day === d).map(({ item, from: s, to: e, lane, lanes }) => (
                <button key={item.id} type="button" aria-pressed={item.id === selectedId} onClick={() => pick(item)}
                  className={`absolute flex flex-col items-start justify-start overflow-hidden rounded-md border px-1.5 py-1 text-left text-xs leading-tight transition-shadow hover:shadow-md ${look(item)}`}
                  style={{
                    top: (s - from) * HOUR_PX + 1, height: Math.max(22, (e - s) * HOUR_PX - 2),
                    left: `calc(${(lane / lanes) * 100}% + 2px)`, width: `calc(${100 / lanes}% - 4px)`,
                  }}>
                  <span className="block max-w-full truncate font-semibold">{roomName(item)}</span>
                  {dayPart(item)}
                  <span className={e - s >= 0.75 ? "block truncate" : "sr-only"}>{fmtTime(new Date(item.start_time))}</span>
                  <span className="sr-only">{` to ${fmtTime(new Date(item.end_time))}`}</span>
                  {statusPart(item)}
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>

      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-primary" aria-hidden /> Confirmed</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-dashed border-primary" aria-hidden /> Waiting for approval</span>
        <span>Tap a booking to see its details.</span>
      </p>
    </div>
  );
}
