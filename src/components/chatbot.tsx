"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { logEvent } from "@/lib/evaluation";
import { formatReply, type Block, type Span } from "@/lib/chat-format";
import { MessageCircle, RotateCcw, SendHorizontal, Sparkles, ThumbsDown, ThumbsUp, X } from "lucide-react";

/**
 * The assistant window. It only answers questions (availability, rules, your
 * own bookings, missed bookings); booking stays in the app itself.
 *
 * The conversation is kept for this tab (sessionStorage, like the login), so
 * closing the window or moving between pages does not lose it. "New chat"
 * clears it. Replies are laid out by lib/chat-format.ts: room-by-room rows,
 * lists and paragraphs, never raw HTML.
 */
interface Msg { role: "user" | "assistant"; content: string; rated?: boolean; failed?: boolean }

const STORE = "campus-chat";
const KEEP = 40;   // messages kept for the tab
const WELCOME: Msg = {
  role: "assistant",
  content:
    "Hi! I can tell you what's free right now, a room's rules, your own bookings and any missed bookings.\n\n" +
    "Try asking:\n- Is the futsal court free tomorrow evening?\n- What are the rules for discussion rooms?\n- When is my next booking?\n- Gelanggang badminton kosong esok petang?",
};
const stagger = (i: number) => ({ "--i": i }) as CSSProperties;

function load(uid: string): Msg[] | null {
  try {
    const raw = sessionStorage.getItem(STORE);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { uid?: string; msgs?: Msg[] };
    // another account signed in on this tab: start fresh
    if (saved.uid !== uid || !Array.isArray(saved.msgs) || saved.msgs.length === 0) return null;
    return saved.msgs.filter((m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string");
  } catch { return null; }
}
function save(uid: string, msgs: Msg[]) {
  try { sessionStorage.setItem(STORE, JSON.stringify({ uid, msgs: msgs.slice(-KEEP) })); } catch { /* storage full or blocked */ }
}

function Text({ parts }: { parts: Span[] }) {
  return <>{parts.map((s, i) => (s.bold ? <strong key={i} className="font-semibold">{s.text}</strong> : <span key={i}>{s.text}</span>))}</>;
}

const TONE: Record<"free" | "busy" | "none", string> = {
  free: "bg-available",
  busy: "bg-destructive",
  none: "bg-muted-foreground/50",
};

/** "Free 8:00am - 3:00pm, 4:00pm - 6:00pm" -> "Free" + one chip per window; anything else as text. */
function RowValue({ value, tone }: { value: string; tone: "free" | "busy" | "none" }) {
  const m = /^(Free|Kosong)\s+(.+)$/.exec(value);
  if (tone !== "free" || !m) {
    return <span className={`block ${tone === "free" ? "text-available-text" : "text-muted-foreground"}`}>{value}</span>;
  }
  return (
    <span className="flex flex-wrap items-center gap-1 pt-0.5">
      <span className="sr-only">{m[1]}: </span>
      {m[2].split(/,\s*/).map((w, k) => (
        <span key={k} className="rounded-md border border-available/40 bg-available/10 px-1.5 py-px text-xs text-available-text">{w}</span>
      ))}
    </span>
  );
}

function Reply({ blocks }: { blocks: Block[] }) {
  return (
    <div className="space-y-2">
      {blocks.map((b, i) => {
        if (b.kind === "p") return <p key={i}><Text parts={b.spans} /></p>;
        if (b.kind === "list") return (
          <div key={i} className="space-y-1">
            {b.lead && <p className="font-medium"><Text parts={b.lead} /></p>}
            <ul className="space-y-1">
              {b.items.map((it, j) => (
                <li key={j} className="flex gap-2">
                  <span className="mt-[0.55em] h-1.5 w-1.5 shrink-0 rounded-full bg-primary/70" aria-hidden />
                  <span><Text parts={it} /></span>
                </li>
              ))}
            </ul>
          </div>
        );
        return (
          <div key={i} className="space-y-1.5">
            {b.title && <p className="font-medium">{b.title}</p>}
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {b.rows.map((r, j) => (
                <li key={j} style={stagger(j)} className="animate-field-in stagger flex items-start gap-2 px-2.5 py-1.5 text-[13px]">
                  <span className={`mt-[0.45em] h-2 w-2 shrink-0 rounded-full ${TONE[r.tone]}`} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{r.label}</span>
                    <RowValue value={r.value} tone={r.tone} />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

export default function Chatbot() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([WELCOME]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [uid, setUid] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);

  // bring back this tab's conversation
  useEffect(() => {
    let alive = true;
    supabase.auth.getSession().then(({ data: { session } }) => {
      const id = session?.user?.id ?? null;
      if (!alive || !id) return;
      const saved = load(id);
      setUid(id);
      if (saved) setMsgs(saved);
    });
    return () => { alive = false; };
  }, []);

  // newest message in view; typing goes to the box when the window opens
  useEffect(() => {
    if (!open) return;
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [msgs, busy, open]);
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  function update(next: Msg[]) {
    setMsgs(next);
    if (uid) save(uid, next);
  }

  function close() {
    setOpen(false);
    // keyboard users land back on the button that opened it
    setTimeout(() => launcherRef.current?.focus(), 0);
  }

  async function ask(q: string, base: Msg[]) {
    const next: Msg[] = [...base, { role: "user", content: q }];
    update(next);
    setBusy(true);
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(session ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        // never leave the student waiting on the dots
        signal: AbortSignal.timeout(20_000),
        // the welcome message is not part of the conversation
        body: JSON.stringify({ messages: next.filter((m) => m.content !== WELCOME.content && !m.failed).slice(-6).map(({ role, content }) => ({ role, content })) }),
      });
      const data = await res.json();
      update([...next, { role: "assistant", content: data.reply ?? "Sorry, something went wrong." }]);
    } catch {
      update([...next, { role: "assistant", content: "Sorry, I couldn't reach the server. Check your connection and try again.", failed: true }]);
    } finally {
      setBusy(false);
    }
  }

  function send() {
    const q = input.trim();
    if (!q || busy) return;
    setInput("");
    ask(q, msgs);
  }

  /** Ask the last question again after a failed reply. */
  function retry() {
    const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
    if (lastUser < 0 || busy) return;
    ask(msgs[lastUser].content, msgs.slice(0, lastUser));
  }

  function restart() {
    update([WELCOME]);
    inputRef.current?.focus();
  }

  function rate(idx: number, helpful: boolean) {
    logEvent("chat_feedback", { bool: helpful });
    update(msgs.map((m, i) => (i === idx ? { ...m, rated: true } : m)));
  }

  if (!open) {
    return (
      // phones: a small round icon that does not cover the page; wider screens: the full label
      <Button ref={launcherRef} aria-label="Ask the assistant"
        className="fixed bottom-4 right-4 z-30 h-12 w-12 gap-2 rounded-full p-0 shadow-lg shadow-primary/25 transition-transform hover:scale-105 sm:bottom-6 sm:right-6 sm:h-13 sm:w-auto sm:px-5"
        onClick={() => setOpen(true)}>
        <MessageCircle className="size-5 sm:hidden" />
        <span className="relative hidden h-2 w-2 sm:flex">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary-foreground/60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary-foreground" />
        </span>
        <span className="hidden sm:inline">Ask the assistant</span>
      </Button>
    );
  }

  const started = msgs.some((m) => m.role === "user");
  return (
    <section role="dialog" aria-label="Campus assistant"
      onKeyDown={(e) => { if (e.key === "Escape") close(); }}
      // phones: a tall sheet with equal side gaps; wider screens: a panel in the corner
      className="animate-pop-in fixed inset-x-2 bottom-2 z-50 flex h-[min(620px,85dvh)] origin-bottom-right flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl sm:inset-x-auto sm:bottom-6 sm:right-6 sm:h-[560px] sm:w-[400px]">
      <header className="flex items-center gap-2.5 bg-gradient-to-r from-primary to-primary/85 px-4 py-3 text-primary-foreground">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/15">
          <Sparkles className="h-4.5 w-4.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-sm font-semibold leading-tight">Campus assistant</h2>
          <p className="flex items-center gap-1.5 text-[11px] text-primary-foreground/80">
            <span className="h-1.5 w-1.5 rounded-full bg-available" aria-hidden />
            Live availability · English &amp; Bahasa Melayu
          </p>
        </div>
        {started && (
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-primary-foreground hover:bg-white/15 hover:text-primary-foreground"
            title="New chat" aria-label="Start a new chat" onClick={restart} disabled={busy}>
            <RotateCcw className="h-4 w-4" />
          </Button>
        )}
        <Button variant="ghost" size="sm" className="h-8 w-8 p-0 text-primary-foreground hover:bg-white/15 hover:text-primary-foreground"
          title="Close" aria-label="Close the assistant" onClick={close}>
          <X className="h-4.5 w-4.5" />
        </Button>
      </header>

      <div role="log" aria-live="polite" aria-label="Conversation" className="flex-1 space-y-3 overflow-y-auto px-3 py-4">
        {msgs.map((m, i) => (
          m.role === "user" ? (
            <div key={i} className="animate-field-in ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-sm leading-relaxed text-primary-foreground shadow-sm">
              {m.content}
            </div>
          ) : (
            <div key={i} className="animate-field-in flex max-w-[92%] gap-2">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-primary" aria-hidden>
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <div className={`rounded-2xl rounded-tl-md px-3.5 py-2.5 text-sm leading-relaxed ${m.failed ? "border border-destructive/40 bg-destructive/5" : "bg-muted"}`}>
                  <Reply blocks={formatReply(m.content)} />
                </div>
                {m.failed && i === msgs.length - 1 && (
                  <Button size="sm" variant="outline" className="mt-1.5 h-7 gap-1.5 text-xs" onClick={retry} disabled={busy}>
                    <RotateCcw className="h-3 w-3" /> Try again
                  </Button>
                )}
                {i > 0 && !m.failed && (
                  <div className="flex items-center gap-2 pl-1 pt-1">
                    {m.rated ? (
                      <span className="text-[11px] text-muted-foreground">Thanks for the feedback</span>
                    ) : (
                      <>
                        <button aria-label="Helpful" title="Helpful" className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
                          onClick={() => rate(i, true)}><ThumbsUp className="h-3.5 w-3.5" /></button>
                        <button aria-label="Not helpful" title="Not helpful" className="rounded p-0.5 text-muted-foreground transition-colors hover:text-destructive"
                          onClick={() => rate(i, false)}><ThumbsDown className="h-3.5 w-3.5" /></button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          )
        ))}
        {busy && (
          <div className="animate-field-in flex gap-2" aria-label="The assistant is typing">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-primary" aria-hidden>
              <Sparkles className="h-3.5 w-3.5" />
            </span>
            <span className="flex items-center gap-1 rounded-2xl rounded-tl-md bg-muted px-3.5 py-3">
              {[0, 1, 2].map((d) => (
                <span key={d} className="typing-dot h-1.5 w-1.5 rounded-full bg-muted-foreground" style={{ animationDelay: `${d * 160}ms` }} />
              ))}
            </span>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form className="flex items-end gap-2 border-t bg-card p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(e) => { e.preventDefault(); send(); }}>
        <textarea ref={inputRef} value={input} rows={1}
          onChange={(e) => setInput(e.target.value)}
          // Enter sends, Shift+Enter adds a line
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }}
          aria-label="Your question"
          placeholder="Ask in English or Bahasa Melayu..."
          // 16px on phones: smaller text makes iPhones zoom the page when typing
          className="field-sizing-content max-h-28 min-h-10 flex-1 resize-none rounded-xl border border-input bg-transparent px-3 py-2 text-base outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 sm:text-sm" />
        <Button type="submit" size="sm" className="h-10 w-10 shrink-0 rounded-xl p-0" disabled={busy || !input.trim()} aria-label="Send">
          <SendHorizontal className="h-4 w-4" />
        </Button>
      </form>
    </section>
  );
}
