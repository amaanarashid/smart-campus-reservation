"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { supabase } from "@/lib/supabase";
import { busyQuery } from "@/lib/busy";
import { accessLabel, accessMessage, canBook, limitProblem, limitsLabel } from "@/lib/access";
import { STRIKE_DAYS, canRelease, strikeBanner, strikeProblem, strikeStatus, type StrikeRow } from "@/lib/strikes";
import {
  BusySlot, Facility, FacilityRule, Profile, Reservation, Equipment, typeLabel,
} from "@/lib/types";
import {
  recommendAcross, learnPeakHours, updateWeights, ScoredSlot, PeakModel,
  DEFAULT_WEIGHTS, DEFAULT_PEAKS,
} from "@/lib/recommend";
import {
  initBandit, isBanditState, rankWithBandit, cascadeUpdate, compactBandit,
} from "@/lib/bandit";
import { usualHour } from "@/lib/suggest";
import { addDays, fmtDay, fmtRelativeDay, fmtTime, myAt, myDateKey, myTimeKey } from "@/lib/time";
import {
  clampDuration, durationOptions, firstSlot, fmtDuration, freeLevel, peopleChoices, recentRequests, timeGroups, timeOptions,
} from "@/lib/booking-form";
import {
  allocate, bestFitRoom, maxCapacity, mergeRules, noRoomReason, spreadTimes, type Want,
} from "@/lib/allocate";
import { dayLevel, weekStart } from "@/lib/week";
import { ensureProfile } from "@/lib/profile";
import { useAutoRefresh } from "@/lib/use-auto-refresh";

// the chat widget loads after the booking page, in its own bundle
const Chatbot = dynamic(() => import("@/components/chatbot"));
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import AppToaster from "@/components/app-toaster";
import AppShell from "@/components/app-shell";
import FacilityIso from "@/components/facility-iso";
import VenueArt from "@/components/venue-art";
import PopularTimes from "@/components/popular-times";
import SlotSuggestions from "@/components/slot-suggestions";
import { AnswerChip, BigChoice, BookingSteps, Disclosure, Meter, WizardProgress } from "@/components/booking-ui";
import BookingConfirmed from "@/components/booking-confirmed";
import DayPicker from "@/components/day-picker";
import WeekCalendar from "@/components/week-calendar";
import IdeasPanel from "@/components/ideas-panel";
import ReportProblemDialog, { CATEGORY_ICON } from "@/components/report-problem-dialog";
import {
  canReport, issuesByFacility, REPORT_CATEGORIES, REPORT_STATUS,
  type ReportCategory, type ReportUrgency, type RoomReport,
} from "@/lib/reports";
import { logEvent } from "@/lib/evaluation";
import {
  CalendarDays, CalendarPlus, Clock, CheckCircle2, ChevronDown, ArrowLeft, BarChart3, History, PackagePlus,
  MapPin, Users2, User, UsersRound, Zap, Sun, Sunrise, Sunset, Moon, DoorOpen, ArrowRight, CalendarX, Copy, KeyRound, Loader2, MessageSquareWarning, Lock,
  TriangleAlert, LogOut, List,
} from "lucide-react";

const STATUS_COLOR: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  approved: "default", pending: "secondary", rejected: "destructive", cancelled: "outline",
};
const STATUS_LABEL: Record<string, string> = {
  approved: "Confirmed", pending: "Waiting for approval", rejected: "Declined", cancelled: "Cancelled",
};

/** Index for the .stagger utility: list items cascade in 55 ms apart. */
const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

const capitalise = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** Chart range for rooms: earliest opening to latest closing. */
function hoursOf(rs: FacilityRule[]) {
  if (rs.length === 0) return { open: 8, close: 22 };
  return {
    open: Math.min(...rs.map((r) => Number(r.open_time.slice(0, 2)))),
    close: Math.min(24, Math.max(...rs.map((r) => Number(r.close_time.slice(0, 2)) + (r.close_time.slice(3, 5) !== "00" ? 1 : 0)))),
  };
}

/** Icon per part of the day in the start-time list. */
const PART_ICON: Record<string, ReactNode> = {
  "Early hours": <Moon className="h-3.5 w-3.5" aria-hidden />,
  Morning: <Sunrise className="h-3.5 w-3.5" aria-hidden />,
  Afternoon: <Sun className="h-3.5 w-3.5" aria-hidden />,
  Evening: <Sunset className="h-3.5 w-3.5" aria-hidden />,
  Night: <Moon className="h-3.5 w-3.5" aria-hidden />,
};

/** How many upcoming bookings the desktop side column shows. */
const RAIL_MAX = 3;

function DashboardSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true" aria-label="Loading your bookings and rooms">
      <div className="skeleton h-10 w-64 max-w-full rounded-lg" />
      <div className="rounded-xl border bg-card p-6">
        <div className="skeleton h-4 w-48" />
        <div className="skeleton mt-4 h-6 w-64 max-w-full" />
        <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton h-44 rounded-xl" />)}
        </div>
      </div>
    </div>
  );
}

export default function StudentDashboard() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [rules, setRules] = useState<Record<string, FacilityRule>>({});
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [busyNow, setBusyNow] = useState<Set<string>>(new Set());
  const [myBookings, setMyBookings] = useState<Reservation[]>([]);
  // rooms fitted with a smart door: check-in happens at the keypad, not in the app
  const [doorRooms, setDoorRooms] = useState<Set<string>>(new Set());
  const [codes, setCodes] = useState<Record<string, { code: string; hint: string }>>({});

  // one task on screen at a time
  const [view, setView] = useState<"book" | "bookings">("book");
  const [justBooked, setJustBooked] = useState<string | null>(null);
  // "My bookings" as a list or as a week; the week is read on its own, so any week can be opened
  const [bookingsAs, setBookingsAs] = useState<"list" | "week">("list");
  const [weekOf, setWeekOf] = useState<string>(() => weekStart(myDateKey()));
  const [weekRows, setWeekRows] = useState<{ key: string; rows: Reservation[] }>({ key: "", rows: [] });
  const [weekPick, setWeekPick] = useState<string | null>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);

  // navigation: venue -> (kind, when a venue has several) -> booking form.
  // The student never picks a room: allocate() does, when they book.
  const [venue, setVenue] = useState<string | null>(null);
  const [kind, setKind] = useState<string | null>(null);   // category_id
  // step-by-step form: 0 = how many, 1 = how long, 2 = when
  const [wizStep, setWizStep] = useState(0);
  const [whenMode, setWhenMode] = useState<"soonest" | "today" | "tomorrow" | "date" | null>(null);
  // 12 am - 6 am start times stay folded away unless asked for (24-hour rooms)
  const [showEarly, setShowEarly] = useState(false);
  // highlight an answer only once the student has given it, never a default
  const [peoplePicked, setPeoplePicked] = useState(false);
  const [lengthPicked, setLengthPicked] = useState(false);
  const bookingCardRef = useRef<HTMLElement>(null);
  // bookings of the chosen kind per day ("kind|day"), to show which start
  // times still have a free room and which room the request would get
  const [busyCache, setBusyCache] = useState<Record<string, BusySlot[]>>({});
  const [busyTick, setBusyTick] = useState(0);
  // the same for every bookable day at once, for the "Pick a date" calendar
  const [rangeBusy, setRangeBusy] = useState<{ key: string; byDay: Record<string, BusySlot[]> } | null>(null);

  // booking form
  const [date, setDate] = useState<string>(() => myDateKey());
  // empty until a kind is opened; then the soonest bookable start, or what the student picked
  const [startTime, setStartTime] = useState("");
  const [duration, setDuration] = useState(60);
  const [participants, setParticipants] = useState(2);
  const [purpose, setPurpose] = useState("");
  const [equipReq, setEquipReq] = useState<Record<string, number>>({});
  const [suggestions, setSuggestions] = useState<ScoredSlot[] | null>(null);
  // what the student asked for when the suggestions were produced; the form
  // may change afterwards, but learning must be against the original request
  const [suggestCtx, setSuggestCtx] = useState<{ preferredHour: number; peaks: PeakModel } | null>(null);
  // Suggestions offered up front, before the student asks for a time. `key`
  // says which room/day/length/group they were worked out for.
  const [offers, setOffers] = useState<{ key: string; slots: ScoredSlot[]; preferredHour: number | null; peaks: PeakModel } | null>(null);
  // An offered slot the student tapped. The model learns from it only if that
  // exact slot is then booked; changing the time afterwards teaches nothing.
  const [pickedOffer, setPickedOffer] = useState<{
    slot: ScoredSlot; rank: number; list: ScoredSlot[]; preferredHour: number | null; peaks: PeakModel;
  } | null>(null);
  const offerLogged = useRef("");
  const [checking, setChecking] = useState(false);
  // which suggestion is being booked right now; blocks double clicks
  const [bookingKey, setBookingKey] = useState<string | null>(null);
  const [showPast, setShowPast] = useState(false);
  const [extendingId, setExtendingId] = useState<string | null>(null);
  /** two-step cancel: the booking waiting for "Yes, cancel" (heuristic review: no undo for a cancel) */
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);
  /** "Can't make it" (too late to cancel): the booking waiting for "Yes, release it" */
  const [confirmRelease, setConfirmRelease] = useState<string | null>(null);
  const [releasingId, setReleasingId] = useState<string | null>(null);
  /** "Check out": a checked-in booking waiting for "Yes, check out", and the one being checked out */
  const [confirmCheckout, setConfirmCheckout] = useState<string | null>(null);
  const [checkingOutId, setCheckingOutId] = useState<string | null>(null);
  /** own no-shows from the strike window (upgrade-strikes.sql) */
  const [strikeRows, setStrikeRows] = useState<StrikeRow[]>([]);
  // room feedback
  const [myReports, setMyReports] = useState<RoomReport[]>([]);
  const [openIssues, setOpenIssues] = useState<{ facility_id: string; category: ReportCategory; urgency: ReportUrgency }[]>([]);
  const [reportFor, setReportFor] = useState<Reservation | null>(null);
  // A clock the UI re-renders from. Reading Date.now() during render is impure
  // (React Compiler can memoise it, leaving check-in buttons and deadlines
  // stale); this ticks every 30 s so time-dependent UI stays current.
  const [nowMs, setNowMs] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const loadBookings = useCallback(async (uid: string) => {
    const { data } = await supabase
      .from("reservations").select("*").eq("user_id", uid)
      .order("start_time", { ascending: false }).limit(20);
    setMyBookings((data as Reservation[]) ?? []);
    // own no-shows in the strike window; the last 20 bookings above may not reach back that far
    const { data: missed } = await supabase
      .from("reservations").select("*").eq("user_id", uid).eq("no_show", true)
      .gte("start_time", new Date(Date.now() - STRIKE_DAYS * 86_400_000).toISOString());
    setStrikeRows((missed as StrikeRow[]) ?? []);
    // own reports + known open issues (upgrade-room-reports.sql; absent = none)
    const [{ data: rep }, { data: iss }] = await Promise.all([
      supabase.from("room_reports").select("*").eq("reporter_id", uid).order("created_at", { ascending: false }).limit(50),
      supabase.from("facility_open_issues").select("facility_id, category, urgency"),
    ]);
    setMyReports((rep as RoomReport[]) ?? []);
    setOpenIssues((iss as { facility_id: string; category: ReportCategory; urgency: ReportUrgency }[]) ?? []);
  }, []);

  /**
   * Rooms, their rules and which have a smart door. Re-read on every auto
   * refresh and right before booking, so a room an admin closed or resized
   * a moment ago is never offered or picked with old numbers.
   */
  const loadCatalog = useCallback(async () => {
    const [{ data: f, error: fErr }, { data: r, error: rErr }, { data: doors }] = await Promise.all([
      supabase.from("facilities_full").select("*").eq("status", "active").order("name"),
      supabase.from("effective_facility_rules").select("*"),
      // view added by upgrade-room-access.sql; if it is not there yet, no doors
      supabase.from("door_facilities").select("facility_id"),
    ]);
    if (fErr || rErr) return { error: (fErr ?? rErr)!.message, facilities: null, rules: null };
    const list = (f as Facility[]) ?? [];
    const map: Record<string, FacilityRule> = {};
    (r as FacilityRule[] | null)?.forEach((x) => { map[x.facility_id] = x; });
    setFacilities(list);
    setRules(map);
    setDoorRooms(new Set((doors ?? []).map((d: { facility_id: string }) => d.facility_id)));
    return { error: null, facilities: list, rules: map };
  }, []);

  useEffect(() => {
    (async () => {
      const p = await ensureProfile();
      if (!p) { router.replace("/login"); return; }
      setProfile(p);
      // all first-load reads at once (one round trip of waiting, not five in a row)
      const nowIso = new Date().toISOString();
      const [catalog, { data: e }, { data: cur }] = await Promise.all([
        loadCatalog(),
        supabase.from("equipment").select("*").order("name"),
        // which facilities are in use right now?
        busyQuery((t) => supabase
          .from(t).select("facility_id")
          .in("status", ["pending", "approved"])
          .lte("start_time", nowIso).gte("end_time", nowIso)),
        loadBookings(p.id),
      ]);
      if (catalog.error) {
        setLoadError(catalog.error);
        console.error("student load:", catalog.error);
      }
      setEquipment((e as Equipment[]) ?? []);
      setBusyNow(new Set(((cur as { facility_id: string }[] | null) ?? []).map((x) => x.facility_id)));
      setNowMs(Date.now());
      setLoading(false);
    })();
  }, [router, loadBookings, loadCatalog]);

  // keep "My bookings", in-use badges and known issues current without reloading
  useAutoRefresh(async () => {
    if (!profile) return;
    const nowIso = new Date().toISOString();
    const [{ data: cur }] = await Promise.all([
      busyQuery((t) => supabase.from(t).select("facility_id")
        .in("status", ["pending", "approved"]).lte("start_time", nowIso).gte("end_time", nowIso)),
      loadBookings(profile.id),
      loadCatalog(),          // capacity, rules or a room closed by an admin
    ]);
    setBusyNow(new Set((cur ?? []).map((x) => x.facility_id)));
    setBusyTick((t) => t + 1);
    setNowMs(Date.now());
  }, 20_000, !loading && !!profile);

  // ---------- booking ----------
  function buildWindow(): { start: Date; end: Date } {
    const start = myAt(date, startTime);
    return { start, end: new Date(start.getTime() + duration * 60000) };
  }

  /**
   * Checks that do not depend on which room is picked. Each room's own hours
   * and lengths are left to allocate(), and the database checks it all again.
   */
  function validateRequest(start: Date, end: Date): string | null {
    if (!kind || kindRooms.length === 0) return "Pick what you want to book first.";
    const now = new Date();
    if (start <= now) return "That time is in the past.";
    if (participants > maxPeople)
      return `The biggest ${kindName.toLowerCase()} here holds ${maxPeople}; make the group smaller.`;
    // fair-use limits are set per kind, so any room's rule carries them
    const anyRule = rules[kindRooms[0].id];
    const limit = limitProblem(kindName, anyRule,
      myBookings.map((b) => ({ ...b, sameType: facilities.find((x) => x.id === b.facility_id)?.category_id === kind })),
      start, end, now);
    if (limit) return limit;
    // missed-booking limits (same wording as the database)
    const upcoming = myBookings.filter((b) => (b.status === "pending" || b.status === "approved") && new Date(b.end_time) > now).length;
    const strike = strikeProblem(strikeStatus(strikeRows, now), start, upcoming, now);
    if (strike) return strike;
    return null;
  }

  /** All bookings in these rooms on one day (Malaysia time). */
  async function fetchDayBusy(ids: string[], day: string): Promise<BusySlot[]> {
    if (ids.length === 0) return [];
    const from = myAt(day, "00:00").toISOString();
    const to = myAt(addDays(day, 1), "00:00").toISOString();
    const { data } = await busyQuery((t) => supabase.from(t).select("id,facility_id,start_time,end_time,status")
      .in("facility_id", ids).in("status", ["pending", "approved"])
      .lt("start_time", to).gt("end_time", from));
    return (data as BusySlot[] | null) ?? [];
  }

  async function equipmentShortfall(start: Date, end: Date): Promise<string | null> {
    const wanted = Object.entries(equipReq).filter(([, q]) => q > 0);
    if (wanted.length === 0) return null;
    // reservations overlapping the window anywhere on campus (equipment pools
    // are shared across facilities of the same type)
    const { data: overlapping } = await busyQuery((t) => supabase
      .from(t).select("id")
      .in("status", ["pending", "approved"])
      .lt("start_time", end.toISOString()).gt("end_time", start.toISOString()));
    const ids = (overlapping ?? []).map((x) => x.id);
    const used: Record<string, number> = {};
    if (ids.length > 0) {
      const { data: re } = await supabase
        .from("reservation_equipment").select("equipment_id, qty")
        .in("reservation_id", ids);
      (re ?? []).forEach((x) => { used[x.equipment_id] = (used[x.equipment_id] ?? 0) + x.qty; });
    }
    for (const [eqId, qty] of wanted) {
      const item = equipment.find((e) => e.id === eqId);
      if (!item) continue;
      const free = item.total_qty - (used[eqId] ?? 0);
      if (qty > free)
        return `Only ${Math.max(free, 0)} of "${item.name}" available at that time (you asked for ${qty}).`;
    }
    return null;
  }

  /**
   * Pick the room and book it. Rooms are tried best first (allocate); if the
   * database says one was taken in the same moment, the next one is tried.
   * The insert is an ordinary student request, so enforce_booking_rules()
   * still checks it - do not move this into a SECURITY DEFINER function,
   * the trigger skips those.
   */
  async function allocateAndBook(start: Date, end: Date, fromSuggestion?: ScoredSlot, rank?: number) {
    if (!profile || !kind) return;

    const shortfall = await equipmentShortfall(start, end);
    if (shortfall) { toast.error(shortfall); return; }

    // the rooms as they are now, not as they were when the page opened: an
    // admin may have closed one or changed its capacity or rules since
    const catalog = await loadCatalog();
    const nowRules = catalog.rules ?? rules;
    const rooms = (catalog.facilities ?? facilities).filter((f) =>
      f.venue === venue && f.category_id === kind && canBook(nowRules[f.id], profile.member_type));
    if (rooms.length === 0) { toast.error(`No ${kindName.toLowerCase() || "room"} here is open for booking right now.`); return; }

    const day = myDateKey(start);
    const fresh = await fetchDayBusy(rooms.map((f) => f.id), day);
    setBusyCache((c) => ({ ...c, [`${kind}|${day}`]: fresh }));
    const want: Want = { start, end, participants };
    const order = allocate(rooms, nowRules, fresh, want, new Date(), { avoid: urgentRooms });
    if (order.length === 0) {
      toast.error(noRoomReason(rooms, nowRules, fresh, want, new Date()));
      await suggestAlternatives(start);
      return;
    }

    let refused: string | null = null;
    for (const room of order) {
      const status = nowRules[room.id]?.auto_approve ? "approved" : "pending";
      const { data: created, error } = await supabase.from("reservations").insert({
        facility_id: room.id, user_id: profile.id,
        start_time: start.toISOString(), end_time: end.toISOString(),
        participants, purpose: purpose || null, status,
      }).select().single();
      // taken between our check and the insert: try the next room
      if (error?.message.includes("no_overlap")) continue;
      // this room's own rules said no (closed, too small, hours changed a
      // moment ago): another room of the same kind may still fit
      if (error?.code === "23514") { refused = error.message; continue; }
      if (error || !created) { toast.error(error?.message ?? "Booking failed"); return; }
      await afterBooking(created as Reservation, start, end, fromSuggestion, rank);
      return;
    }
    toast.error(refused ?? "Those rooms were taken just now - here are the closest free times.");
    await suggestAlternatives(start);
  }

  async function afterBooking(created: Reservation, start: Date, end: Date,
    fromSuggestion?: ScoredSlot, rank?: number) {
    if (!profile) return;
    const eqRows = Object.entries(equipReq)
      .filter(([, q]) => q > 0)
      .map(([equipment_id, qty]) => ({ reservation_id: created.id, equipment_id, qty }));
    if (eqRows.length > 0) {
      const { error: eqErr } = await supabase.from("reservation_equipment").insert(eqRows);
      if (eqErr) toast.warning("Booked, but equipment request failed: " + eqErr.message);
    }

    if (fromSuggestion && suggestions) {
      const idx = rank ?? 0;
      logEvent("rec_accepted", {
        num: idx,
        note: `same_facility=${fromSuggestion.features[4]};day_offset=${Math.round(1 / fromSuggestion.features[5] - 1)}`,
      });
      // learn against the hour the student ASKED for
      const ctx = suggestCtx ?? { preferredHour: Number(startTime.split(":")[0]), peaks: DEFAULT_PEAKS };
      await learnFrom(suggestions, idx, ctx.preferredHour, ctx.peaks);
    } else if (pickedOffer
      && pickedOffer.slot.start.getTime() === start.getTime() && pickedOffer.slot.end.getTime() === end.getTime()) {
      // booked exactly the offered time they tapped (the room is picked for
      // them, so any room counts); logged apart from the "time is taken"
      // suggestions so the two acceptance rates stay separate
      const s = pickedOffer.slot;
      logEvent("rec_offer_accepted", {
        num: pickedOffer.rank,
        note: `same_facility=${s.features[4]};day_offset=${Math.round(1 / s.features[5] - 1)}`,
      });
      await learnFrom(pickedOffer.list, pickedOffer.rank, pickedOffer.preferredHour, pickedOffer.peaks);
    }
    setPickedOffer(null);
    setOffers(null);
    setSuggestions(null);
    setSuggestCtx(null);
    setEquipReq({});
    await loadBookings(profile.id);
    // done: show the new booking and leave the form ready for next time
    setPurpose("");
    setStartTime("");
    setDate(myDateKey());
    setKind(null);
    setVenue(null);
    setWizStep(0);
    setWhenMode(null);
    setJustBooked(created.id);
    setBookingsAs("list");
    setView("bookings");
    window.scrollTo(0, 0);
  }

  /**
   * Feedback from one accepted suggestion: the baseline weights and the
   * bandit (cascade over the list the student actually saw).
   */
  async function learnFrom(list: ScoredSlot[], idx: number, preferredHour: number | null, peaks: PeakModel) {
    if (!profile || !list[idx]) return;
    const newW = updateWeights(profile.rec_weights ?? DEFAULT_WEIGHTS, list[idx], preferredHour, peaks);
    const stored = profile.rec_bandit;
    const current = isBanditState(stored) ? stored : initBandit();
    const newB = compactBandit(cascadeUpdate(current, list, idx));

    const { error: upErr } = await supabase
      .from("profiles").update({ rec_weights: newW, rec_bandit: newB }).eq("id", profile.id);
    if (upErr) {
      // rec_bandit column missing until upgrade-recommender.sql is run;
      // still save the baseline weights rather than lose both
      console.warn("bandit not saved:", upErr.message);
      await supabase.from("profiles").update({ rec_weights: newW }).eq("id", profile.id);
      setProfile({ ...profile, rec_weights: newW });
    } else {
      setProfile({ ...profile, rec_weights: newW, rec_bandit: newB });
    }
  }

  /**
   * Free slots for a request, across every room of the kind, ranked by the
   * student's bandit. The room the group fits best stands in as the
   * "requested" room, so the same-room factor means "best-sized room".
   * `wide` keeps a longer candidate list so a varied shortlist can be cut from it.
   */
  async function findSlots(requested: Facility, day: string, dur: number, people: number, preferredHour: number | null, wide: boolean) {
    const LOOK_AHEAD = 2;

    // every facility of the same category is a candidate
    const ids = facilities.filter((x) => x.category_id === requested.category_id).map((x) => x.id);
    const from = myAt(day, "00:00").toISOString();
    const to = myAt(addDays(day, LOOK_AHEAD + 1), "00:00").toISOString();
    const since = myAt(addDays(myDateKey(), -60), "00:00").toISOString();

    const [{ data: res }, { data: hist }] = await Promise.all([
      // bookings over the whole search window, for conflict checks
      busyQuery((t) => supabase.from(t).select("id,facility_id,start_time,end_time,status")
        .in("facility_id", ids).in("status", ["pending", "approved"])
        .lt("start_time", to).gt("end_time", from)),
      // recent demand for this category, for learning peak hours
      busyQuery((t) => supabase.from(t).select("start_time,end_time,status")
        .in("facility_id", ids).in("status", ["pending", "approved"])
        .gte("start_time", since)),
    ]);

    const peaks = learnPeakHours(hist ?? []);
    const out = recommendAcross({
      requested, facilities: facilities.filter((x) => canBook(rules[x.id], profile?.member_type)), rules,
      reservations: (res as BusySlot[] | null) ?? [],
      date: day, durationMins: dur, participants: people, preferredHour,
      weights: profile?.rec_weights ?? DEFAULT_WEIGHTS,
      peaks, lookAheadDays: LOOK_AHEAD,
      ...(wide ? { limit: 48, perFacility: 16 } : {}),
    });

    const stored = profile?.rec_bandit;
    const bandit = isBanditState(stored) ? stored : initBandit();
    return { out, peaks, ranked: rankWithBandit(out.slots, bandit) };
  }

  /** Nothing free for the request: the closest free times instead (they book on tap). */
  async function suggestAlternatives(asked: Date) {
    const requested = bestFitRoom(kindRooms, participants);
    if (!requested) return;
    const day = myDateKey(asked);
    const preferredHour = Number(myTimeKey(asked).split(":")[0]);
    const { out, peaks, ranked } = await findSlots(requested, day, duration, participants, preferredHour, true);
    const shown = spreadTimes(ranked, 4);

    setSuggestions(shown);
    setSuggestCtx({ preferredHour, peaks });
    if (shown.length > 0) {
      logEvent("rec_shown", {
        num: shown.length,
        note: `peaks=${peaks.learned ? "learned" : "default"};lookahead=${out.usedLookAhead}`,
      });
    }
    if (shown.length === 0) toast.info(out.rejectedReason ?? "No free slots nearby - try another date.");
    else if (out.usedLookAhead)
      toast.info(`${fmtRelativeDay(day)} is full everywhere - showing the next days with space.`);
  }

  async function checkAndBook() {
    setChecking(true);
    setSuggestions(null);
    try {
      const { start, end } = buildWindow();
      const problem = validateRequest(start, end);
      if (problem) { toast.error(problem); return; }
      await allocateAndBook(start, end);
    } finally {
      setChecking(false);
    }
  }

  // ---------- derived ----------
  const venues = Array.from(new Set(facilities.map((f) => f.venue)));
  const venueFacilities = facilities.filter((f) => f.venue === venue);
  const venueHours = hoursOf(venueFacilities.map((f) => rules[f.id]).filter(Boolean));
  /** The kinds of space in a place, with whether this student may book them. */
  const kindsIn = (v: string | null) => {
    const out: { id: string; name: string; type: string; rooms: Facility[]; locked: boolean }[] = [];
    for (const f of facilities.filter((x) => x.venue === v)) {
      let k = out.find((x) => x.id === f.category_id);
      if (!k) {
        k = { id: f.category_id, name: f.category_name, type: f.type, rooms: [], locked: true };
        out.push(k);
      }
      k.rooms.push(f);
      if (canBook(rules[f.id], profile?.member_type)) k.locked = false;
    }
    return out.sort((a, b) => Number(a.locked) - Number(b.locked) || a.name.localeCompare(b.name));
  };
  const venueKinds = kindsIn(venue);
  // the rooms allocate() chooses from: this kind, here, and allowed for this student
  const kindRooms = venueFacilities.filter((f) => f.category_id === kind && canBook(rules[f.id], profile?.member_type));
  const kindName = kindRooms[0]?.category_name ?? "";
  const kindType = kindRooms[0]?.type ?? "";
  const maxPeople = maxCapacity(kindRooms);
  const formRule = mergeRules(kindRooms.map((f) => rules[f.id]));
  const kindHours = hoursOf(kindRooms.map((f) => rules[f.id]).filter(Boolean));
  const facilityEquipment = kind ? equipment.filter((e) => e.facility_type === kindType) : [];
  const durations = durationOptions(formRule);
  const clock = new Date(nowMs || 0);
  const starts = timeOptions(formRule, date, duration, clock);
  const slotReady = starts.includes(startTime);
  const equipCount = Object.values(equipReq).reduce((a, q) => a + q, 0);
  // rooms with an urgent open problem are given out last
  const urgentRooms = new Set(Object.entries(issuesByFacility(openIssues))
    .filter(([, v]) => v.urgent).map(([id]) => id));
  const todayKeyNow = myDateKey(clock);
  const busyFor = (day: string) => (kind ? busyCache[`${kind}|${day}`] ?? null : null);
  const busyForDay = busyFor(date);
  const wantAt = (t: string, day = date): Want => {
    const s = myAt(day, t);
    return { start: s, end: new Date(s.getTime() + duration * 60000), participants };
  };
  /** Rooms that could take a start time, best first; null while that day is loading. */
  const roomsAt = (t: string, day = date) => {
    const b = busyFor(day);
    return b ? allocate(kindRooms, rules, b, wantAt(t, day), clock, { avoid: urgentRooms }) : null;
  };
  const roomAt = (t: string) => roomsAt(t)?.[0] ?? null;
  const preview = slotReady ? roomAt(startTime) : null;
  // "Soonest": the first start today with a room free for this group and length
  const soonest = timeOptions(formRule, todayKeyNow, duration, clock).find((t) => (roomsAt(t, todayKeyNow)?.length ?? 0) > 0) ?? null;
  const previewRule = preview ? rules[preview.id] : null;
  const fullAtPick = slotReady && !!busyForDay && !preview;
  const allAuto = kindRooms.length > 0 && kindRooms.every((f) => rules[f.id]?.auto_approve);
  const noneAuto = kindRooms.every((f) => !rules[f.id]?.auto_approve);
  const shownRule = previewRule ?? (kindRooms[0] ? rules[kindRooms[0].id] : null);

  // which rooms of this kind can be booked, and how big: changes when an admin
  // closes, adds or resizes one (the catalog is re-read on every auto refresh)
  const roomsKey = kindRooms.map((f) => `${f.id}:${f.capacity}`).join(",");

  // load the chosen day and today (for "Soonest"), and again on auto-refresh
  useEffect(() => {
    if (!kind) return;
    let stale = false;
    const ids = kindRooms.map((f) => f.id);
    const days = Array.from(new Set([date, todayKeyNow]));
    (async () => {
      const lists = await Promise.all(days.map((d) => fetchDayBusy(ids, d)));
      if (stale) return;
      setBusyCache((c) => {
        const next = { ...c };
        days.forEach((d, i) => { next[`${kind}|${d}`] = lists[i]; });
        return next;
      });
    })();
    return () => { stale = true; };
    // kindRooms is read through roomsKey (a new array every render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, venue, date, todayKeyNow, busyTick, roomsKey]);

  // "Pick a date": every bookable day in one read, to show how free each one is
  const advanceDays = formRule?.max_advance_days ?? 0;
  const rangeKey = kind && whenMode === "date" ? `${kind}|${roomsKey}|${todayKeyNow}|${advanceDays}` : "";
  useEffect(() => {
    if (!rangeKey) return;
    let stale = false;
    const ids = kindRooms.map((f) => f.id);
    (async () => {
      const { data, error } = await busyQuery((t) => supabase.from(t).select("id,facility_id,start_time,end_time,status")
        .in("facility_id", ids).in("status", ["pending", "approved"])
        .lt("start_time", myAt(addDays(todayKeyNow, advanceDays + 1), "00:00").toISOString())
        .gt("end_time", myAt(todayKeyNow, "00:00").toISOString())
        .order("start_time").limit(1000));
      const rows = (data as BusySlot[] | null) ?? [];
      // no levels at all rather than wrong ones, if the read failed or was cut off
      if (stale || error || rows.length === 1000) return;
      const byDay: Record<string, BusySlot[]> = {};
      for (const b of rows) (byDay[myDateKey(new Date(b.start_time))] ??= []).push(b);
      setRangeBusy({ key: rangeKey, byDay });
    })();
    return () => { stale = true; };
    // kindRooms is read through rangeKey (a new array every render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey, busyTick]);
  /** How free a day is for this group and length; null while loading. */
  const levelOf = (day: string) => {
    if (rangeBusy?.key !== rangeKey) return null;
    const times = timeOptions(formRule, day, duration, clock);
    const taken = rangeBusy.byDay[day] ?? [];
    const free = times.filter((t) => allocate(kindRooms, rules, taken, wantAt(t, day), clock, { avoid: urgentRooms }).length > 0);
    return dayLevel(free.length, times.length);
  };

  // the week shown in "My bookings": re-read when the week or the bookings change
  const weekKey = view === "bookings" && bookingsAs === "week" && profile ? `${profile.id}|${weekOf}` : "";
  useEffect(() => {
    if (!weekKey) return;
    let stale = false;
    const [uid, monday] = weekKey.split("|");
    (async () => {
      const { data } = await supabase.from("reservations").select("*").eq("user_id", uid)
        .in("status", ["pending", "approved"])
        .gte("start_time", myAt(monday, "00:00").toISOString())
        .lt("start_time", myAt(addDays(monday, 7), "00:00").toISOString())
        .order("start_time");
      if (!stale) setWeekRows({ key: weekKey, rows: (data as Reservation[] | null) ?? [] });
    })();
    return () => { stale = true; };
  }, [weekKey, myBookings]);
  const weekBookings = weekRows.key === weekKey ? weekRows.rows : [];
  const weekPicked = weekBookings.find((b) => b.id === weekPick) ?? null;

  // ---------- moving through the steps ----------
  /** Open the form for one kind of space in a place; `preset` repeats an earlier request. */
  function openKind(v: string, categoryId: string, preset?: { participants: number; duration: number }) {
    const rooms = facilities.filter((f) => f.venue === v && f.category_id === categoryId && canBook(rules[f.id], profile?.member_type));
    if (rooms.length === 0) return;
    const r = mergeRules(rooms.map((f) => rules[f.id]));
    const d = clampDuration(preset?.duration ?? duration, r);
    const clockNow = new Date();
    setVenue(v);
    setKind(categoryId);
    setParticipants(Math.max(1, Math.min(preset?.participants ?? 2, maxCapacity(rooms))));
    setDuration(d);
    setEquipReq({});
    setSuggestions(null);
    setPickedOffer(null);
    // nothing chosen for them: the time is picked on the "When?" step.
    // "Book again" already knows the group and length, so it starts there.
    setStartTime("");
    setWhenMode(null);
    setPeoplePicked(!!preset);
    setLengthPicked(!!preset);
    setDate(timeOptions(r, myDateKey(clockNow), d, clockNow).length > 0 ? myDateKey(clockNow) : firstSlot(r, d, clockNow).date);
    setWizStep(preset ? 2 : 0);
  }

  function choosePeople(n: number, advance = true) {
    setParticipants(Math.max(1, Math.min(n, maxPeople)));
    setPeoplePicked(true);
    setSuggestions(null);
    if (advance) setWizStep(1);
  }

  function chooseLength(d: number) {
    setDuration(d);
    setLengthPicked(true);
    setSuggestions(null);
    // a time picked earlier may not fit the new length
    if (startTime && !timeOptions(formRule, date, d, new Date()).includes(startTime)) setStartTime("");
    setWizStep(2);
  }

  function chooseWhen(mode: "soonest" | "today" | "tomorrow" | "date") {
    setWhenMode(mode);
    setSuggestions(null);
    setPickedOffer(null);
    const today = myDateKey();
    if (mode === "soonest") {
      setDate(today);
      setStartTime(soonest ?? "");
    } else if (mode === "today") {
      setDate(today);
      setStartTime("");
    } else if (mode === "tomorrow") {
      setDate(addDays(today, 1));
      setStartTime("");
    } else {
      // keep a day already picked, else start the picker at the day after tomorrow
      if (date <= addDays(today, 1)) setDate(addDays(today, Math.min(2, formRule?.max_advance_days ?? 2)));
      setStartTime("");
    }
  }

  function chooseVenue(v: string) {
    const open = kindsIn(v).filter((k) => !k.locked);
    // one kind of space here: nothing to choose, straight to the form
    if (open.length === 1) openKind(v, open[0].id);
    else { setVenue(v); setKind(null); }
  }

  function goToStep(index: number) {
    setKind(null);
    setWizStep(0);
    setWhenMode(null);
    if (index === 0) setVenue(null);
    setSuggestions(null);
    setPickedOffer(null);
  }

  function goBack() {
    if (kind && wizStep > 0) { setWizStep(wizStep - 1); setSuggestions(null); return; }
    const open = venueKinds.filter((k) => !k.locked);
    goToStep(kind && open.length > 1 ? 1 : 0);
  }

  /** An offered time was tapped: put it in the form (it may be another day). */
  function takeOffer(s: ScoredSlot, rank: number) {
    if (!offers) return;
    setPickedOffer({ slot: s, rank, list: offers.slots, preferredHour: offers.preferredHour, peaks: offers.peaks });
    const today = myDateKey();
    setWhenMode(s.dateKey === today ? "today" : s.dateKey === addDays(today, 1) ? "tomorrow" : "date");
    setDate(s.dateKey);
    setStartTime(myTimeKey(s.start));
    setSuggestions(null);
  }

  function changeDate(d: string) {
    setDate(d);
    setStartTime("");
    setSuggestions(null);
  }

  async function checkIn(r: Reservation) {
    const { error } = await supabase.from("reservations")
      .update({ checked_in_at: new Date().toISOString() }).eq("id", r.id);
    if (error) { toast.error(error.message); return; }
    toast.success("Checked in - enjoy your session");
    if (profile) await loadBookings(profile.id);
  }

  // One booking at a time: a fast double click on a suggestion used to send
  // two inserts, and the second came back as a confusing "slot was taken".
  async function bookSuggestion(s: ScoredSlot, rank: number) {
    if (bookingKey) return;
    setBookingKey(`${s.facilityId}-${s.start.getTime()}`);
    try {
      await allocateAndBook(s.start, s.end, s, rank);
    } finally {
      setBookingKey(null);
    }
  }

  async function copyCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      toast.success("Code copied");
    } catch {
      toast.info(`Your code is ${code}`);
    }
  }

  async function showDoorCode(r: Reservation) {
    const { data: { session } } = await supabase.auth.getSession();
    const res = await fetch(`/api/bookings/code?id=${encodeURIComponent(r.id)}`, {
      headers: session ? { Authorization: `Bearer ${session.access_token}` } : {},
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(j.error ?? "Could not get the door code"); return; }
    setCodes((prev) => ({ ...prev, [r.id]: { code: j.code, hint: j.hint } }));
  }

  // +30 min on a running, checked-in booking, if the room is free next
  async function extend(r: Reservation) {
    if (extendingId) return;
    setExtendingId(r.id);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/bookings/extend", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ id: r.id }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j.ok) { toast.error(j.error ?? "Could not extend the booking"); return; }
      toast.success(j.message);
      if (profile) await loadBookings(profile.id);
    } finally {
      setExtendingId(null);
    }
  }

  async function cancel(r: Reservation) {
    const ru = rules[r.facility_id];
    const hoursLeft = (new Date(r.start_time).getTime() - Date.now()) / 3600000;
    if (ru && hoursLeft < ru.cancellation_hours) {
      toast.error(`This facility needs ${ru.cancellation_hours}h cancellation notice.`);
      return;
    }
    const { error } = await supabase.from("reservations")
      .update({ status: "cancelled", cancel_reason: "user" }).eq("id", r.id);
    if (error) {
      // cancel_reason column arrives with upgrade-auto-release.sql; cancel regardless
      const retry = await supabase.from("reservations").update({ status: "cancelled" }).eq("id", r.id);
      if (retry.error) { toast.error(retry.error.message); return; }
    }
    toast.success("Booking cancelled");
    if (profile) await loadBookings(profile.id);
  }

  /** "Can't make it": give the room back up to the check-in deadline. Never counts as a missed booking. */
  async function release(r: Reservation) {
    if (releasingId) return;
    setReleasingId(r.id);
    const { error } = await supabase.rpc("release_my_booking", { p_reservation: r.id });
    setReleasingId(null);
    if (error) {
      toast.error(/release_my_booking/.test(error.message) ? "This needs a database update (upgrade-strikes.sql)." : error.message);
      return;
    }
    toast.success("Booking released. It does not count as a missed booking.");
    if (profile) await loadBookings(profile.id);
  }

  /** Done early: end a running, checked-in booking now so others can use the room (upgrade-checkout.sql). */
  async function checkOut(r: Reservation) {
    if (checkingOutId) return;
    setCheckingOutId(r.id);
    const { data, error } = await supabase.rpc("check_out_my_booking", { p_reservation: r.id });
    setCheckingOutId(null);
    if (error) {
      toast.error(/check_out_my_booking/.test(error.message) ? "This needs a database update (upgrade-checkout.sql)." : error.message);
      return;
    }
    const freed = (data as { freed_mins?: number } | null)?.freed_mins ?? 0;
    toast.success(freed > 0 ? `Checked out. ${freed} min given back for others - thank you!` : "Checked out. Thank you!");
    if (profile) await loadBookings(profile.id);
    setBusyTick((t) => t + 1);           // the freed time shows as free straight away
  }

  const now = nowMs;

  // My bookings: anything still to come or running first (soonest first),
  // history underneath and collapsed by default
  const isActive = (b: Reservation) =>
    (b.status === "approved" || b.status === "pending") && new Date(b.end_time).getTime() > now;
  const activeBookings = myBookings.filter(isActive)
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  const pastBookings = myBookings.filter((b) => !isActive(b));
  const pendingCount = activeBookings.filter((b) => b.status === "pending").length;
  // shown above the booking flow only when it is running or within a day
  const upNext = activeBookings[0] && new Date(activeBookings[0].start_time).getTime() - now < 86_400_000
    ? activeBookings[0] : null;

  // desktop only: upcoming bookings beside the place and kind steps
  const showRail = !kind && activeBookings.length > 0;

  const stepKey = !venue ? "venues" : !kind ? `venue:${venue}` : `kind:${venue}|${kind}`;
  // repeat an earlier request (place, kind, group, length), only where the student can still book
  const recent = recentRequests(myBookings, facilities)
    .filter((r) => kindsIn(r.venue).some((k) => k.id === r.categoryId && !k.locked));

  // ---------- suggestions offered up front ----------
  // Aim for the hour this student usually books; null until there is history.
  const usual = usualHour(myBookings);
  // once the student has said which day, ideas stick to that day
  const ideasDay = whenMode ? date : null;
  const offerKey = kind && formRule && wizStep === 2 ? `${kind}|${venue}|${date}|${duration}|${participants}|${ideasDay ?? "any"}` : "";
  useEffect(() => {
    const requested = bestFitRoom(kindRooms, participants);
    if (!offerKey || !requested) return;
    let stale = false;
    // short wait so stepping the group size up and down is one lookup, not five
    const t = setTimeout(async () => {
      const { ranked, peaks, out } = await findSlots(requested, date, duration, participants, usual, true);
      if (stale) return;
      // the student sees times, not rooms: one card per time
      const slots = spreadTimes(ideasDay ? ranked.filter((x) => x.dateKey === ideasDay) : ranked, 3);
      setOffers({ key: offerKey, slots, preferredHour: usual, peaks });
      // once per kind and day, not on every change of length or group size
      const logKey = `${kind}|${date}`;
      if (slots.length > 0 && offerLogged.current !== logKey) {
        offerLogged.current = logKey;
        logEvent("rec_offered", {
          num: slots.length,
          note: `usual_hour=${usual ?? "none"};peaks=${peaks.learned ? "learned" : "default"};lookahead=${out.usedLookAhead}`,
        });
      }
    }, 200);
    return () => { stale = true; clearTimeout(t); };
    // findSlots reads the loaded rooms and rules: worked out again when an admin changes them (roomsKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offerKey, usual, roomsKey]);

  const storedBandit = profile?.rec_bandit;
  const bandit = isBanditState(storedBandit) ? storedBandit : null;
  const clashMode = !!suggestions?.length;
  const offersCurrent = offers?.key === offerKey;

  // a new step or new suggestions must not open off screen (long lists on phones)
  useEffect(() => {
    const top = flowRef.current?.getBoundingClientRect().top;
    if (top !== undefined && top < 72) window.scrollBy(0, top - 80);
  }, [stepKey]);
  // a picked time brings the room card into view (it sits under a long list of times)
  const pickedKey = slotReady ? `${date}|${startTime}` : "";
  useEffect(() => {
    if (pickedKey) bookingCardRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [pickedKey]);
  const hasSuggestions = !!suggestions?.length;
  useEffect(() => {
    if (hasSuggestions) suggestionsRef.current?.scrollIntoView({ block: "nearest" });
  }, [hasSuggestions]);

  function renderBooking(b: Reservation, i: number) {
    const f = facilities.find((x) => x.id === b.facility_id);
    const start = new Date(b.start_time);
    const end = new Date(b.end_time);
    const [, dayNum, mon] = fmtDay(myDateKey(start)).split(" ");
    const hasDoor = doorRooms.has(b.facility_id);
    const ended = end.getTime() <= now;
    const running = b.status === "approved" && start.getTime() <= now && now < end.getTime();
    const canCheckIn = !hasDoor && b.status === "approved" && !b.checked_in_at && !b.no_show &&
      now >= start.getTime() - 15 * 60000 && now <= end.getTime();
    const canShowCode = hasDoor && b.status === "approved" && end.getTime() > now;
    const code = codes[b.id];
    const canCancel = (b.status === "pending" || b.status === "approved") &&
      start.getTime() > now && !b.checked_in_at;
    const noticeH = rules[b.facility_id]?.cancellation_hours ?? 0;
    const cancelOpen = start.getTime() - now >= noticeH * 3_600_000;
    const grace = rules[b.facility_id]?.checkin_grace_mins;
    const checkInBy = grace ? new Date(start.getTime() + grace * 60000) : null;
    const showDeadline = !!checkInBy && b.status === "approved" && !b.checked_in_at &&
      now >= start.getTime() - 15 * 60000 && now < checkInBy.getTime();
    const canExtend = running && !!b.checked_in_at && b.cancel_reason !== "checked_out";
    const endingSoon = canExtend && end.getTime() - now <= 10 * 60000;
    const released = b.status === "cancelled" && b.cancel_reason === "no_checkin";
    // too late for a normal cancel, but the room can still be given back
    const releasable = !(canCancel && cancelOpen) && canRelease(b, grace, new Date(now || 0));
    const faded = b.status === "cancelled" || b.status === "rejected" || ended;
    const reportable = canReport(b, now);
    const reports = myReports.filter((r) => r.reservation_id === b.id);

    return (
      <div key={b.id} style={stagger(i)}
        className={`animate-reveal stagger flex flex-wrap items-center gap-3 rounded-xl border bg-card p-3 transition-all
          ${running ? "border-primary/50 bg-accent/30" : ""} ${justBooked === b.id ? "ring-2 ring-primary/40" : ""} ${faded ? "opacity-70" : ""}`}>
        <div className={`flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-lg
          ${running ? "bg-primary text-primary-foreground" : "bg-accent text-accent-foreground"}`}>
          <span className="text-[10px] uppercase leading-none">{mon}</span>
          <span className="font-display text-lg font-semibold leading-tight">{dayNum}</span>
        </div>
        <div className="min-w-0 flex-1 basis-48">
          <p className="flex items-center gap-2 font-medium">
            {f?.name ?? "Facility"}
            {running && (
              <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-primary">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                Now
              </span>
            )}
          </p>
          <p className="text-xs text-muted-foreground">
            {capitalise(fmtRelativeDay(myDateKey(start), new Date(now || 0)))}, {fmtTime(start)} - {fmtTime(end)}
            {f ? ` - ${f.venue}` : ""}
          </p>
          <div className="flex flex-wrap items-center gap-1.5 pt-1.5 empty:hidden">
            {released
              ? <Badge variant="destructive">Released - no check-in</Badge>
              // a finished booking that went ahead needs no "confirmed" label
              : !(b.status === "approved" && ended) && <Badge variant={STATUS_COLOR[b.status]}>{STATUS_LABEL[b.status]}</Badge>}
            {b.checked_in_at && <Badge variant="outline" className="gap-1"><CheckCircle2 className="h-3 w-3" />Checked in</Badge>}
            {b.cancel_reason === "early_leave" && b.status === "approved" && (
              <Badge variant="secondary">Ended early - room empty</Badge>
            )}
            {b.cancel_reason === "checked_out" && b.status === "approved" && (
              <Badge variant="secondary" className="gap-1"><LogOut className="h-3 w-3" />Checked out early</Badge>
            )}
            {b.no_show && !released && <Badge variant="destructive">No-show</Badge>}
            {b.status === "cancelled" && b.cancel_reason === "released" && <Badge variant="outline">Released - not counted</Badge>}
            {b.no_show && b.strike_cleared_at && <Badge variant="outline">Not counted - removed by staff</Badge>}
            {!!b.extended_mins && <Badge variant="outline">Extended +{b.extended_mins} min</Badge>}
            {b.booking_kind === "walk_in" && <Badge variant="outline">Booked at the desk</Badge>}
          </div>
          {/* why staff cancelled or rejected it (upgrade-staff-bookings.sql) */}
          {b.staff_note && (b.status === "cancelled" || b.status === "rejected") && (
            <p className="pt-1.5 text-xs">
              <span className="font-medium">{b.status === "rejected" ? "Not approved" : "Cancelled by the facility team"}:</span>{" "}
              {b.staff_note}
            </p>
          )}
          {showDeadline && checkInBy && (
            <p className="pt-1.5 text-xs font-medium text-primary">
              {hasDoor ? "Enter your door code by " : "Check in by "}
              {fmtTime(checkInBy)} or this booking is released
            </p>
          )}
          {reports.map((r) => {
            const Icon = CATEGORY_ICON[r.category];
            const done = r.status === "resolved" || r.status === "dismissed";
            return (
              <p key={r.id} className={`mt-1.5 flex flex-wrap items-center gap-1.5 text-xs ${done ? "text-muted-foreground" : "text-foreground"}`}>
                <Icon className="h-3.5 w-3.5 shrink-0 text-primary" />
                You reported: {REPORT_CATEGORIES[r.category].toLowerCase()}
                <Badge variant={r.status === "resolved" ? "default" : r.status === "dismissed" ? "outline" : "secondary"} className="h-5 px-1.5 text-[10px]">
                  {REPORT_STATUS[r.status]}
                </Badge>
                {r.staff_note && <span className="text-muted-foreground">- {r.staff_note}</span>}
              </p>
            );
          })}
        </div>
        {/* filled button = what to do now; everything else stays quiet */}
        <div className="ml-auto flex flex-wrap justify-end gap-1.5">
          {canCheckIn && (
            <Button size="sm" className={showDeadline ? "animate-soft-pulse" : ""} onClick={() => checkIn(b)}>
              Check in
            </Button>
          )}
          {canShowCode && !code && (
            <Button size="sm" variant={start.getTime() - now <= 3_600_000 ? "default" : "outline"}
              className={`gap-1.5 ${showDeadline ? "animate-soft-pulse" : ""}`} onClick={() => showDoorCode(b)}>
              <KeyRound className="h-3.5 w-3.5" /> Door code
            </Button>
          )}
          {canExtend && (
            <Button size="sm" variant={endingSoon ? "default" : "outline"}
              className={`gap-1.5 ${endingSoon ? "animate-soft-pulse" : ""}`}
              disabled={!!extendingId} onClick={() => extend(b)}
              title="Add 30 minutes if the room is free next">
              {extendingId === b.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clock className="h-3.5 w-3.5" />}
              +30 min
            </Button>
          )}
          {canExtend && (confirmCheckout === b.id ? (
            <span className="animate-pop-in flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Leaving now? The rest of your time goes back to others.</span>
              <Button size="sm" variant="destructive" disabled={!!checkingOutId} onClick={() => { setConfirmCheckout(null); checkOut(b); }}>
                {checkingOutId === b.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Yes, check out
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmCheckout(null)}>Stay</Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" disabled={!!checkingOutId}
              onClick={() => setConfirmCheckout(b.id)} title="Done early? End the booking now so others can use the room">
              <LogOut className="h-3.5 w-3.5" /> Check out
            </Button>
          ))}
          {releasable && (confirmRelease === b.id ? (
            <span className="animate-pop-in flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Give this room back? It won&apos;t count as a missed booking.</span>
              <Button size="sm" variant="destructive" disabled={!!releasingId} onClick={() => { setConfirmRelease(null); release(b); }}>
                {releasingId === b.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Yes, release it
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmRelease(null)}>Keep it</Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setConfirmRelease(b.id)}
              title={canCancel ? `Too late for a normal cancel (${noticeH} h notice), but you can still give the room back` : "Give the room back before the check-in deadline"}>
              Can&apos;t make it
            </Button>
          ))}
          {canCancel && cancelOpen && (confirmCancel === b.id ? (
            <span className="animate-pop-in flex items-center gap-1.5">
              <span className="text-xs text-muted-foreground">Cancel this booking?</span>
              <Button size="sm" variant="destructive" onClick={() => { setConfirmCancel(null); cancel(b); }}>Yes, cancel</Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmCancel(null)}>Keep it</Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" className="text-muted-foreground" onClick={() => setConfirmCancel(b.id)}>Cancel</Button>
          ))}
          {reportable && (
            <Button size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" onClick={() => setReportFor(b)}
              title="Something wrong in the room? Tell the facility team">
              <MessageSquareWarning className="h-3.5 w-3.5" /> Report a problem
            </Button>
          )}
        </div>
        {code && (
          <div className="animate-pop-in flex w-full flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-accent/60 px-3 py-2">
            <span className="flex gap-1" style={{ perspective: "400px" }} aria-label={`Door code ${code.code}`}>
              {code.code.split("").map((d, k) => (
                <span key={k} style={{ animationDelay: `${120 + k * 70}ms` }}
                  className="animate-digit-in font-display flex h-9 w-7 items-center justify-center rounded-md bg-card text-xl font-semibold shadow-sm">
                  {d}
                </span>
              ))}
            </span>
            <Button size="sm" variant="ghost" className="h-8 w-8 p-0" title="Copy code" aria-label="Copy code"
              onClick={() => copyCode(code.code)}>
              <Copy className="h-4 w-4" />
            </Button>
            <span className="min-w-40 flex-1 text-[11px] leading-snug text-muted-foreground">{code.hint}</span>
          </div>
        )}
      </div>
    );
  }

  /** Shown at the top of "My bookings" right after booking, until closed. */
  function renderConfirmed() {
    const b = myBookings.find((x) => x.id === justBooked);
    if (!b || !now || (b.status !== "approved" && b.status !== "pending")) return null;
    const f = facilities.find((x) => x.id === b.facility_id);
    const start = new Date(b.start_time);
    const end = new Date(b.end_time);
    const rule = rules[b.facility_id];
    const by = rule?.checkin_grace_mins ? fmtTime(new Date(start.getTime() + rule.checkin_grace_mins * 60000)) : null;
    const how = doorRooms.has(b.facility_id) ? "Type your door code at the door" : "Tap Check in here";
    const notice = rule?.cancellation_hours ?? 0;
    // only once upgrade-alerts.sql has run, and only when the reminder will really come (booked 90+ min ahead)
    const reminded = profile?.email_alerts !== undefined && start.getTime() - now >= 90 * 60000;
    return (
      <BookingConfirmed key={b.id} status={b.status}
        room={f?.name ?? "Your room"} venue={f?.venue ?? ""}
        day={capitalise(fmtRelativeDay(myDateKey(start), new Date(now)))}
        time={`${fmtTime(start)} - ${fmtTime(end)}`} people={b.participants}
        next={{
          remind: reminded ? `We'll remind you an hour before${b.status === "pending" ? ", once it is approved" : ""}.` : null,
          arrive: by ? `${how} by ${by}, or the room goes to someone else.` : null,
          change: start.getTime() - now < notice * 3_600_000 ? "Plans changed? Tap Can't make it, so others can use the room."
            : notice > 0 ? `Plans changed? Cancel up to ${notice} h before.` : "Plans changed? Cancel any time before it starts.",
        }}
        onAnother={() => { setJustBooked(null); setView("book"); }}
        onClose={() => setJustBooked(null)} />
    );
  }

  const firstName = profile?.full_name.split(" ")[0];
  const stepTitle = !venue ? "Where do you want to book?"
    : !kind ? `What do you need in ${venue}?`
    : `Book a ${kindName.toLowerCase()} in ${venue}`;
  const stepHint = !venue ? "Pick a place to see what is free right now."
    : !kind ? "Pick the kind of space. We find you a free one."
    : "Say when and how many. We pick the right room for you.";

  return (
    <AppShell
      title={firstName ? `Hi, ${firstName}` : "Welcome"}
      subtitle="Say what you need - we find the room"
      role="student"
      userName={profile?.full_name}
      focused
      wide="rail"
    >
      <AppToaster />
      {loading ? (
        <DashboardSkeleton />
      ) : (
        <Tabs value={view} onValueChange={(v) => { setView(v as "book" | "bookings"); setJustBooked(null); }} className="gap-5">
          <TabsList className="w-full group-data-horizontal/tabs:h-10 sm:w-fit">
            <TabsTrigger value="book" className="px-4">
              <CalendarPlus className="h-4 w-4" /> Book
            </TabsTrigger>
            <TabsTrigger value="bookings" className="px-4">
              <CalendarDays className="h-4 w-4" /> My bookings
              {activeBookings.length > 0 && (
                <span className="ml-0.5 rounded-full bg-primary px-1.5 text-[11px] font-semibold leading-4 text-primary-foreground">
                  {activeBookings.length}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          {(() => {
            // missed bookings: a warning at 2, the limits at 3 (upgrade-strikes.sql)
            const banner = strikeBanner(strikeStatus(strikeRows, new Date(now || 0)));
            if (!banner || !now) return null;
            return (
              <div role="status" className={`animate-reveal flex items-start gap-2.5 rounded-xl border p-3 text-sm ${
                banner.tone === "limited" ? "border-destructive/50 bg-destructive/5" : "border-amber-500/50 bg-amber-500/5"}`}>
                <TriangleAlert className={`mt-0.5 h-4 w-4 shrink-0 ${banner.tone === "limited" ? "text-destructive" : "text-amber-600 dark:text-amber-400"}`} />
                <p>{banner.text} <span className="text-muted-foreground">Missed bookings stop counting after {STRIKE_DAYS} days.</span></p>
              </div>
            );
          })()}

          {/* big screens: bookings sit beside the place and room steps; the time step keeps the full width */}
          <TabsContent value="book" className={showRail ? "xl:grid xl:grid-cols-[minmax(0,1fr)_360px] xl:items-start xl:gap-6" : undefined}>
            <div className="min-w-0 space-y-5">
            {/* the one thing a returning student may need right now */}
            {upNext && !venue && (
              <section aria-label="Up next" className="animate-reveal space-y-2 xl:hidden">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Up next</h2>
                  {activeBookings.length > 1 && (
                    <button onClick={() => setView("bookings")} className="text-xs font-medium text-primary hover:underline">
                      See all {activeBookings.length}
                    </button>
                  )}
                </div>
                {renderBooking(upNext, 0)}
              </section>
            )}

            <Card ref={flowRef} className="animate-reveal min-w-0">
              <CardHeader className="gap-3 pb-1">
                <BookingSteps
                  current={!venue ? 0 : 1}
                  steps={[
                    { label: "Place", value: venue ?? undefined },
                    { label: "Details" },
                  ]}
                  onGo={goToStep}
                />
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <CardTitle className="font-display text-xl">{stepTitle}</CardTitle>
                    <CardDescription>{stepHint}</CardDescription>
                  </div>
                  {venue && (
                    <Button variant="outline" className="h-10 shrink-0 gap-2 border-primary/50 px-4 font-semibold text-primary hover:bg-accent hover:text-primary"
                      onClick={goBack}>
                      <ArrowLeft className="h-4 w-4" /> Back
                    </Button>
                  )}
                </div>
              </CardHeader>

              <CardContent>
                {loadError && (
                  <div className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
                    <p className="font-medium text-destructive">Could not load facilities</p>
                    <p className="pt-1 text-muted-foreground">{loadError}</p>
                    <p className="pt-1 text-xs text-muted-foreground">
                      If this mentions a missing table or view, run the latest migration
                      (supabase/setup-all.sql) in the Supabase SQL editor.
                    </p>
                  </div>
                )}
                {!loadError && facilities.length === 0 && (
                  <div className="flex flex-col items-center gap-2 py-12 text-center">
                    <MapPin className="h-8 w-8 text-muted-foreground/50" />
                    <p className="font-medium">No facilities available yet</p>
                    <p className="text-sm text-muted-foreground">
                      An administrator needs to add a facility type and its rooms/courts first.
                    </p>
                  </div>
                )}

                {/* keyed by step so moving venue -> room -> form replays the slide-in */}
                <div key={stepKey} className="animate-step-in">
                  {/* step 1: place */}
                  {!venue && (
                    <div className="space-y-4">
                      {recent.length > 0 && (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                            <History className="h-3.5 w-3.5" /> Book again
                          </span>
                          {recent.map((r) => (
                            <button key={`${r.venue}|${r.categoryId}|${r.participants}|${r.duration}`}
                              onClick={() => openKind(r.venue, r.categoryId, { participants: r.participants, duration: r.duration })}
                              className="rounded-full border bg-card px-3 py-1.5 text-xs font-medium transition-colors hover:border-primary hover:bg-muted">
                              {r.categoryName} <span className="font-normal text-muted-foreground">
                                - {r.venue} - {r.participants} {r.participants === 1 ? "person" : "people"} - {fmtDuration(r.duration)}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {venues.map((v, i) => {
                          const inVenue = facilities.filter((f) => f.venue === v);
                          const freeCount = inVenue.filter((f) => !busyNow.has(f.id)).length;
                          return (
                            <button key={v} onClick={() => chooseVenue(v)} style={stagger(i)}
                              className="animate-reveal stagger flex items-stretch overflow-hidden rounded-xl border bg-card text-left shadow-sm transition-all hover:-translate-y-0.5 hover:border-primary hover:shadow-md sm:flex-col">
                              <div className="w-24 shrink-0 bg-muted/40 sm:h-24 sm:w-full">
                                <VenueArt name={v} types={inVenue.map((f) => f.type)} busy={freeCount === 0} />
                              </div>
                              <div className="min-w-0 flex-1 p-3">
                                <h3 className="font-display font-semibold">{v}</h3>
                                <p className="truncate text-xs text-muted-foreground">
                                  {Array.from(new Set(inVenue.map((f) => typeLabel(f.type)))).join(", ")}
                                </p>
                                <div className="pt-2">
                                  <Badge variant={freeCount ? "outline" : "destructive"} className={freeCount ? "border-available/40 bg-available/10 text-available-text" : undefined}>
                                    {freeCount ? `${freeCount} of ${inVenue.length} free now` : "All in use now"}
                                  </Badge>
                                </div>
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* step 2: what kind of space (only for places with more than one) */}
                  {venue && !kind && (
                    <div className="space-y-4">
                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {venueKinds.map((k, i) => {
                          const free = k.rooms.filter((f) => !busyNow.has(f.id)).length;
                          const r = rules[k.rooms[0].id];
                          return (
                            <button key={k.id} disabled={k.locked} onClick={() => openKind(venue, k.id)} style={stagger(i)}
                              title={k.locked ? accessMessage(k.name, r) : undefined}
                              className={`animate-reveal stagger flex items-stretch overflow-hidden rounded-xl border bg-card text-left shadow-sm transition-all sm:flex-col ${
                                k.locked ? "cursor-not-allowed opacity-60" : "hover:-translate-y-0.5 hover:border-primary hover:shadow-md"}`}>
                              <div className={`w-24 shrink-0 bg-muted/40 sm:h-24 sm:w-full ${k.locked ? "grayscale" : ""}`}>
                                <FacilityIso type={k.type} busy={free === 0} />
                              </div>
                              <div className="min-w-0 flex-1 p-3">
                                <div className="flex items-start justify-between gap-2">
                                  <h3 className="font-display font-semibold">{k.name}</h3>
                                  {!k.locked && (
                                    <Badge variant={free ? "outline" : "destructive"} className={free ? "shrink-0 border-available/40 bg-available/10 text-available-text" : "shrink-0"}>
                                      {free ? "Free now" : "All in use now"}
                                    </Badge>
                                  )}
                                </div>
                                <p className="pt-0.5 text-xs text-muted-foreground">
                                  For groups up to {maxCapacity(k.rooms)}
                                </p>
                                {k.locked && (
                                  <p className="flex items-center gap-1 pt-1 text-xs font-medium">
                                    <Lock className="h-3 w-3" /> {accessLabel(r)}
                                  </p>
                                )}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                      <Disclosure title="See when it is usually busy" icon={<BarChart3 className="h-4 w-4 text-primary" />}>
                        <PopularTimes
                          key={venue}
                          combined
                          rooms={venueFacilities.map((f) => ({ id: f.id, name: f.name }))}
                          openHour={venueHours.open}
                          closeHour={venueHours.close}
                        />
                      </Disclosure>
                    </div>
                  )}

                  {/* the step-by-step form (option C): one question at a time, big answers.
                      The room is picked for the student when they book. */}
                  {venue && kind && (
                    <div className={`grid items-start gap-5 ${wizStep === 2 ? "lg:grid-cols-[minmax(0,1fr)_280px]" : ""}`}>
                      <div className="min-w-0 space-y-4">
                        <div className="space-y-3">
                          <WizardProgress step={wizStep} total={3} />
                          {wizStep > 0 && (
                            <div className="flex flex-wrap gap-1.5" aria-label="Your answers so far">
                              <AnswerChip icon={<Users2 />} onClick={() => setWizStep(0)} label={`${participants} ${participants === 1 ? "person" : "people"}, change`}>
                                {participants === 1 ? "Just me" : `${participants} people`}
                              </AnswerChip>
                              {wizStep > 1 && (
                                <AnswerChip icon={<Clock />} onClick={() => setWizStep(1)} label={`${fmtDuration(duration)}, change`}>
                                  {fmtDuration(duration)}
                                </AnswerChip>
                              )}
                            </div>
                          )}
                        </div>

                        <div key={wizStep} className="animate-step-in space-y-4">
                        {wizStep === 0 && (
                          <div className="space-y-4">
                            <div>
                              <h3 className="font-display text-2xl font-semibold sm:text-3xl">How many of you?</h3>
                              <p className="pt-1 text-sm text-muted-foreground">
                                {kindName}s here fit up to {maxPeople}.
                              </p>
                            </div>
                            <div role="group" aria-label="How many people" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                              {peopleChoices(maxPeople).map((c) => (
                                <BigChoice key={c.value} selected={peoplePicked && participants === c.value} onClick={() => choosePeople(c.value)}
                                  label={c.value === 1 ? "Just me" : `${c.label} people`}
                                  icon={c.value === 1 ? <User className="h-4.5 w-4.5" /> : c.value <= 3 ? <Users2 className="h-4.5 w-4.5" /> : <UsersRound className="h-4.5 w-4.5" />}>
                                  <span className={c.value === 1 ? "" : "font-display text-xl"}>{c.label}</span>
                                </BigChoice>
                              ))}
                            </div>
                            {maxPeople > 8 && (
                              <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
                                <span className="text-muted-foreground">Exact number</span>
                                <Button variant="outline" size="sm" className="h-9 w-9 p-0" aria-label="One person fewer" disabled={participants <= 1}
                                  onClick={() => choosePeople(participants - 1, false)}>-</Button>
                                <Input type="number" aria-label="People joining" min={1} max={maxPeople} value={participants}
                                  className="h-9 w-16 text-center"
                                  onChange={(e) => choosePeople(Number(e.target.value) || 1, false)} />
                                <Button variant="outline" size="sm" className="h-9 w-9 p-0" aria-label="One person more" disabled={participants >= maxPeople}
                                  onClick={() => choosePeople(participants + 1, false)}>+</Button>
                                <Button size="sm" className="ml-1 gap-1" onClick={() => setWizStep(1)}>
                                  Next <ArrowRight className="h-4 w-4" />
                                </Button>
                              </div>
                            )}
                          </div>
                        )}

                        {wizStep === 1 && (
                          <div className="space-y-4">
                            <h3 className="font-display text-2xl font-semibold sm:text-3xl">How long?</h3>
                            <div role="group" aria-label="How long" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                              {durations.map((d) => {
                                const on = lengthPicked && duration === d;
                                return (
                                  <BigChoice key={d} selected={on} onClick={() => chooseLength(d)}
                                    footer={
                                      <span className="mt-1 h-1.5 w-3/4 overflow-hidden rounded-full bg-muted" aria-hidden>
                                        <span className={`block h-full rounded-full ${on ? "bg-primary" : "bg-muted-foreground/50"}`}
                                          style={{ width: `${Math.round((d / durations[durations.length - 1]) * 100)}%` }} />
                                      </span>
                                    }>
                                    <span className="font-display text-xl">{fmtDuration(d)}</span>
                                  </BigChoice>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {wizStep === 2 && (
                          <div className="space-y-4">
                            <div className="space-y-4">
                              <h3 className="font-display text-2xl font-semibold sm:text-3xl">When?</h3>
                              <div role="group" aria-label="When" className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                                <BigChoice selected={whenMode === "soonest"} disabled={!soonest} onClick={() => chooseWhen("soonest")}
                                  icon={<Zap className="h-4.5 w-4.5" />}
                                  sub={soonest ? fmtTime(myAt(todayKeyNow, soonest)) : busyFor(todayKeyNow) ? "Nothing left today" : "Checking..."}>
                                  Soonest
                                </BigChoice>
                                <BigChoice selected={whenMode === "today"} onClick={() => chooseWhen("today")} icon={<Sun className="h-4.5 w-4.5" />}
                                  disabled={timeOptions(formRule, todayKeyNow, duration, clock).length === 0}>
                                  Later today
                                </BigChoice>
                                <BigChoice selected={whenMode === "tomorrow"} onClick={() => chooseWhen("tomorrow")} icon={<Sunrise className="h-4.5 w-4.5" />}
                                  disabled={!formRule || formRule.max_advance_days < 1}>
                                  Tomorrow
                                </BigChoice>
                                <BigChoice selected={whenMode === "date"} onClick={() => chooseWhen("date")} icon={<CalendarDays className="h-4.5 w-4.5" />}
                                  sub={whenMode === "date" ? fmtDay(date) : undefined}>
                                  Pick a date
                                </BigChoice>
                              </div>
                            </div>

                            {whenMode === "date" && (
                              <DayPicker today={todayKeyNow} maxAdvanceDays={advanceDays} value={date} onPick={changeDate} levelOf={levelOf} />
                            )}

                            {whenMode && whenMode !== "soonest" && (
                              <section aria-label="Start time" className="animate-field-in space-y-4 rounded-2xl border bg-muted/20 p-4">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="font-display text-lg font-semibold">Pick a start time</p>
                                  <ul className="flex items-center gap-3 text-[11px] text-muted-foreground" aria-label="Key">
                                    <li className="flex items-center gap-1.5"><Meter free={3} />Plenty free</li>
                                    <li className="flex items-center gap-1.5"><Meter free={1} />Last one</li>
                                    <li className="line-through">Full</li>
                                  </ul>
                                </div>
                                {starts.length === 0 ? (
                                  <p className="text-sm text-muted-foreground">No times left that day - try another day.</p>
                                ) : timeGroups(starts).map((g) => g.part === "Early hours" && !showEarly && !g.times.includes(startTime) ? (
                                  <button key={g.part} type="button" onClick={() => setShowEarly(true)}
                                    className="text-xs font-medium text-primary hover:underline">
                                    Show early hours ({fmtTime(myAt(date, g.times[0]))} - {fmtTime(myAt(date, g.times[g.times.length - 1]))})
                                  </button>
                                ) : (
                                  <div key={g.part} className="space-y-2">
                                    <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                      {PART_ICON[g.part]} {g.part}
                                    </p>
                                    <div className={`grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-6 ${busyForDay ? "" : "opacity-60"}`} aria-busy={!busyForDay}>
                                      {g.times.map((t) => {
                                        const free = roomsAt(t)?.length ?? null;
                                        const level = free === null ? null : freeLevel(free);
                                        const on = t === startTime;
                                        const label = fmtTime(myAt(date, t));
                                        return (
                                          <button key={t} type="button" aria-pressed={on}
                                            aria-label={level === "full" ? `${label}, full` : level === "last" ? `${label}, last room` : label}
                                            onClick={() => { setStartTime(t); setSuggestions(null); }}
                                            className={`flex h-12 flex-col items-center justify-center gap-1 rounded-full border text-sm font-medium transition-all ${
                                              on ? "border-primary bg-primary text-primary-foreground shadow-sm"
                                                : level === "full" ? "border-dashed bg-transparent text-muted-foreground line-through hover:bg-muted"
                                                : "bg-card hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-sm"}`}>
                                            {label}
                                            {free !== null && level !== "full" && <Meter free={free} inverted={on} />}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))}
                              </section>
                            )}

                            {clashMode && (
                              <div ref={suggestionsRef}>
                                <SlotSuggestions
                                  mode="clash"
                                  slots={suggestions ?? []}
                                  requestedFacilityId={bestFitRoom(kindRooms, participants)?.id ?? ""}
                                  requestedDate={date}
                                  bandit={bandit}
                                  preferredHour={suggestCtx?.preferredHour ?? null}
                                  bookingKey={bookingKey}
                                  onPick={bookSuggestion}
                                  timesOnly
                                  askedTime={startTime}
                                />
                              </div>
                            )}

                            {slotReady && (
                              <section ref={bookingCardRef} aria-label="Your booking"
                                className="animate-field-in scroll-mt-24 overflow-hidden rounded-2xl border bg-card shadow-md">
                                {/* ticket head: the room */}
                                <div className={`flex items-center gap-3 px-4 py-3.5 ${preview ? "bg-accent text-accent-foreground" : "bg-muted/50"}`} aria-live="polite">
                                  <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl ${preview ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                                    <DoorOpen className="h-6 w-6" aria-hidden />
                                  </span>
                                  <div className="min-w-0">
                                    {preview ? (
                                      <>
                                        <p className="font-display text-xl font-semibold leading-tight">{preview.name}</p>
                                        <p className="text-xs">{venue} - picked for you</p>
                                      </>
                                    ) : fullAtPick ? (
                                      <>
                                        <p className="font-display text-xl font-semibold leading-tight">Nothing free then</p>
                                        <p className="text-xs text-muted-foreground">Every {kindName.toLowerCase()} for {participants} is taken.</p>
                                      </>
                                    ) : (
                                      <p className="text-sm text-muted-foreground">Finding your room...</p>
                                    )}
                                  </div>
                                </div>
                                {/* tear line */}
                                <div className="relative" aria-hidden>
                                  <div className="border-t-2 border-dashed" />
                                  <span className="absolute -left-2.5 -top-2.5 h-5 w-5 rounded-full border bg-card" />
                                  <span className="absolute -right-2.5 -top-2.5 h-5 w-5 rounded-full border bg-card" />
                                </div>
                                <div className="space-y-4 px-4 pb-4 pt-3.5">
                                  <dl className="grid grid-cols-3 gap-2 text-sm">
                                    <div>
                                      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Day</dt>
                                      <dd className="font-semibold">{capitalise(fmtRelativeDay(date, new Date(now || 0)))}</dd>
                                    </div>
                                    <div>
                                      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Time</dt>
                                      <dd className="font-semibold">{fmtTime(myAt(date, startTime))} - {fmtTime(new Date(myAt(date, startTime).getTime() + duration * 60000))}</dd>
                                    </div>
                                    <div>
                                      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">Seats</dt>
                                      <dd className="font-semibold">{preview ? `${participants} of ${preview.capacity}` : participants}</dd>
                                    </div>
                                  </dl>
                                  {preview && (
                                    <div className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                                      <div className="h-full rounded-full bg-available transition-all duration-500" style={{ width: `${Math.round(Math.min(1, participants / preview.capacity) * 100)}%` }} />
                                    </div>
                                  )}
                                  <Disclosure
                                    title={facilityEquipment.length > 0 ? "Add a purpose or equipment" : "Add a purpose"}
                                    hint={equipCount > 0 ? `${equipCount} item${equipCount === 1 ? "" : "s"}` : "Optional"}
                                    icon={<PackagePlus className="h-4 w-4 text-primary" />}>
                                    <div className="space-y-3">
                                      <div className="space-y-1.5">
                                        <p className="text-xs font-medium">Purpose</p>
                                        <Input aria-label="Purpose" placeholder="Group assignment discussion" value={purpose}
                                          onChange={(e) => setPurpose(e.target.value)} />
                                      </div>
                                      {facilityEquipment.length > 0 && (
                                        <div className="space-y-1.5">
                                          <p className="text-xs font-medium">
                                            Equipment <span className="font-normal text-muted-foreground">(checked against stock when you book)</span>
                                          </p>
                                          {facilityEquipment.map((e) => {
                                            const q = equipReq[e.id] ?? 0;
                                            return (
                                              <div key={e.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-2">
                                                <div>
                                                  <p className="text-sm font-medium">{e.name}</p>
                                                  <p className="text-xs text-muted-foreground">{e.total_qty} in stock</p>
                                                </div>
                                                <div className="flex items-center gap-1.5">
                                                  <Button size="sm" variant="outline" className="h-8 w-8 p-0" disabled={q === 0} aria-label={`One ${e.name} fewer`}
                                                    onClick={() => setEquipReq({ ...equipReq, [e.id]: q - 1 })}>-</Button>
                                                  <span className={`w-5 text-center text-sm ${q ? "font-semibold text-primary" : ""}`}>{q}</span>
                                                  <Button size="sm" variant="outline" className="h-8 w-8 p-0" disabled={q >= e.total_qty} aria-label={`One ${e.name} more`}
                                                    onClick={() => setEquipReq({ ...equipReq, [e.id]: q + 1 })}>+</Button>
                                                </div>
                                              </div>
                                            );
                                          })}
                                        </div>
                                      )}
                                    </div>
                                  </Disclosure>
                                  <Button className="h-12 w-full gap-2 rounded-xl text-base" size="lg" onClick={checkAndBook} disabled={checking}
                                    variant={fullAtPick || clashMode ? "outline" : "default"}>
                                    {checking ? (
                                      <><Loader2 className="h-4 w-4 animate-spin" /> Booking...</>
                                    ) : fullAtPick ? "Show the closest free times"
                                      : <><CheckCircle2 className="h-5 w-5" /> {(previewRule ? previewRule.auto_approve : allAuto) ? "Book it" : "Request it"}</>}
                                  </Button>
                                  <div className="space-y-0.5 text-center text-xs text-muted-foreground">
                                    <p>{previewRule
                                      ? previewRule.auto_approve ? "Confirmed straight away." : "Staff approve this first - you'll be notified."
                                      : allAuto ? "Confirmed straight away."
                                      : noneAuto ? "Staff approve this first - you'll be notified."
                                      : "Some rooms need staff approval - you'll see which when you book."}
                                      {shownRule && ` ${shownRule.cancellation_hours > 0 ? `Cancel up to ${shownRule.cancellation_hours} h before.` : "Cancel any time before it starts."}`}</p>
                                    {(accessLabel(shownRule) || limitsLabel(shownRule)) && (
                                      <p>{[accessLabel(shownRule), limitsLabel(shownRule) && `Fair use: ${limitsLabel(shownRule)}`].filter(Boolean).join(" - ")}</p>
                                    )}
                                  </div>
                                </div>
                              </section>
                            )}
                          </div>
                        )}
                        </div>
                      </div>

                      {/* optional ideas from the recommender, beside the "When?" step only */}
                      {wizStep === 2 && (
                        <aside className="space-y-3 lg:sticky lg:top-20">
                          <IdeasPanel
                            slots={offersCurrent ? offers?.slots ?? [] : []}
                            loading={!offersCurrent}
                            bandit={bandit}
                            preferredHour={offers?.preferredHour ?? null}
                            selectedMs={slotReady ? myAt(date, startTime).getTime() : null}
                            onPick={takeOffer}
                          />
                          <Disclosure title="See when it is usually busy" icon={<BarChart3 className="h-4 w-4 text-primary" />}>
                            <PopularTimes
                              key={`${venue}|${kind}`}
                              combined
                              rooms={kindRooms.map((f) => ({ id: f.id, name: f.name }))}
                              openHour={kindHours.open}
                              closeHour={kindHours.close}
                            />
                          </Disclosure>
                        </aside>
                      )}
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
            </div>
            {showRail && (
              <aside aria-label="Coming up" className="animate-reveal hidden space-y-2 xl:sticky xl:top-20 xl:block">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Coming up</h2>
                  <button onClick={() => setView("bookings")} className="text-xs font-medium text-primary hover:underline">
                    {activeBookings.length > RAIL_MAX ? `See all ${activeBookings.length}` : "My bookings"}
                  </button>
                </div>
                {activeBookings.slice(0, RAIL_MAX).map((b, i) => renderBooking(b, i))}
              </aside>
            )}
          </TabsContent>

          <TabsContent value="bookings" className="space-y-5">
            {renderConfirmed()}
            <Card className="animate-reveal">
              <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 pb-2">
                <div>
                  <CardTitle className="font-display text-xl">My bookings</CardTitle>
                  <CardDescription>
                    {activeBookings.length} coming up{pendingCount > 0 ? ` - ${pendingCount} waiting for approval` : ""}
                  </CardDescription>
                </div>
                {myBookings.length > 0 && (
                  <div role="group" aria-label="Show bookings as" className="flex rounded-lg border p-0.5">
                    {([["list", "List", <List key="l" className="h-4 w-4" />], ["week", "Week", <CalendarDays key="w" className="h-4 w-4" />]] as const).map(([v, label, icon]) => (
                      <button key={v} type="button" aria-pressed={bookingsAs === v} onClick={() => { setBookingsAs(v); setWeekPick(null); }}
                        className={`flex h-8 items-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors ${
                          bookingsAs === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                        {icon} {label}
                      </button>
                    ))}
                  </div>
                )}
              </CardHeader>
              <CardContent>
                {bookingsAs === "week" && myBookings.length > 0 ? (
                  <div className="space-y-4">
                    <WeekCalendar monday={weekOf} onWeek={(m) => { setWeekOf(m); setWeekPick(null); }}
                      bookings={weekBookings} loading={weekRows.key !== weekKey}
                      roomName={(b) => facilities.find((x) => x.id === b.facility_id)?.name ?? "Room"}
                      nowMs={now} selectedId={weekPick} onSelect={setWeekPick} />
                    {weekPicked && renderBooking(weekPicked, 0)}
                  </div>
                ) : myBookings.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 py-10 text-center">
                    <CalendarX className="h-8 w-8 text-muted-foreground/50" />
                    <p className="font-medium">No bookings yet</p>
                    <Button onClick={() => setView("book")}>Make your first booking</Button>
                  </div>
                ) : (
                  <div className="space-y-5">
                    <div className="space-y-2">
                      {activeBookings.length === 0 ? (
                        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-5 text-center text-sm text-muted-foreground">
                          Nothing coming up.
                          <Button size="sm" onClick={() => setView("book")}>Book a room</Button>
                        </div>
                      ) : activeBookings.map((b, i) => renderBooking(b, i))}
                    </div>
                    {pastBookings.length > 0 && (
                      <div>
                        <button onClick={() => setShowPast((v) => !v)}
                          className="flex w-full items-center gap-2 rounded-lg px-1 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
                          aria-expanded={showPast}>
                          <ChevronDown className={`h-4 w-4 transition-transform duration-300 ${showPast ? "rotate-180" : ""}`} />
                          Past and cancelled ({pastBookings.length})
                        </button>
                        {showPast && (
                          <div className="space-y-2 pt-2">
                            {pastBookings.map((b, i) => renderBooking(b, i))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        </Tabs>
      )}
      {reportFor && (
        <ReportProblemDialog open={!!reportFor} onOpenChange={(v) => { if (!v) setReportFor(null); }}
          facilityId={reportFor.facility_id}
          facilityName={facilities.find((x) => x.id === reportFor.facility_id)?.name ?? "the room"}
          reservationId={reportFor.id}
          onSent={() => { if (profile) loadBookings(profile.id); }} />
      )}
      <Chatbot />
    </AppShell>
  );
}
