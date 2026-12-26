"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { useAutoRefresh } from "@/lib/use-auto-refresh";
import { AppNotification } from "@/lib/types";
import { Bell, CheckCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";

function timeAgo(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const DOT: Record<string, string> = {
  booking_approved: "bg-green-500",
  booking_rejected: "bg-destructive",
  booking_cancelled: "bg-destructive",
  booking_made: "bg-green-500",
  new_request: "bg-primary",
  booking_ending: "bg-amber-500",
  noshow_check: "bg-amber-500",
  booking_released: "bg-destructive",
  room_overstay: "bg-amber-500",
  room_report: "bg-destructive",
  room_report_update: "bg-green-500",
  strike: "bg-destructive",
  strike_cleared: "bg-green-500",
  booking_reminder: "bg-amber-500",
  staff_new_booking: "bg-green-500",
  staff_cancelled: "bg-destructive",
};

/** Reminders get a Not coming button for this long (they go out 5-70 min before the start). */
const RELEASE_BUTTON_MS = 3 * 3_600_000;
const ASKS = new Set(["noshow_check", "booking_reminder"]);

export default function NotificationBell() {
  const [items, setItems] = useState<AppNotification[]>([]);
  const [open, setOpen] = useState(false);
  const [uid, setUid] = useState<string | null>(null);
  /** when the panel was last opened: decides whether a "Not coming" button is still worth showing */
  const [openedAt, setOpenedAt] = useState(0);
  const [releasing, setReleasing] = useState<string | null>(null);
  const [released, setReleased] = useState<Set<string>>(new Set());
  /** alerts by email too; null = not known, or upgrade-alerts.sql has not run (then there is no switch) */
  const [byEmail, setByEmail] = useState<boolean | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const load = useCallback(async (userId: string) => {
    const { data } = await supabase
      .from("notifications").select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }).limit(30);
    setItems((data as AppNotification[]) ?? []);
  }, []);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      const user = session?.user;
      if (!user) return;
      setUid(user.id);
      const [, { data: pref }] = await Promise.all([
        load(user.id),
        supabase.from("profiles").select("email_alerts").eq("id", user.id).maybeSingle(),
      ]);
      setByEmail((pref as { email_alerts?: boolean } | null)?.email_alerts ?? null);
    })();
  }, [load]);

  // new notifications every 30 s, paused while the tab is hidden
  useAutoRefresh(() => uid && load(uid), 30_000, !!uid);

  // close on outside click
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const unread = items.filter((i) => !i.read).length;

  async function toggle() {
    const next = !open;
    setOpen(next);
    if (next) setOpenedAt(Date.now());
    if (next && unread > 0 && uid) {
      // mark all read when opening
      await supabase.from("notifications").update({ read: true }).eq("user_id", uid).eq("read", false);
      setItems((prev) => prev.map((i) => ({ ...i, read: true })));
    }
  }

  async function toggleEmail() {
    if (!uid || byEmail === null) return;
    const next = !byEmail;
    setByEmail(next);
    const { error } = await supabase.from("profiles").update({ email_alerts: next }).eq("id", uid);
    if (error) { setByEmail(!next); toast.error("That could not be saved. Try again."); }
  }

  /** "Not coming": give the booking back now (upgrade-strikes.sql). Never counts as a missed booking. */
  async function notComing(n: AppNotification) {
    if (!n.entity_id || releasing) return;
    setReleasing(n.id);
    const { error } = await supabase.rpc("release_my_booking", { p_reservation: n.entity_id });
    setReleasing(null);
    if (error) {
      toast.error(/release_my_booking/.test(error.message) ? "This needs a database update (upgrade-strikes.sql)." : error.message);
      return;
    }
    setReleased((prev) => new Set(prev).add(n.id));
    toast.success("Booking released. Thanks for letting others use it.");
  }

  return (
    <div className="relative" ref={ref}>
      <button onClick={toggle}
        className="relative flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}>
        <Bell className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-bold text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
      </button>

      {open && (
        // phones: fits the screen with equal gaps; lined up with the bell it would run off the left edge
        <div className="fixed inset-x-3 top-[4.5rem] z-50 overflow-hidden rounded-xl border bg-card shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-80">
          <div className="flex items-center justify-between border-b px-4 py-2.5">
            <span className="font-display text-sm font-semibold">Notifications</span>
            {items.length > 0 && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <CheckCheck className="h-3.5 w-3.5" /> up to date
              </span>
            )}
          </div>
          <div className="max-h-[min(24rem,70dvh)] overflow-y-auto">
            {items.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                No notifications yet
              </p>
            ) : (
              items.map((n) => (
                <div key={n.id} className="flex gap-3 border-b px-4 py-3 last:border-0">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[n.type] ?? "bg-muted-foreground"}`} />
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{n.title}</p>
                    {n.body && <p className="text-xs text-muted-foreground">{n.body}</p>}
                    <p className="pt-0.5 text-[11px] text-muted-foreground">{timeAgo(n.created_at)}</p>
                    {ASKS.has(n.type) && n.entity_id && openedAt - new Date(n.created_at).getTime() < RELEASE_BUTTON_MS && (
                      released.has(n.id)
                        ? <p className="pt-1 text-xs font-medium text-muted-foreground">Released</p>
                        : (
                          <button onClick={() => notComing(n)} disabled={!!releasing}
                            className="mt-1.5 inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors hover:bg-muted disabled:opacity-60">
                            {releasing === n.id && <Loader2 className="h-3 w-3 animate-spin" />}
                            Not coming - release it
                          </button>
                        )
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
          {byEmail !== null && (
            <div className="flex items-center justify-between gap-3 border-t bg-muted/40 px-4 py-2.5">
              <span className="text-sm" id="email-alerts-label">
                Email me too
                <span className="block text-xs text-muted-foreground">So you know when the app is closed</span>
              </span>
              <button type="button" role="switch" aria-checked={byEmail} aria-labelledby="email-alerts-label" onClick={toggleEmail}
                className={`flex h-6 w-11 shrink-0 items-center rounded-full border p-0.5 transition-colors ${byEmail ? "border-primary bg-primary" : "border-muted-foreground bg-muted"}`}>
                <span className={`h-4.5 w-4.5 rounded-full shadow-sm transition-transform ${byEmail ? "translate-x-5 bg-primary-foreground" : "bg-muted-foreground"}`} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
