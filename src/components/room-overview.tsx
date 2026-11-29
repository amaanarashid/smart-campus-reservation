"use client";

import { useCallback, useEffect, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { supabase } from "@/lib/supabase";
import { useAutoRefresh } from "@/lib/use-auto-refresh";
import type { Facility, FacilityRule, Reservation } from "@/lib/types";
import { addDays, daysBetween, fmtDay, fmtRelativeDay, fmtTime, myAt, myDateKey } from "@/lib/time";
import {
  DAYS_AHEAD, DAYS_BACK, barWindow, dayLoad, fmtSpan, openHours, roomNow, stripDays,
} from "@/lib/room-overview";
import { FLAG_TEXT, type RoomGlance } from "@/lib/room-glance";
import { energyReport, lastWeek, type EnergyBooking, type EnergyEvent, type EnergyReport } from "@/lib/energy";
import { EVENT_LABEL, WARN } from "@/lib/room-events";
import FacilityIso from "@/components/facility-iso";
import { Button } from "@/components/ui/button";
import {
  Box, CalendarDays, CalendarPlus, Check, ChevronLeft, ChevronRight, History, Inbox, Leaf, Lightbulb,
  Loader2, PackageSearch, PersonStanding, Radio, Snowflake, TriangleAlert, UserCheck, UserX, WifiOff, X, Zap,
} from "lucide-react";

/**
 * The manager's room overview: a grid of tiles (status, live room, agenda
 * with a day picker, requests, attendance, problems, lost & found, energy,
 * room log). Tiles that need the page's actions get them as callbacks; the
 * full lists open in a side panel the page owns.
 */
export type Booking = Reservation & { profiles: { full_name: string } | null };
type Icon = ComponentType<{ className?: string }>;

const stagger = (i: number) => ({ "--i": i }) as CSSProperties;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const who = (b: Booking) => (b.booking_kind === "block" ? "Blocked" : b.profiles?.full_name?.split(" ")[0] ?? "Student");
const fullWho = (b: Booking) => (b.booking_kind === "block" ? "Blocked by staff" : b.profiles?.full_name ?? "Student");
const ms = (iso: string) => new Date(iso).getTime();

export const PAST_STRIPES = { backgroundImage: "repeating-linear-gradient(135deg, currentColor 0 2px, transparent 2px 7px)" };

// ------------------------------------------------------------ booking bar --
/**
 * A day as a bar: hour ticks, the time already gone hatched, approved
 * bookings solid (the running one glows), pending ones dashed, a "now"
 * marker. Today shows about 3 h back to 6 h ahead (barWindow) so a 24-hour
 * room is not mostly past; other days show their opening hours.
 */
export function DayTimeline({ rule, bookings, now, day, tall = false }: {
  rule?: FacilityRule; bookings: Booking[]; now: number; day?: string; tall?: boolean;
}) {
  const todayKey = myDateKey(new Date(now || 0));
  const dayKey = day ?? todayKey;
  const isToday = dayKey === todayKey;
  const { open, close } = openHours(dayKey, rule?.open_time, rule?.close_time);
  const { from, to } = barWindow(open, close, now, isToday);
  const span = Math.max(to - from, 1);
  const pct = (t: number) => Math.min(100, Math.max(0, ((t - from) / span) * 100));
  const past = daysBetween(todayKey, dayKey) < 0;
  const nowPct = past ? 100 : isToday ? (now < from ? null : pct(now)) : null;

  const live = bookings.filter((b) => b.status === "approved" || b.status === "pending");
  const running = isToday ? live.find((b) => b.status === "approved" && ms(b.start_time) <= now && now < ms(b.end_time)) : undefined;
  const next = isToday ? live.filter((b) => ms(b.start_time) > now).sort((a, b) => ms(a.start_time) - ms(b.start_time))[0] : undefined;
  const load = dayLoad(live, open, close);
  const heldH = Math.round((load * (close - open)) / 360_000) / 10;

  const ticks: number[] = [];
  const firstTick = Math.ceil((from + 1) / 3_600_000) * 3_600_000;
  const every = (to - from) / 3_600_000 > 16 ? 2 : 1;
  for (let x = firstTick; x < to; x += every * 3_600_000) ticks.push(x);

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="min-w-0 truncate">
          {running
            ? <><span className="font-medium text-primary">On now</span> · {who(running)} till {fmtTime(new Date(running.end_time))}</>
            : next
              ? <><span className="font-medium">Next</span> <span className="text-muted-foreground">{fmtTime(new Date(next.start_time))} · {who(next)}{next.status === "pending" ? " (pending)" : ""}</span></>
              : <span className="text-muted-foreground">{isToday ? "Nothing else today" : live.length ? `${live.length} booking${live.length === 1 ? "" : "s"}` : "Nothing booked"}</span>}
        </span>
        <span className="shrink-0 tabular-nums text-muted-foreground">{heldH} h · {Math.round(load * 100)}%</span>
      </div>
      <div className={`relative rounded-lg bg-muted/70 ${tall ? "h-10" : "h-7"}`}>
        {ticks.map((x) => (
          <span key={x} className="absolute inset-y-1.5 w-px bg-foreground/10" style={{ left: `${pct(x)}%` }} />
        ))}
        {nowPct !== null && nowPct > 0 && (
          <span className="absolute inset-y-0 left-0 rounded-l-lg text-foreground/[0.08]" style={{ width: `${nowPct}%`, ...PAST_STRIPES }} />
        )}
        {live.map((b) => {
          const sp = pct(ms(b.start_time));
          const ep = pct(ms(b.end_time));
          if (ep <= sp) return null;
          const isNow = b === running;
          const gone = ms(b.end_time) <= now;
          return (
            <div key={b.id}
              title={`${fmtTime(new Date(b.start_time))} - ${fmtTime(new Date(b.end_time))} · ${fullWho(b)} (${b.status})`}
              className={`absolute inset-y-1 flex items-center overflow-hidden rounded-md px-1.5 ${
                b.status === "approved"
                  ? gone
                    // finished: grey, not half-transparent crimson (that took the name below AA contrast)
                    ? "border border-primary/30 bg-muted text-muted-foreground"
                    : `bg-gradient-to-b from-primary to-primary/80 text-primary-foreground shadow-sm ${isNow ? "ring-2 ring-primary/40 ring-offset-1 ring-offset-card motion-safe:animate-pulse" : ""}`
                  : "border border-dashed border-primary bg-primary/15 text-primary"}`}
              style={{ left: `${sp}%`, width: `${ep - sp}%` }}>
              {ep - sp >= 14 && <span className="truncate text-[10px] font-medium leading-none">{who(b)}</span>}
            </div>
          );
        })}
        {nowPct !== null && nowPct < 100 && (
          <span className="absolute -inset-y-1 z-10 w-0.5 -translate-x-1/2 rounded-full bg-foreground" style={{ left: `${nowPct}%` }}>
            <span className="absolute -top-1 left-1/2 flex h-2.5 w-2.5 -translate-x-1/2">
              <span className="absolute inline-flex h-full w-full rounded-full bg-foreground opacity-40 motion-safe:animate-ping" />
              <span className="relative inline-flex h-2.5 w-2.5 rounded-full border-2 border-card bg-foreground" />
            </span>
          </span>
        )}
      </div>
      <div className="flex justify-between text-[10px] tabular-nums text-muted-foreground">
        <span>{fmtTime(new Date(from))}</span>
        <span>{fmtTime(new Date(from + span / 2))}</span>
        <span>{fmtTime(new Date(to))}</span>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ tiles --
function Tile({ i, icon: I, title, action, className = "", hot = false, children }: {
  i: number; icon: Icon; title: string; action?: ReactNode; className?: string; hot?: boolean; children: ReactNode;
}) {
  return (
    <section style={stagger(i)} aria-label={title}
      className={`animate-reveal stagger flex min-w-0 flex-col gap-3 rounded-2xl border bg-card p-5 shadow-sm ${hot ? "border-primary/50" : ""} ${className}`}>
      <div className="flex min-h-8 items-center gap-2">
        <I className="h-4 w-4 shrink-0 text-primary" />
        <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
        {action && <div className="ml-auto">{action}</div>}
      </div>
      {children}
    </section>
  );
}

function ViewAll({ label = "View all", onClick }: { label?: string; onClick: () => void }) {
  return (
    <Button variant="ghost" className="h-8 gap-0.5 px-2 text-xs text-muted-foreground" onClick={onClick}>
      {label} <ChevronRight className="h-3.5 w-3.5" />
    </Button>
  );
}

/** Progress ring; value 0-1 is the part still to go. */
function Ring({ value, children }: { value: number; children: ReactNode }) {
  const r = 52, c = 2 * Math.PI * r;
  const v = Math.min(1, Math.max(0, value));
  return (
    <div className="relative h-32 w-32 shrink-0">
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={r} fill="none" strokeWidth="10" className="stroke-muted" />
        <circle cx="60" cy="60" r={r} fill="none" strokeWidth="10" strokeLinecap="round"
          className="stroke-primary transition-[stroke-dasharray] duration-1000 ease-out"
          strokeDasharray={`${c * v} ${c}`} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">{children}</div>
    </div>
  );
}

/** Now: in use (time left), free (until the next booking), or closed. */
export function StatusTile({ i, facility, rule, today, now, hasDevice, onWalkIn, onOpen3d }: {
  i: number; facility: Facility; rule?: FacilityRule; today: Booking[]; now: number;
  hasDevice: boolean; onWalkIn: () => void; onOpen3d: () => void;
}) {
  const todayKey = myDateKey(new Date(now || 0));
  const { open, close } = openHours(todayKey, rule?.open_time, rule?.close_time);
  const st = roomNow({ bookings: today, now, open, close, active: facility.status === "active" });
  const nextOf = (after: number) => today.filter((b) => (b.status === "approved" || b.status === "pending") && ms(b.start_time) >= after)
    .sort((a, b) => ms(a.start_time) - ms(b.start_time))[0];
  const after = st.kind === "running" ? nextOf(ms(st.booking.end_time)) : undefined;
  const pill = (text: string, on: boolean) => (
    <span className={`self-start rounded-full border px-2.5 py-0.5 text-xs font-semibold ${on ? "border-transparent bg-primary text-primary-foreground" : "border-available/40 bg-available/10 text-available-text"}`}>{text}</span>
  );

  return (
    <Tile i={i} icon={Radio} title="Right now" className="md:col-span-2"
      action={!hasDevice && <ViewAll label="3D view" onClick={onOpen3d} />}>
      <div className="flex flex-1 flex-wrap items-center gap-5">
        {st.kind === "running" ? (
          <Ring value={1 - st.progress}>
            <span className="font-display text-2xl font-semibold tabular-nums">{fmtSpan(st.leftMs).replace(" min", "m").replace(" h", "h")}</span>
            <span className="text-[11px] text-muted-foreground">left</span>
          </Ring>
        ) : st.kind === "free" && st.progress !== null ? (
          <Ring value={st.progress}>
            <span className="font-display text-2xl font-semibold tabular-nums">{fmtSpan(st.freeMs).replace(" min", "m").replace(" h", "h")}</span>
            <span className="text-[11px] text-muted-foreground">until next</span>
          </Ring>
        ) : (
          <div className="h-32 w-32 shrink-0 overflow-hidden rounded-xl bg-muted/40">
            <FacilityIso type={facility.type} busy={false} />
          </div>
        )}
        <div className="min-w-[12rem] flex-1 space-y-1.5">
          {st.kind === "running" && <>
            {pill(st.booking.checked_in_at ? "In use" : "Booked · not checked in yet", true)}
            <p className="font-display text-2xl font-semibold leading-tight">{fullWho(st.booking)}</p>
            <p className="text-sm text-muted-foreground">
              {st.booking.booking_kind !== "block" && `${st.booking.participants} people · `}
              {fmtTime(new Date(st.booking.start_time))} - {fmtTime(new Date(st.booking.end_time))}
            </p>
            <p className="text-xs text-muted-foreground">
              {after ? `Next: ${fullWho(after)} at ${fmtTime(new Date(after.start_time))}${after.status === "pending" ? " (request)" : ""}` : "Nothing after this today"}
            </p>
          </>}
          {st.kind === "free" && <>
            {pill("Free now", false)}
            <p className="font-display text-2xl font-semibold leading-tight">
              {st.next ? `Free for ${fmtSpan(st.freeMs)}` : `Free until ${fmtTime(new Date(close))}`}
            </p>
            <p className="text-sm text-muted-foreground">
              {st.next ? `Next: ${fullWho(st.next)} at ${fmtTime(new Date(st.next.start_time))}${st.next.status === "pending" ? " (request)" : ""}` : "Nothing else booked today"}
            </p>
          </>}
          {st.kind === "closed" && <>
            {pill("Closed", false)}
            <p className="font-display text-2xl font-semibold leading-tight">{st.opensAt ? `Opens ${fmtTime(new Date(st.opensAt))}` : "Closed for today"}</p>
          </>}
          {st.kind === "inactive" && <>
            {pill(cap(facility.status), false)}
            <p className="font-display text-2xl font-semibold leading-tight">Not taking bookings</p>
          </>}
          <div className="pt-1.5">
            <Button variant="outline" className="h-9 gap-1.5 px-3 text-sm" onClick={onWalkIn}>
              <CalendarPlus className="h-4 w-4" /> Walk-in / block
            </Button>
          </div>
        </div>
      </div>
    </Tile>
  );
}

/** The room drawing following its sensors, with the readings on top. */
export function LiveTile({ i, facility, glance, onOpen }: { i: number; facility: Facility; glance: RoomGlance; onOpen: () => void }) {
  // offline = last readings only: greyed and dashed, never faded with opacity (keeps text at AA)
  const chip = (on: boolean, I: Icon, text: string) => {
    const lit = on && !!glance?.online;
    return (
      <span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium backdrop-blur ${
        lit ? "border-primary/60 bg-card/90 text-foreground" : `bg-card/90 text-muted-foreground ${glance?.online ? "" : "border-dashed"}`}`}>
        <I className={`h-3.5 w-3.5 ${lit ? "text-primary" : ""}`} />{text}
      </span>
    );
  };
  const g = glance;
  return (
    <section style={stagger(i)} aria-label="Live room"
      className="animate-reveal stagger relative min-h-[22rem] overflow-hidden rounded-2xl border bg-gradient-to-b from-muted/30 to-muted/70 shadow-sm md:col-span-2 xl:row-span-2">
      <div className="absolute inset-x-0 top-0 z-10 flex items-center gap-2 p-5">
        <Radio className="h-4 w-4 text-primary" />
        <h3 className="text-sm font-medium text-muted-foreground">Live room</h3>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {g.online
            ? <><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-primary" /></span> Live</>
            : <><WifiOff className="h-3 w-3" /> Offline</>}
        </span>
        <Button variant="outline" className="ml-auto h-8 gap-1.5 bg-card/80 px-3 text-xs" onClick={onOpen}>
          <Box className="h-3.5 w-3.5" /> 3D + controls
        </Button>
      </div>
      <div className={`absolute inset-x-6 bottom-16 top-14 transition-[filter] duration-500 ${g.online ? "" : "grayscale"}`}>
        <FacilityIso type={facility.type} busy={false} live={g.online ? { people: g.people, lights: g.lights, ac: g.ac } : undefined} />
      </div>
      {g.flag && (
        <span className="animate-pop-in absolute right-5 top-14 z-10 flex items-center gap-1 rounded-full border border-primary/60 bg-card px-2.5 py-1 text-xs font-semibold text-primary shadow">
          <Radio className="h-3 w-3" /> {FLAG_TEXT[g.flag]}
        </span>
      )}
      <div className="absolute inset-x-0 bottom-0 z-10 flex flex-wrap gap-2 p-5">
        {g.people !== null && chip(g.people, PersonStanding, g.people ? "People inside" : "Empty")}
        {g.lights !== null && chip(g.lights, Lightbulb, g.lights ? "Lights on" : "Lights off")}
        {g.ac !== null && chip(g.ac, Snowflake, g.ac ? "Cooling" : "Air-con off")}
        {chip(g.kw > 0, Zap, `${g.kw.toFixed(2)} kW`)}
      </div>
    </section>
  );
}

/** Agenda: a day picker (‹ day ›, a 7-day strip showing how full each day is) and that day's bar. */
export function DayTile({ i, rule, now, dayKey, setDay, week, onOpenAgenda }: {
  i: number; rule?: FacilityRule; now: number; dayKey: string; setDay: (k: string) => void;
  week: Booking[]; onOpenAgenda: () => void;
}) {
  const todayKey = myDateKey(new Date(now || 0));
  const offset = daysBetween(todayKey, dayKey);
  const strip = stripDays(todayKey, dayKey);
  const onDay = (k: string) => week.filter((b) => myDateKey(new Date(b.start_time)) === k);
  const dayRows = onDay(dayKey);
  const count = dayRows.filter((b) => b.status === "approved" || b.status === "pending").length;
  return (
    <Tile i={i} icon={CalendarDays} title="Agenda" className="md:col-span-2"
      action={<ViewAll label={`Open${count ? ` (${count})` : ""}`} onClick={onOpenAgenda} />}>
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Previous day"
          disabled={offset <= -DAYS_BACK} onClick={() => setDay(addDays(dayKey, -1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <p className="min-w-0 flex-1 text-center font-display text-lg font-semibold">
          {offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : offset === -1 ? "Yesterday" : fmtDay(dayKey)}
          {Math.abs(offset) <= 1 && <span className="pl-2 text-sm font-normal text-muted-foreground">{fmtDay(dayKey)}</span>}
        </p>
        {offset !== 0 && (
          <Button variant="ghost" className="h-9 px-2.5 text-xs" onClick={() => setDay(todayKey)}>Today</Button>
        )}
        <Button variant="outline" size="icon" className="h-9 w-9" aria-label="Next day"
          disabled={offset >= DAYS_AHEAD} onClick={() => setDay(addDays(dayKey, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-1.5" role="group" aria-label="Pick a day">
        {strip.map((k) => {
          const o = daysBetween(todayKey, k);
          const out = o < -DAYS_BACK || o > DAYS_AHEAD;
          const { open, close } = openHours(k, rule?.open_time, rule?.close_time);
          const load = dayLoad(onDay(k), open, close);
          const [wd, dd] = fmtDay(k).split(" ");
          const sel = k === dayKey;
          return (
            <button key={k} type="button" disabled={out} aria-pressed={sel}
              aria-label={`${fmtDay(k)}, ${Math.round(load * 100)}% booked`}
              onClick={() => setDay(k)}
              className={`flex flex-col items-center gap-1 rounded-lg border px-1 py-1.5 text-center transition-colors disabled:opacity-30 ${
                sel ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60 hover:bg-muted/50"}`}>
              <span className={`text-[10px] uppercase ${sel ? "" : "text-muted-foreground"}`}>{wd}</span>
              <span className={`text-sm font-semibold leading-none ${o === 0 && !sel ? "text-primary" : ""}`}>{dd}</span>
              <span className={`h-1 w-full overflow-hidden rounded-full ${sel ? "bg-primary-foreground/30" : "bg-muted"}`}>
                <span className={`block h-full rounded-full ${sel ? "bg-primary-foreground" : "bg-primary"}`} style={{ width: `${Math.round(load * 100)}%` }} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-auto pt-1"><DayTimeline rule={rule} bookings={dayRows} now={now} day={dayKey} tall /></div>
    </Tile>
  );
}

/** The oldest waiting request, approve / reject right here. */
export function RequestTile({ i, rows, now, acting, onApprove, onReject, onAll }: {
  i: number; rows: Booking[]; now: number; acting: string | null;
  onApprove: (r: Booking) => void; onReject: (r: Booking) => void; onAll: () => void;
}) {
  const r = rows[0];
  const ended = r ? ms(r.end_time) <= now : false;
  return (
    <Tile i={i} icon={Inbox} title="Requests" hot={rows.length > 0}
      action={rows.length > 0 && <ViewAll label={rows.length > 1 ? `+${rows.length - 1} more` : "Details"} onClick={onAll} />}>
      {!r ? <Quiet icon={Check} text="Nothing waiting" /> : (
        <div className="flex flex-1 flex-col gap-2">
          <p className="font-medium leading-tight">{fullWho(r)}</p>
          <p className="text-xs text-muted-foreground">
            {cap(fmtRelativeDay(myDateKey(new Date(r.start_time)), new Date(now || 0)))}, {fmtTime(new Date(r.start_time))} - {fmtTime(new Date(r.end_time))} · {r.participants} people
          </p>
          {ended && <p className="text-xs font-medium text-destructive">Already over</p>}
          <div className="mt-auto flex gap-1.5 pt-1">
            {!ended && (
              <Button className="h-9 flex-1 gap-1 px-2 text-sm" disabled={!!acting} onClick={() => onApprove(r)}>
                {acting === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Approve
              </Button>
            )}
            <Button variant="outline" className="h-9 flex-1 gap-1 px-2 text-sm" disabled={!!acting} onClick={() => onReject(r)}>
              <X className="h-3.5 w-3.5" /> Reject
            </Button>
          </div>
        </div>
      )}
    </Tile>
  );
}

/** Bookings that started without a check-in: did they come? */
export function AttendanceTile({ i, rows, acting, onMark, onAll }: {
  i: number; rows: Booking[]; acting: string | null;
  onMark: (r: Booking, kind: "checked_in" | "no_show") => void; onAll: () => void;
}) {
  const r = rows[0];
  return (
    <Tile i={i} icon={UserCheck} title="Attendance" hot={rows.length > 0}
      action={rows.length > 1 && <ViewAll label={`+${rows.length - 1} more`} onClick={onAll} />}>
      {!r ? <Quiet icon={Check} text="Everyone accounted for" /> : (
        <div className="flex flex-1 flex-col gap-2">
          <p className="font-medium leading-tight">{fullWho(r)} · did they come?</p>
          <p className="text-xs text-muted-foreground">{fmtTime(new Date(r.start_time))} - {fmtTime(new Date(r.end_time))} · not checked in</p>
          <div className="mt-auto flex gap-1.5 pt-1">
            <Button variant="outline" className="h-9 flex-1 gap-1 px-2 text-sm" disabled={!!acting} onClick={() => onMark(r, "checked_in")}>
              {acting === r.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Came
            </Button>
            <Button variant="ghost" className="h-9 flex-1 gap-1 px-2 text-sm text-destructive" disabled={!!acting} onClick={() => onMark(r, "no_show")}>
              <UserX className="h-3.5 w-3.5" /> No-show
            </Button>
          </div>
        </div>
      )}
    </Tile>
  );
}

/** A big number that opens its list. */
export function CountTile({ i, kind, count, sub, hot, onOpen }: {
  i: number; kind: "problems" | "lost"; count: number; sub: string; hot: boolean; onOpen: () => void;
}) {
  const I = kind === "problems" ? TriangleAlert : PackageSearch;
  const title = kind === "problems" ? "Problems" : "Lost & found";
  return (
    <Tile i={i} icon={I} title={title} hot={hot} action={<ViewAll onClick={onOpen} />}>
      <p className="font-display text-4xl font-semibold leading-none">{count}</p>
      <p className="text-xs text-muted-foreground">{sub}</p>
    </Tile>
  );
}

function Quiet({ icon: I, text }: { icon: Icon; text: string }) {
  return (
    <p className="flex flex-1 items-center gap-2 text-sm text-muted-foreground">
      <span className="flex h-8 w-8 items-center justify-center rounded-full bg-muted"><I className="h-4 w-4" /></span>{text}
    </p>
  );
}

/** Energy this week: today's kWh and, per day, used vs a room powered for every booked minute. */
export function EnergyTile({ i, facilityId }: { i: number; facilityId: string }) {
  const [rep, setRep] = useState<EnergyReport | null>(null);
  const load = useCallback(async () => {
    const now = new Date();
    const { fromDay, toDay } = lastWeek(now);
    const since = new Date(myAt(fromDay, "00:00").getTime() - 86_400_000).toISOString();
    const [{ data: ev }, { data: bk }] = await Promise.all([
      supabase.from("room_events").select("at, kind, reservation_id")
        .eq("facility_id", facilityId).gte("at", since).order("at", { ascending: false }).limit(3000),
      supabase.from("reservations").select("id, start_time, end_time, status, checked_in_at, cancel_reason")
        .eq("facility_id", facilityId).gte("start_time", since),
    ]);
    setRep(energyReport((ev as EnergyEvent[]) ?? [], (bk as EnergyBooking[]) ?? [], fromDay, toDay, now));
  }, [facilityId]);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);
  useAutoRefresh(load, 60_000);

  const days = rep?.days ?? [];
  const top = Math.max(0.01, ...days.map((d) => Math.max(d.baselineKwh, d.actualKwh)));
  const today = days[days.length - 1];
  return (
    <Tile i={i} icon={Leaf} title="Energy" className="md:col-span-2">
      {!rep ? <div className="skeleton h-28 rounded-lg" /> : (
        <div className="flex flex-1 flex-wrap items-end gap-6">
          <div className="space-y-1">
            <p className="font-display text-4xl font-semibold leading-none tabular-nums">{today?.actualKwh ?? 0}<span className="pl-1 text-base font-normal text-muted-foreground">kWh today</span></p>
            <p className="text-xs text-muted-foreground">{rep.totals.savedPct}% less than always-on this week · {rep.totals.co2Kg} kg CO₂ avoided</p>
          </div>
          <div className="ml-auto flex h-24 min-w-[12rem] flex-1 items-end gap-1.5" role="img"
            aria-label={`Energy per day, last 7 days: ${days.map((d) => `${fmtDay(d.day)} ${d.actualKwh} kWh`).join(", ")}`}>
            {days.map((d, k) => (
              <div key={d.day} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                <div className="relative flex w-full flex-1 items-end justify-center">
                  <span className="absolute bottom-0 w-full rounded-t bg-muted" style={{ height: `${(d.baselineKwh / top) * 100}%` }} />
                  <span className={`relative w-3/5 rounded-t ${k === days.length - 1 ? "bg-primary" : "bg-primary/55"}`} style={{ height: `${(d.actualKwh / top) * 100}%` }} />
                </div>
                <span className="text-[10px] text-muted-foreground">{fmtDay(d.day).slice(0, 2)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </Tile>
  );
}

/** The room's last few events. */
export function LogTile({ i, facilityId, onOpen }: { i: number; facilityId: string; onOpen: () => void }) {
  const [rows, setRows] = useState<{ id: number; at: string; kind: string }[] | null>(null);
  const load = useCallback(async () => {
    const { data } = await supabase.from("room_events").select("id, at, kind")
      .eq("facility_id", facilityId).order("at", { ascending: false }).limit(5);
    setRows((data as { id: number; at: string; kind: string }[]) ?? []);
  }, [facilityId]);
  useEffect(() => { const t = setTimeout(load, 0); return () => clearTimeout(t); }, [load]);
  useAutoRefresh(load, 15_000);
  return (
    <Tile i={i} icon={History} title="Room log" className="md:col-span-2" action={<ViewAll label="Full log" onClick={onOpen} />}>
      {!rows ? <div className="skeleton h-28 rounded-lg" /> : rows.length === 0 ? <Quiet icon={History} text="Nothing reported yet" /> : (
        <ol className="space-y-1.5">
          {rows.map((e) => (
            <li key={e.id} className="flex items-center gap-3 text-sm">
              <span className={`h-2 w-2 shrink-0 rounded-full ${WARN.has(e.kind) ? "bg-destructive" : "bg-primary/60"}`} />
              <span className={`min-w-0 flex-1 truncate ${WARN.has(e.kind) ? "font-medium text-destructive" : ""}`}>{EVENT_LABEL[e.kind] ?? e.kind}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtTime(new Date(e.at))}</span>
            </li>
          ))}
        </ol>
      )}
    </Tile>
  );
}
