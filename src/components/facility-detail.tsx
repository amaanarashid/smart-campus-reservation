"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { supabase } from "@/lib/supabase";
import { useAutoRefresh } from "@/lib/use-auto-refresh";
import type { Facility, FacilityRule } from "@/lib/types";
import { typeLabel } from "@/lib/types";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  ArrowLeft, CalendarDays, Cpu,
  MapPin, Users2, Wifi, WifiOff,
} from "lucide-react";
import RoomControls from "@/components/room-controls";
import RoomSetup from "@/components/room-setup";
import { BOARDS, capabilities, isBoard, isSim, parseConfig } from "@/lib/room-config";
import { twinReading, type TwinBooking, type TwinEvent } from "@/lib/twin-state";
import { energyReport, lastWeek, type EnergyBooking, type EnergyEvent, type EnergyReport } from "@/lib/energy";
import { fmtRelativeDay, fmtTime, myAt, myDateKey } from "@/lib/time";
import { EVENT_LABEL, WARN } from "@/lib/room-events";

// three.js is only downloaded when a facility is opened
const RoomTwin = dynamic(() => import("@/components/room-twin"), {
  ssr: false,
  loading: () => <div className="skeleton h-full w-full" />,
});

interface DeviceRow {
  id: string; facility_id: string; label: string; last_seen_at: string | null;
  board?: string | null; config?: unknown; config_version?: number | null; report?: unknown; reported_at?: string | null;
}
interface Ev extends TwinEvent, EnergyEvent { id: number; detail?: unknown; reservation_id: string | null }
interface Bk extends TwinBooking, EnergyBooking { id: string; participants: number; profiles: { full_name: string } | null }

/**
 * The room's device. The view (upgrade-room-end.sql) lets managers see their
 * rooms' devices; if it is not there yet, admins can still read the table.
 */
async function findDevice(facilityId: string): Promise<{ data: DeviceRow | null }> {
  const full = await supabase.from("room_devices_visible")
    .select("id, facility_id, label, last_seen_at, board, config, config_version, report, reported_at")
    .eq("facility_id", facilityId).maybeSingle();
  if (!full.error) return { data: full.data as DeviceRow | null };
  // before upgrade-room-config.sql
  const v = await supabase.from("room_devices_visible").select("id, facility_id, label, last_seen_at").eq("facility_id", facilityId).maybeSingle();
  if (!v.error) return { data: v.data as DeviceRow | null };
  const t = await supabase.from("room_devices").select("id, facility_id, label, last_seen_at").eq("facility_id", facilityId).maybeSingle();
  return { data: t.error ? null : (t.data as DeviceRow | null) };
}

const LIVE_MS = 10_000;     // backup poll; Realtime normally delivers changes within ~0.5 s
const WEEK_MS = 60_000;     // slow poll: a week of events for the room's weekly counts

// labels for the room log live in lib/room-events.ts (shared with the manager overview)


/**
 * One facility, opened from the admin Smart room grid: a 3D twin fed by the
 * room's device (or by its bookings if it has none), live readings,
 * today's schedule, the room log and what the room did this week.
 */
export default function FacilityDetail({ facility, rule, onBack, canSetup = true }: {
  facility: Facility;
  rule?: FacilityRule;
  /** without it the page sits inside another room view: no back button or title */
  onBack?: () => void;
  /** admins change what is wired to the device; managers only see the room */
  canSetup?: boolean;
}) {
  const [device, setDevice] = useState<DeviceRow | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [bookings, setBookings] = useState<Bk[]>([]);
  // this week's counts (releases, extensions...), worked out once per minute, not every clock tick
  const [week, setWeek] = useState<EnergyReport | null>(null);
  const [polledAt, setPolledAt] = useState(0);
  const [nowMs, setNowMs] = useState(0);

  const loadLive = useCallback(async () => {
    const today = myDateKey();
    const [{ data: dev }, { data: ev }, { data: bk }] = await Promise.all([
      findDevice(facility.id),
      supabase.from("room_events").select("id, at, kind, detail, reservation_id")
        .eq("facility_id", facility.id).order("at", { ascending: false }).limit(60),
      supabase.from("reservations")
        .select("id, start_time, end_time, status, checked_in_at, cancel_reason, participants, profiles(full_name)")
        .eq("facility_id", facility.id)
        .gte("start_time", myAt(today, "00:00").toISOString())
        .lt("start_time", myAt(today, "23:59").toISOString())
        .order("start_time"),
    ]);
    setDevice((dev as DeviceRow | null) ?? null);
    setEvents((ev as Ev[]) ?? []);
    setBookings((bk as unknown as Bk[]) ?? []);
    const t = Date.now();
    setPolledAt(t);
    setNowMs(t);
  }, [facility.id]);

  const loadWeek = useCallback(async () => {
    const now = new Date();
    const { fromDay, toDay } = lastWeek(now);
    const since = new Date(myAt(fromDay, "00:00").getTime() - 86_400_000).toISOString();
    const [{ data: ev }, { data: bk }] = await Promise.all([
      supabase.from("room_events").select("id, at, kind, detail, reservation_id")
        .eq("facility_id", facility.id).gte("at", since).order("at", { ascending: false }).limit(3000),
      supabase.from("reservations")
        .select("id, start_time, end_time, status, checked_in_at, cancel_reason, participants, profiles(full_name)")
        .eq("facility_id", facility.id).gte("start_time", since),
    ]);
    setWeek(energyReport((ev as Ev[]) ?? [], (bk as unknown as Bk[]) ?? [], fromDay, toDay, now));
  }, [facility.id]);

  useEffect(() => {
    const first = setTimeout(() => { loadLive(); loadWeek(); }, 0);
    const clock = setInterval(() => setNowMs(Date.now()), 1000);   // countdown + "updated 3 s ago"

    // Realtime: reload the moment the room reports something or a booking changes
    // (needs upgrade-realtime.sql; without it the polling above still works).
    let pending: ReturnType<typeof setTimeout> | null = null;
    const soon = () => {                      // a burst of events -> one reload
      if (pending) return;
      pending = setTimeout(() => { pending = null; loadLive(); }, 250);
    };
    const channel = supabase.channel(`room-live-${facility.id}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "room_events", filter: `facility_id=eq.${facility.id}` }, soon)
      .on("postgres_changes", { event: "*", schema: "public", table: "reservations", filter: `facility_id=eq.${facility.id}` }, soon)
      .subscribe();

    return () => {
      clearTimeout(first); clearInterval(clock);
      if (pending) clearTimeout(pending);
      supabase.removeChannel(channel);
    };
  }, [loadLive, loadWeek, facility.id]);
  // backup polls, paused while the tab is hidden
  useAutoRefresh(loadLive, LIVE_MS);
  useAutoRefresh(loadWeek, WEEK_MS);

  const now = new Date(nowMs || 0);
  const reading = twinReading({
    events, bookings, facilityActive: facility.status === "active",
    hasDevice: !!device, lastSeenAt: device?.last_seen_at ?? null, now,
  });
  const running = reading.running as Bk | null;
  const secsLeft = running ? Math.max(0, Math.floor((new Date(running.end_time).getTime() - nowMs) / 1000)) : 0;
  const counts = device ? week?.counts ?? null : null;
  // what the device is: the board it reports first (the stored one can be an old guess)
  const reported = (device?.report as { board?: unknown } | null)?.board;
  const board = isBoard(reported) ? reported : isBoard(device?.board) ? device.board : null;
  const sim = board ? isSim(board) : false;
  const liveFrom = board ? (sim ? "Wokwi" : BOARDS[board].label) : "the device";
  const statusText = { free: "Free now", booked: "Booked - waiting for check-in", in_use: "In use", offline: "Offline", inactive: "Offline for maintenance" }[reading.status];
  const ago = polledAt ? Math.max(0, Math.round((nowMs - polledAt) / 1000)) : null;

  return (
    <div className="animate-step-in space-y-6">
      {/* header */}
      <div className="flex flex-wrap items-center gap-3">
        {onBack && (
        <Button variant="outline" size="sm" className="gap-1.5" onClick={onBack}>
          <ArrowLeft className="h-4 w-4" /> All rooms
        </Button>
        )}
        {onBack && (
        <div className="min-w-0">
          <h2 className="font-display text-2xl font-semibold leading-tight">{facility.name}</h2>
          <p className="flex flex-wrap items-center gap-1.5 pt-0.5 text-sm text-muted-foreground">
            <MapPin className="h-3.5 w-3.5" /> {facility.venue} · {typeLabel(facility.type)} ·
            <Users2 className="h-3.5 w-3.5" /> {facility.capacity}
          </p>
        </div>
        )}
        <div className={`flex flex-wrap items-center gap-2 ${onBack ? "ml-auto" : ""}`}>
          <Badge variant={reading.status === "in_use" ? "destructive" : reading.status === "free" ? "outline" : "secondary"}
            className={reading.status === "free" ? "border-available/40 bg-available/10 text-available-text" : undefined}>
            {statusText}
          </Badge>
          {reading.source === "device" ? (
            <span className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${reading.online ? "" : "border-destructive/50 text-destructive"}`}>
              {reading.online ? (
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
              ) : <WifiOff className="h-3.5 w-3.5" />}
              {reading.online ? `Live from ${liveFrom}` : "Device offline"}
              {ago !== null && <span className="text-muted-foreground">· {ago}s ago</span>}
            </span>
          ) : (
            <span className="rounded-full border px-2.5 py-1 text-xs text-muted-foreground">
              No smart device - shown from bookings
            </span>
          )}
        </div>
      </div>

      {/* twin + live panel */}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card className="overflow-hidden p-0">
          <div className="h-[340px] bg-gradient-to-b from-muted/30 to-muted/60 sm:h-[460px] 2xl:h-[540px]">
            <RoomTwin type={facility.type} capacity={facility.capacity} state={reading} />
          </div>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 py-4">
              {running ? (
                <div className={`rounded-xl border p-3 ${secsLeft <= 600 ? "border-primary/50 bg-accent/40" : ""}`}>
                  <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Booking now</p>
                  <p className="font-medium">{running.profiles?.full_name ?? "Student"} · {running.participants} people</p>
                  <p className="text-sm text-muted-foreground">
                    {fmtTime(new Date(running.start_time))} - {fmtTime(new Date(running.end_time))}
                    {running.checked_in_at ? " · checked in" : " · not checked in yet"}
                  </p>
                  <p className="font-display pt-1 text-2xl font-semibold tabular-nums">
                    {Math.floor(secsLeft / 60)}:{String(secsLeft % 60).padStart(2, "0")}
                    <span className="pl-1.5 text-sm font-normal text-muted-foreground">left</span>
                  </p>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed p-3 text-sm text-muted-foreground">No booking running right now.</div>
              )}
              {/* live tiles with the remote control built in (only for rooms with a device) */}
              <RoomControls facilityId={facility.id} controllable={!!device}
                caps={capabilities(device ? parseConfig(device.config) : null)}
                state={{
                  people: reading.people, lights: reading.lights, ac: reading.ac, door: reading.doorOpen,
                  unlocked: reading.source === "device" ? reading.unlocked : undefined,
                }} />
            </CardContent>
          </Card>

        </div>
      </div>

      {/* schedule + log */}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="font-display flex items-center gap-2"><CalendarDays className="h-5 w-5 text-primary" /> Today</CardTitle>
            <CardDescription>
              {rule ? `Open ${rule.open_time.slice(0, 5)}-${rule.close_time.slice(0, 5)} · ${rule.min_duration_mins}-${rule.max_duration_mins} min · ${rule.auto_approve ? "instant booking" : "needs approval"}` : "Bookings today"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {bookings.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">No bookings today.</p>
            ) : (
              <ol className="space-y-2">
                {bookings.map((b) => {
                  const isNow = running?.id === b.id;
                  const ended = new Date(b.end_time).getTime() <= nowMs;
                  // finished or cancelled: muted colours, not opacity (opacity took the badge below AA contrast)
                  const done = ended || b.status === "cancelled";
                  return (
                    <li key={b.id} className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${isNow ? "border-primary/50 bg-accent/40" : ""} ${done ? "border-dashed text-muted-foreground" : ""}`}>
                      <span className="w-28 shrink-0 text-sm font-medium tabular-nums">
                        {fmtTime(new Date(b.start_time))} - {fmtTime(new Date(b.end_time))}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-sm">{b.profiles?.full_name ?? "Student"}</span>
                      <Badge variant={done ? "outline" : b.status === "approved" ? "default" : b.status === "pending" ? "secondary" : "outline"}
                        className={done ? "text-muted-foreground" : undefined}>
                        {b.cancel_reason === "no_checkin" ? "released" : b.checked_in_at ? "checked in" : b.status}
                      </Badge>
                    </li>
                  );
                })}
              </ol>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="font-display flex items-center gap-2">
              {device ? <Wifi className="h-5 w-5 text-primary" /> : <Cpu className="h-5 w-5 text-primary" />} Room log
            </CardTitle>
            <CardDescription>{device ? `What ${device.label} reported, newest first` : "This room has no smart device"}</CardDescription>
          </CardHeader>
          <CardContent className="max-h-[22rem] overflow-y-auto">
            {!device ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Connect a device to this room to get live readings: Smart room, then Connect a room.
              </p>
            ) : events.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {sim ? "Nothing yet - start the Wokwi simulation." : "Nothing yet - switch the device on."}
              </p>
            ) : (
              <ol className="space-y-1.5">
                {events.filter((e) => e.kind !== "heartbeat").slice(0, 30).map((e) => (
                  <li key={e.id} className="flex items-center gap-2 text-sm">
                    <span className={`h-2 w-2 shrink-0 rounded-full ${WARN.has(e.kind) ? "bg-destructive" : "bg-primary"}`} />
                    <span className="min-w-0 flex-1 truncate">{EVENT_LABEL[e.kind] ?? e.kind}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {fmtRelativeDay(myDateKey(new Date(e.at)), now)}, {fmtTime(new Date(e.at))}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </CardContent>
        </Card>
      </div>


      {/* what is wired to the device (admins change it; the device restarts with it) */}
      {device && canSetup && <RoomSetup key={`${device.id}-${device.config_version ?? 0}`} device={device} onSaved={loadLive} />}

      {/* what the room did this week */}
      {counts && (
        <Card>
          <CardHeader>
            <CardTitle className="font-display flex items-center gap-2"><CalendarDays className="h-5 w-5 text-primary" /> Last 7 days</CardTitle>
            <CardDescription>What the room&apos;s device did on its own this week.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-2 text-center sm:grid-cols-5">
              {([
                ["No-shows released", counts.noShowsReleased],
                ["Early releases", counts.earlyReleases],
                ["Extensions", counts.extensions],
                ["Overstays", counts.overstays],
                ["Reminders", counts.reminders],
              ] as const).map(([label, n]) => (
                <div key={label} className="rounded-lg border bg-muted/30 px-2 py-2">
                  <p className="font-display text-xl font-semibold">{n}</p>
                  <p className="text-[11px] text-muted-foreground">{label}</p>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
