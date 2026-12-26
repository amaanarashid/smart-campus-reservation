"use client";

import { useState, type ReactNode } from "react";
import { Check, ChevronDown, Pencil } from "lucide-react";

/** Progress through the booking: shows where you are and what you already picked; past steps are clickable. */
export function BookingSteps({ current, steps, onGo }: {
  current: number;
  steps: { label: string; value?: string }[];
  onGo: (index: number) => void;
}) {
  return (
    <ol aria-label="Booking steps" className="flex items-center gap-1.5 text-xs">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        const body = (
          <>
            <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold ${
              active ? "bg-primary text-primary-foreground" : done ? "bg-accent text-accent-foreground" : "bg-muted text-muted-foreground"}`}>
              {done ? <Check className="h-3 w-3" /> : i + 1}
            </span>
            <span className={`truncate ${active ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
              {done && s.value ? s.value : s.label}
            </span>
          </>
        );
        return (
          <li key={s.label} aria-current={active ? "step" : undefined}
            className="flex min-w-0 items-center gap-1.5">
            {i > 0 && <span className="h-px w-3 shrink-0 bg-border sm:w-6" aria-hidden />}
            {done ? (
              <button onClick={() => onGo(i)} aria-label={`Back to ${s.label}: ${s.value ?? ""}`}
                className="flex min-w-0 items-center gap-1.5 rounded-md py-1 pr-1 hover:text-foreground hover:underline">
                {body}
              </button>
            ) : (
              <span className="flex min-w-0 items-center gap-1.5 py-1 pr-1">{body}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** Three little bars: how free something is (3 = plenty). */
export function Meter({ free, inverted = false, narrow = false }: { free: number; inverted?: boolean; narrow?: boolean }) {
  return (
    <span className="flex gap-0.5" aria-hidden>
      {[0, 1, 2].map((i) => (
        <span key={i} className={`h-1 rounded-full ${narrow ? "w-1.5 sm:w-2.5" : "w-2.5"} ${
          i < Math.min(free, 3) ? (inverted ? "bg-primary-foreground" : "bg-available") : inverted ? "bg-primary-foreground/30" : "bg-muted-foreground/25"}`} />
      ))}
    </span>
  );
}

/** One-tap choices: every option is visible, so nothing has to be remembered or typed. */
export function ChoiceChips<T extends string | number>({ label, options, value, onChange }: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)}
          className={`h-9 rounded-lg border px-3 text-sm font-medium transition-colors ${
            value === o.value ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Hidden until asked for. The content mounts on first open, so closed sections load nothing. */
export function Disclosure({ title, hint, icon, children }: {
  title: string;
  hint?: string;
  icon?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border bg-card">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 rounded-xl px-3.5 py-3 text-left text-sm font-medium transition-colors hover:bg-muted/50">
        {icon}
        <span className="min-w-0 flex-1">{title}</span>
        {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-300 ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div className="animate-field-in border-t p-3.5">{children}</div>}
    </div>
  );
}

/** A big, tappable answer for one question of the step-by-step booking form. */
export function BigChoice({ selected, onClick, icon, children, sub, footer, disabled, label }: {
  selected?: boolean;
  onClick: () => void;
  /** Shown in a round badge above the label. */
  icon?: ReactNode;
  children: ReactNode;
  sub?: ReactNode;
  /** Small visual under the label, e.g. a length bar. */
  footer?: ReactNode;
  disabled?: boolean;
  /** Spoken name when the visible text alone is not enough. */
  label?: string;
}) {
  return (
    <button type="button" aria-pressed={selected} onClick={onClick} disabled={disabled} aria-label={label}
      className={`group relative flex min-h-20 flex-col items-center justify-center gap-1 rounded-2xl border p-3 text-center text-sm font-medium transition-all duration-200 ${
        selected ? "border-primary bg-accent text-accent-foreground shadow-sm ring-1 ring-primary"
          : disabled ? "cursor-not-allowed border-dashed bg-transparent text-muted-foreground"
          : "bg-card hover:-translate-y-0.5 hover:border-primary/60 hover:shadow-md active:translate-y-0"}`}>
      {selected && (
        <span className="animate-pop-in absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm" aria-hidden>
          <Check className="h-3 w-3" strokeWidth={3} />
        </span>
      )}
      {icon && (
        <span className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
          selected ? "bg-primary text-primary-foreground" : disabled ? "bg-muted/60" : "bg-muted text-muted-foreground group-hover:bg-accent group-hover:text-accent-foreground"}`} aria-hidden>
          {icon}
        </span>
      )}
      <span className="leading-tight">{children}</span>
      {sub && <span className={`text-xs font-normal ${selected ? "text-accent-foreground" : "text-muted-foreground"}`}>{sub}</span>}
      {footer}
    </button>
  );
}

/** Thin progress bar for the step-by-step booking form. */
export function WizardProgress({ step, total }: { step: number; total: number }) {
  const pct = Math.round(((step + 1) / total) * 100);
  return (
    <div className="flex items-center gap-3">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted" role="progressbar"
        aria-label="Booking progress" aria-valuemin={1} aria-valuemax={total} aria-valuenow={step + 1}
        aria-valuetext={`Step ${step + 1} of ${total}`}>
        <div className="h-full rounded-full bg-primary transition-all duration-500 ease-out" style={{ width: `${pct}%` }} />
      </div>
      <span className="shrink-0 text-xs text-muted-foreground">{step + 1} of {total}</span>
    </div>
  );
}

/** One answer so far, as a chip; tapping it goes back to that question. */
export function AnswerChip({ icon, children, onClick, label }: {
  icon: ReactNode;
  children: ReactNode;
  onClick: () => void;
  label: string;
}) {
  return (
    <button type="button" onClick={onClick} aria-label={label}
      className="animate-pop-in inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-foreground transition-colors hover:ring-1 hover:ring-primary">
      <span aria-hidden className="[&>svg]:h-3.5 [&>svg]:w-3.5">{icon}</span>
      {children}
      <Pencil className="h-3 w-3 opacity-70" aria-hidden />
    </button>
  );
}
