"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Bell, CalendarPlus, Check, Clock, DoorOpen, Hourglass, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * What you see right after booking: whether it is confirmed or still waiting,
 * the details, and what happens next. It stays until closed, unlike the
 * pop-up message it replaced.
 */
export default function BookingConfirmed({ status, room, venue, day, time, people, next, onAnother, onClose }: {
  status: "approved" | "pending";
  room: string;
  venue: string;
  day: string;
  time: string;
  people: number;
  next: { remind: string | null; arrive: string | null; change: string };
  onAnother: () => void;
  onClose: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  // screen readers and keyboards start here, not back at the top of the page
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  const ok = status === "approved";
  const steps: [ReactNode, string | null][] = [
    [<Hourglass key="w" className="h-4 w-4" />, ok ? null : "Staff check it first. You get an alert as soon as they decide."],
    [<Bell key="b" className="h-4 w-4" />, next.remind],
    [<DoorOpen key="d" className="h-4 w-4" />, next.arrive],
    [<Undo2 key="u" className="h-4 w-4" />, next.change],
  ];
  return (
    <section aria-labelledby="booked-title" className="animate-reveal overflow-hidden rounded-2xl border-2 border-foreground/80 bg-card">
      <div className="flex items-center gap-3.5 border-b px-5 py-4">
        <span className={`animate-pop-in flex h-12 w-12 shrink-0 items-center justify-center rounded-full ${
          ok ? "bg-available-text text-card" : "bg-foreground text-background"}`} aria-hidden>
          {ok ? <Check className="h-7 w-7" strokeWidth={3} /> : <Clock className="h-6 w-6" />}
        </span>
        <div className="min-w-0">
          <h2 id="booked-title" ref={heading} tabIndex={-1} className="font-display text-2xl font-semibold leading-tight outline-none">
            {ok ? "You're booked" : "Request sent"}
          </h2>
          <p className="text-sm text-muted-foreground">{ok ? "This room is yours. Nothing else to do now." : "Not confirmed yet. We're holding the time for you."}</p>
        </div>
      </div>
      <div className="grid gap-5 px-5 py-4 sm:grid-cols-2">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
          {([["Room", room, venue], ["Day", day, null], ["Time", time, null], ["People", String(people), null]] as const).map(([k, v, sub]) => (
            <div key={k} className="min-w-0">
              <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{k}</dt>
              <dd className="font-semibold">{v}{sub && <span className="block text-xs font-normal text-muted-foreground">{sub}</span>}</dd>
            </div>
          ))}
        </dl>
        <ul className="space-y-2.5 text-sm sm:border-l sm:pl-5" aria-label="What happens next">
          {steps.filter(([, t]) => t).map(([icon, t]) => (
            <li key={t} className="flex items-start gap-2.5"><span className="mt-0.5 shrink-0 text-primary" aria-hidden>{icon}</span>{t}</li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2 border-t bg-muted/40 px-5 py-3">
        <Button className="h-10 px-5" onClick={onClose}>Done</Button>
        <Button variant="outline" className="h-10 gap-2" onClick={onAnother}><CalendarPlus className="h-4 w-4" /> Book another</Button>
      </div>
    </section>
  );
}
