"use client";

import { useState } from "react";
import type { ScoredSlot } from "@/lib/recommend";
import type { BanditState } from "@/lib/bandit";
import { explainSlot, hourLabel, learningSummary } from "@/lib/suggest";
import { fmtRelativeDay, fmtTime } from "@/lib/time";
import { Check, ChevronDown, Sparkles } from "lucide-react";

const capitalise = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * The recommender as an optional side panel on the "When?" step. Nothing is
 * pre-selected and nothing gets in the way: a student who ignores it books as
 * if it were not there. Tapping an idea fills the day and time; the model
 * learns only if that exact time is then booked. "Why?" shows the factors.
 */
export default function IdeasPanel({ slots, loading, bandit, preferredHour, selectedMs, onPick }: {
  slots: ScoredSlot[];
  loading: boolean;
  bandit: BanditState | null;
  preferredHour: number | null;
  /** Start (ms) of the time now in the form, to tick the matching idea. */
  selectedMs: number | null;
  onPick: (slot: ScoredSlot, rank: number) => void;
}) {
  const [why, setWhy] = useState<number | null>(null);
  const learning = learningSummary(bandit);
  if (!loading && slots.length === 0) return null;

  return (
    <section aria-label="Ideas for you" className="space-y-2.5 rounded-xl border border-dashed p-3.5">
      <div>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <Sparkles className="h-4 w-4 text-primary" aria-hidden /> Ideas for you
          <span className="font-normal text-muted-foreground">- optional</span>
        </h3>
        <p className="pt-0.5 text-xs text-muted-foreground">
          {preferredHour !== null ? `Near your usual ${hourLabel(preferredHour)} start, quieter hours first.` : "Quieter free times that fit your group."}
          {" "}{learning.personalised ? "Learned from your bookings." : "Gets better as you book."}
        </p>
      </div>
      {loading && slots.length === 0 ? (
        <div className="space-y-1.5" aria-busy="true" aria-label="Finding ideas">
          {[0, 1, 2].map((i) => <div key={i} className="skeleton h-11 rounded-lg" />)}
        </div>
      ) : (
        <ol className={`space-y-1.5 transition-opacity ${loading ? "opacity-60" : ""}`}>
          {slots.map((s, i) => {
            const picked = selectedMs === s.start.getTime();
            const open = why === i;
            return (
              <li key={`${s.facilityId}-${s.start.getTime()}`} className={`rounded-lg border bg-card ${picked ? "border-primary" : ""}`}>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => onPick(s, i)} aria-pressed={picked}
                    className="min-w-0 flex-1 rounded-l-lg px-2.5 py-2 text-left transition-colors hover:bg-muted">
                    <span className="flex items-center gap-1.5 text-sm font-medium">
                      {picked && <Check className="h-3.5 w-3.5 text-primary" aria-hidden />}
                      {capitalise(fmtRelativeDay(s.dateKey))}, {fmtTime(s.start)}
                    </span>
                    {s.reasons[0] && <span className="block truncate text-xs text-muted-foreground">{s.reasons[0]}</span>}
                  </button>
                  <button type="button" aria-expanded={open} onClick={() => setWhy(open ? null : i)}
                    aria-label={`Why ${fmtTime(s.start)}?`}
                    className="flex shrink-0 items-center gap-0.5 rounded-md px-2 py-1 text-[11px] font-medium text-primary hover:bg-accent">
                    Why <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
                  </button>
                </div>
                {open && (
                  <ul className="animate-field-in space-y-1.5 border-t px-2.5 py-2">
                    {explainSlot(s, bandit, { hasPreferredHour: preferredHour !== null }).map((f) => (
                      <li key={f.key} className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-2 text-[11px]">
                        <span className="font-medium">{f.label}</span>
                        <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                          <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.round(f.value * 100)}%` }} />
                        </span>
                        <span className="col-span-2 text-muted-foreground">{f.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
