import type { Facility, FacilityRule, Reservation } from "./types";
import { addDays, fmtTime, myAt, myDateKey, myWeekday } from "./time";

/**
 * Pure logic behind the grounded chatbot: understanding the question,
 * carrying context across turns, matching facilities, and working out free
 * time. Nothing here touches the network or the database, so every rule can
 * be unit-tested.
 */

/** missed = missed bookings: no-shows, strikes, booking limits, "can't make it" (upgrade-strikes.sql) */
export type IntentKind = "availability" | "rules" | "list" | "mine" | "missed" | "other";
export type PartOfDay = "morning" | "afternoon" | "evening";

export interface Intent {
  intent: IntentKind;
  /** Facility or category words found in the question, e.g. "badminton court 1". */
  facility: string | null;
  /** Malaysia date key. */
  date: string | null;
  part_of_day: PartOfDay | null;
  /** Hour asked for, 0-23. */
  hour: number | null;
  /** Minutes past the hour asked for ("3:30 pm" = 30). */
  minute: number | null;
  /** "from 3pm": any time after that, not one exact slot. */
  from: boolean;
  /** Duration asked for, in minutes. */
  duration: number | null;
}

export const EMPTY_INTENT: Intent = {
  intent: "other", facility: null, date: null, part_of_day: null, hour: null, minute: null, from: false, duration: null,
};

type FacLike = Pick<Facility, "id" | "name" | "category_id" | "category_name" | "type">;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (text: string, phrase: string) =>
  phrase.length > 0 && new RegExp(`(^|[^a-z0-9])${esc(phrase)}($|[^a-z0-9])`).test(text);

/** Words that name a category: its name, its slug, and the first word ("badminton"). */
function categoryWords(f: FacLike): string[] {
  const name = f.category_name.toLowerCase();
  const slug = f.type.replace(/_/g, " ").toLowerCase();
  const words = new Set([name, slug, name.replace(/s$/, "")]);
  const first = name.split(/\s+/)[0];
  if (first.length >= 4 && !["room", "court", "hall", "the"].includes(first)) words.add(first);
  return [...words].filter(Boolean);
}

/**
 * Facilities mentioned in `text`. A facility name and a category together
 * narrow each other ("badminton court 1" when several categories have a
 * Court 1); a category on its own means every facility in it.
 */
export function matchFacilities<F extends FacLike>(text: string | null, facilities: F[]): F[] {
  if (!text) return [];
  const t = englishFacilityWords(text);

  const byName = facilities
    .filter((f) => has(t, f.name.toLowerCase()))
    .sort((a, b) => b.name.length - a.name.length);
  // drop a shorter name that is only matched inside a longer matched name
  const names = byName.filter(
    (f) => !byName.some((g) => g !== f && g.name.length > f.name.length &&
      g.name.toLowerCase().includes(f.name.toLowerCase()))
  );
  const cats = new Set(
    facilities.filter((f) => categoryWords(f).some((w) => has(t, w))).map((f) => f.category_id)
  );

  if (names.length && cats.size) {
    const both = names.filter((f) => cats.has(f.category_id));
    return both.length ? both : names;
  }
  if (names.length) return names;
  if (cats.size) return facilities.filter((f) => cats.has(f.category_id));
  return [];
}

/**
 * Facility names are stored in English, so Malay facility words are turned
 * into the English ones before matching: "gelanggang badminton 1" ->
 * "badminton court 1", "bilik perbincangan A" -> "discussion room A".
 */
export function englishFacilityWords(q: string): string {
  return q.toLowerCase()
    // Malay sport and venue words first, so "gelanggang bola keranjang" -> "basketball court"
    .replace(/\bbola\s+keranjang\b/g, "basketball")
    .replace(/\bbola\s+sepak\b/g, "football")
    .replace(/\bbola\s+tampar\b/g, "volleyball")
    .replace(/\bbola\s+jaring\b/g, "netball")
    .replace(/\bping\s*pong\b|\bpingpong\b/g, "table tennis")
    .replace(/\btenis\b/g, "tennis")
    .replace(/\bskuasy\b/g, "squash")
    .replace(/\bacara\b/g, "event")
    .replace(/\bmakmal\s+komputer\b/g, "computer lab")
    .replace(/\bmakmal\b/g, "lab")
    .replace(/\bbilik\s+perbincangan\b/g, "discussion room")
    .replace(/\bbilik\s+mesyuarat\b/g, "meeting room")
    .replace(/\bbilik\s+seminar\b/g, "seminar room")
    .replace(/\bbilik\s+belajar\b/g, "study room")
    .replace(/\bgelanggang\s+([a-z]+)/g, "$1 court")
    .replace(/\bdewan\s+([a-z]+)/g, "$1 hall")
    .replace(/\bkolam\s+renang\b/g, "swimming pool")
    .replace(/\bgelanggang\b/g, "court")
    .replace(/\bdewan\b/g, "hall")
    .replace(/\bbilik\b/g, "room")
    .replace(/\bkemudahan\b/g, "facilities");
}

/** The facility and category words present in `q`, as one searchable term. */
function facilityTerm(q: string, facilities: FacLike[]): string | null {
  const t = englishFacilityWords(q);
  const found = new Set<string>();
  for (const f of facilities) {
    if (has(t, f.name.toLowerCase())) found.add(f.name.toLowerCase());
    for (const w of categoryWords(f)) if (has(t, w)) found.add(w);
  }
  return found.size ? [...found].join(" ") : null;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAYS_MS = ["ahad", "isnin", "selasa", "rabu", "khamis", "jumaat", "sabtu"];
// English and Malay month prefixes -> month index (Malay: mac, mei, ogos, oktober, disember)
const MONTH_PREFIX: [string, number][] = [
  ["jan", 0], ["feb", 1], ["mar", 2], ["mac", 2], ["apr", 3], ["may", 4], ["mei", 4], ["jun", 5],
  ["jul", 6], ["aug", 7], ["ogo", 7], ["sep", 8], ["oct", 9], ["okt", 9], ["nov", 10], ["dec", 11], ["dis", 11],
];
// whole words only: a loose prefix read "discussion 2" as 2 December
const MONTH_RE = "(january|jan|february|feb|march|mar|mac|april|apr|may|mei|june|jun|july|jul|august|aug|ogos|september|sept|sep|october|oct|oktober|okt|november|nov|december|dec|disember|dis)";
const monthIndex = (w: string) => MONTH_PREFIX.find(([p]) => w.startsWith(p))?.[1] ?? -1;

/** The next date with this day of the month: "6th" is this month, or next month once it has gone. */
function nextDayOfMonth(day: number, today: string, skipThisMonth: boolean): string | null {
  if (day < 1 || day > 31) return null;
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7)) - 1;
  const first = !skipThisMonth && day >= Number(today.slice(8, 10)) ? 0 : 1;
  for (let i = first; i <= first + 12; i++) {
    const d = new Date(Date.UTC(y, m + i, 1));
    if (day <= new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate())
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  return null;
}

export function parseDate(q: string, now: Date = new Date()): string | null {
  const t = q.toLowerCase();
  const today = myDateKey(now);
  if (/day after tomorrow|\blusa\b/.test(t)) return addDays(today, 2);
  if (/\btomorrow\b|\btmr\b|\besok\b/.test(t)) return addDays(today, 1);
  if (/\btoday\b|\btonight\b|\bnow\b|\bthis\s+(morning|afternoon|evening)\b|\bhari ini\b|\bsekarang\b|\bmalam ini\b|\bpetang ini\b|\bpagi ini\b/.test(t)) return today;

  const iso = t.match(/\b(20\d\d)-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  // "2 oct", "2nd of october", "oct 2", "2 oktober", "15 ogos"
  const m1 = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th|\\s*hb)?(?:\\s+of)?\\s+${MONTH_RE}\\b`));
  const m2 = t.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
  // "6/11" is day then month, as written in Malaysia
  const m3 = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d\d))?\b/);
  const dm = m1 ? { d: +m1[1], m: monthIndex(m1[2]) } : m2 ? { d: +m2[2], m: monthIndex(m2[1]) }
    : m3 && +m3[2] >= 1 && +m3[2] <= 12 ? { d: +m3[1], m: +m3[2] - 1, y: m3[3] ? +m3[3] : undefined } : null;
  if (dm && dm.d >= 1 && dm.d <= 31) {
    let year = dm.y ?? Number(today.slice(0, 4));
    const key = (y: number) => `${y}-${String(dm.m + 1).padStart(2, "0")}-${String(dm.d).padStart(2, "0")}`;
    if (!dm.y && key(year) < today) year += 1; // "2 jan" in December means next year
    return key(year);
  }

  // a day with no month: "on 6th", "the 6th", "on 6", "6hb"
  const bare = t.match(/\b(\d{1,2})(?:st|nd|rd|th)\b(?!\s*(?:floor|level|week|time))/)
    ?? t.match(/\b(\d{1,2})\s*hb\b/)
    ?? t.match(/\b(?:on|pada)\s+(?:the\s+)?(\d{1,2})\b(?![:.]\d|\s*(?:am|pm|pagi|tengah|petang|ptg|malam|people|pax|persons?|orang|hours?|hrs?|mins?|minutes?|minit|jam))/);
  if (bare) {
    const key = nextDayOfMonth(+bare[1], today, /\bnext month\b|\bbulan depan\b/.test(t));
    if (key) return key;
  }

  let wd = WEEKDAYS.findIndex((d) => has(t, d) || has(t, d.slice(0, 3)));
  if (wd < 0) wd = WEEKDAYS_MS.findIndex((d) => has(t, d));
  if (wd >= 0) {
    const delta = (wd - myWeekday(now) + 7) % 7;
    const nextWeek = /\bnext\s+(week|mon|tue|wed|thu|fri|sat|sun)|\bminggu\s+depan\b/.test(t) ? 7 : 0;
    return addDays(today, delta + (delta === 0 ? nextWeek : 0));
  }
  return null;
}

/** Requested hour, 0-23. Bare "at 3" is read as 3 pm, since campus opens at 8. */
export function parseHour(q: string): number | null {
  const t = q.toLowerCase();
  const ampm = t.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/);
  if (ampm) {
    let h = Number(ampm[1]) % 12;
    if (ampm[3] === "pm") h += 12;
    return h >= 0 && h <= 23 ? h : null;
  }
  // Malay: "3 petang", "pukul 10 pagi", "8 malam", "jam 2"
  const ms = t.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(pagi|tengah\s*hari|petang|ptg|malam)\b/);
  if (ms) {
    const n = Number(ms[1]) % 12;
    const part = ms[3].replace(/\s+/g, " ");
    const h = part === "pagi" ? n : part === "tengah hari" ? (n === 0 ? 12 : n + 12) : n + 12;
    return h >= 0 && h <= 23 ? h : null;
  }
  const hhmm = t.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (hhmm) {
    // "3:00" with no am/pm is afternoon, as with "at 3", since campus opens at 8
    const n = Number(hhmm[1]);
    return n >= 1 && n <= 7 ? n + 12 : n;
  }
  const at = t.match(/\b(?:at|from|after|pukul|jam|dari|daripada|selepas|lepas)\s+(?:pukul\s+|jam\s+)?(\d{1,2})\b(?!\s*(?:hours?|hrs?|mins?|minutes?|minit|people|pax|persons?|orang))/);
  if (at) {
    const n = Number(at[1]);
    if (n >= 1 && n <= 7) return n + 12;
    if (n >= 8 && n <= 23) return n;
  }
  if (/\bnoon\b|\btengah\s*hari\b/.test(t) && !/\d\s*tengah/.test(t)) return 12;
  return null;
}

/** Minutes past the hour: "3:30 pm" and "3.30 petang" give 30. */
export function parseMinute(q: string): number {
  const t = q.toLowerCase();
  const m = t.match(/\b\d{1,2}[:.]([0-5]\d)\s*(?:am|pm|pagi|tengah\s*hari|petang|ptg|malam)\b/) ?? t.match(/\b\d{1,2}:([0-5]\d)\b/);
  return m ? Number(m[1]) : 0;
}

/** "from 3pm", "after 3", "3pm onwards", "dari pukul 3": any time after, not one exact slot. */
export function parseFrom(q: string): boolean {
  const t = q.toLowerCase();
  return /\b(?:from|after|dari|daripada|selepas|lepas)\s+(?:pukul\s+|jam\s+)?\d/.test(t) || /\d\s*(?:am|pm)?\s+onwards?\b/.test(t);
}

/** A time range: "from 3pm to 5pm", "3-5pm", "10:30 to 1pm", "3 hingga 5 petang". */
export function parseRange(q: string): { hour: number; minute: number; duration: number } | null {
  const m = q.toLowerCase().match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|pagi|petang|ptg|malam)?\s*(?:to|until|till|-|–|hingga|sampai)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|pagi|petang|ptg|malam)\b/);
  if (!m) return null;
  const isPm = (w: string) => w !== "am" && w !== "pagi";
  const mins = (h: string, min: string | undefined, pm: boolean) => (Number(h) % 12 + (pm ? 12 : 0)) * 60 + Number(min ?? 0);
  const end = mins(m[4], m[5], isPm(m[6]));
  // no am/pm on the start: same as the end, unless that would put it after the end ("10 to 1pm")
  let start = mins(m[1], m[2], isPm(m[3] ?? m[6]));
  if (!m[3] && start >= end) start = mins(m[1], m[2], false);
  if (start >= end) return null;
  return { hour: Math.floor(start / 60), minute: start % 60, duration: end - start };
}

/** Requested duration in minutes. */
export function parseDuration(q: string): number | null {
  const t = q.toLowerCase();
  if (/\bsetengah\s+jam\b/.test(t)) return 30;
  if (/\bsejam\b|\bsatu\s+jam\b/.test(t)) return 60;
  const hrs = t.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h|jam)\b/);
  if (hrs) return Math.round(Number(hrs[1]) * 60);
  const mins = t.match(/\b(\d+)\s*(?:minutes?|mins?|minit|m)\b/);
  if (mins) return Number(mins[1]);
  if (/\bhalf an hour\b/.test(t)) return 30;
  if (/\ban hour\b|\bone hour\b/.test(t)) return 60;
  return null;
}

export function parsePart(q: string): PartOfDay | null {
  const t = q.toLowerCase();
  if (/\bmorning\b|\bpagi\b/.test(t)) return "morning";
  if (/\bafternoon\b|\bpetang\b|\blunch\b|\btengah\s*hari\b/.test(t)) return "afternoon";
  if (/\bevening\b|\bnight\b|\btonight\b|\bmalam\b/.test(t)) return "evening";
  return null;
}

/**
 * A message that is only a greeting or a thank-you ("hi", "hello!", "salam",
 * "thanks", "terima kasih"). Answered with a friendly fixed reply instead of
 * "I can only help with ...". Anything more than that is a real question.
 */
export function smallTalk(q: string): "hello" | "thanks" | null {
  const t = q.toLowerCase().replace(/[!.?,~:)(]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^(hi+|hello+|helo|hey+|hai|yo|salam|assalamualaikum|assalamu ?alaikum|good (morning|afternoon|evening)|morning|selamat (pagi|petang|tengah hari|malam)|help|what can you do|apa (yang )?(awak|kamu|anda) boleh buat)( there| assistant| bot)?$/.test(t)) return "hello";
  if (/^(ok(ay)? )?(thanks?|thank you|thx|ty|tq|terima kasih|tqvm|cheers)( so much| a lot| banyak)?$/.test(t)) return "thanks";
  return null;
}

/** Deterministic intent parser, used as-is offline and as a safety net under the LLM. */
export function parseIntent(q: string, facilities: FacLike[], now: Date = new Date()): Intent {
  const t = q.toLowerCase();

  // Order matters. Explicit rule words beat everything except a question
  // about the student's own bookings; listing beats availability only when
  // the question is about what exists, not about what is free.
  let intent: IntentKind = "other";
  if (
    /\b(no[- ]?shows?|strikes?|penali[sz]ed|penalty|banned)\b/.test(t) ||
    /\bmiss(ed|ing)?\s+(a|my|the|\d+)?\s*(booking|bookings|reservation|reservations|slot)\b/.test(t) ||
    /\b(didn'?t|did not|never)\s+(show|turn)\s+up\b/.test(t) ||
    /\b(can'?t|cannot|can not|won'?t|unable to)\s+(make it|come|attend|go)\b/.test(t) ||
    /\bnot\s+(coming|going to make it)\b/.test(t) ||
    /\bwhy\s+(can'?t|cannot|can not)\s+i\s+(book|reserve)\b/.test(t) ||
    /\b(why am i|am i)\s+(limited|blocked|restricted)\b/.test(t) ||
    /\b(tidak|tak)\s+(hadir|datang|dapat datang|boleh datang|sempat datang)\b/.test(t) ||
    /\b(terlepas|ponteng)\s+tempahan\b/.test(t) ||
    /\bkenapa\s+(saya|aku)\s+(tidak|tak)\s+(boleh|dapat)\s+(tempah|book)\b/.test(t) ||
    /\b(saya|aku)\s+(dihadkan|disekat)\b/.test(t)
  ) intent = "missed";
  else if (
    /\b(my|mine)\b.*\b(booking|bookings|reservation|reservations|slot|slots)\b/.test(t) ||
    /\b(did|have)\s+i\s+(book|booked|reserve|reserved)\b/.test(t) ||
    /\bi\s+(have|booked|reserved)\b.*\b(booking|reservation|slot|court|room)/.test(t) ||
    /\bwhen('?s| is)\s+my\b/.test(t) ||
    /\b(tempahan|booking|bookings|slot)\s+(saya|aku)\b/.test(t) ||
    /\b(saya|aku)\s+(ada|sudah|dah|telah)\s+(tempah|book|buat tempahan)/.test(t)
  ) intent = "mine";
  else if (
    /\b(rule|rules|policy|policies|cancel|cancellation|advance|approval|approve|maximum|minimum|max|min|limit|limits)\b/.test(t) ||
    /\bwho\s+(can|may|is allowed to)\s+(book|use|reserve)\b/.test(t) ||
    /\b(peraturan|polisi|syarat|batal|pembatalan|maksimum|minimum|kelulusan|lulus|had)\b/.test(t) ||
    /\bsiapa\s+(boleh|dibenarkan)\b/.test(t)
  ) intent = "rules";
  else if (
    /\b(list|show)\b.*\b(facilities|rooms|courts|halls|venues)\b/.test(t) ||
    /\bwhat can i book\b/.test(t) ||
    (/\b(what|which)\s+(facilities|rooms|courts|halls|venues)\b/.test(t) &&
      !/\b(free|available|vacant|empty|open)\b/.test(t)) ||
    /\b(senarai|tunjuk|senaraikan)\b.*\b(kemudahan|bilik|gelanggang|dewan)\b/.test(t) ||
    /\bapa\s+yang\s+boleh\s+(saya|aku)\s+tempah\b/.test(t) ||
    (/\b(kemudahan|bilik|gelanggang|dewan)\s+apa\b/.test(t) && !/\b(kosong|tersedia|free)\b/.test(t))
  ) intent = "list";
  else if (
    /\bhow long\b/.test(t) ||
    /\b(opens|opening|close|closes|closing|operating|timing|timings)\b/.test(t) ||
    /\b(open|business)\s+hours\b/.test(t) ||
    /\bwhat time\b.*\bopen\b/.test(t) ||
    /\b(buka|tutup|waktu operasi|berapa lama)\b/.test(t) || /\b(waktu|masa|jam)\s+(operasi|buka)\b/.test(t)
  ) intent = "rules";
  else if (
    /\b(free|available|availability|book|booking|slot|slots|vacant|empty|taken|busy|when|any|open|kosong)\b/.test(t) ||
    /\b(tersedia|tempah|penuh|sibuk|bila)\b/.test(t) || /\bada\s+(tak|ke|kah)\b/.test(t) || /\bboleh\b.*\btempah\b/.test(t)
  ) intent = "availability";

  const range = parseRange(q);
  const hour = range ? range.hour : parseHour(q);
  return {
    intent,
    facility: facilityTerm(q, facilities),
    date: parseDate(q, now),
    part_of_day: parsePart(q),
    hour,
    minute: hour === null ? null : range ? range.minute : parseMinute(q),
    from: hour !== null && !range && parseFrom(q),
    duration: range ? range.duration : parseDuration(q),
  };
}

/**
 * Resolve a follow-up against earlier turns. "Is Court 1 free tomorrow?"
 * followed by "what about the evening?" keeps Court 1 and tomorrow;
 * "and futsal?" keeps the question and the day but changes the facility.
 * `history` is oldest first and excludes the current turn.
 */
export function withContext(cur: Intent, history: Intent[]): Intent {
  const recent = [...history].reverse();
  const prev = recent.find((h) => h.intent !== "other");
  if (!prev) return cur;

  const hasSignal =
    cur.facility !== null || cur.date !== null || cur.part_of_day !== null ||
    cur.hour !== null || cur.duration !== null;

  let intent = cur.intent;
  if (intent === "other" && hasSignal && (prev.intent === "availability" || prev.intent === "rules"))
    intent = prev.intent;

  if (intent !== "availability" && intent !== "rules") return { ...cur, intent };

  const lastFacility = recent.find((h) => h.facility)?.facility ?? null;
  const lastDate = recent.find((h) => h.date)?.date ?? null;
  return {
    ...cur,
    intent,
    facility: cur.facility ?? lastFacility,
    date: intent === "availability" ? cur.date ?? lastDate : cur.date,
    duration: cur.duration ?? recent.find((h) => h.duration)?.duration ?? null,
  };
}

/** Is this clear enough to answer without asking the AI to read the question as well? */
export function understoodLocally(it: Intent): boolean {
  if (it.intent === "mine" || it.intent === "list" || it.intent === "missed") return true;
  return (it.intent === "availability" || it.intent === "rules") && it.facility !== null;
}

/** Validate an LLM's JSON so a malformed field can never reach a query. */
export function sanitiseIntent(raw: unknown): Partial<Intent> {
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: Partial<Intent> = {};
  if (["availability", "rules", "list", "mine", "missed", "other"].includes(r.intent as string))
    out.intent = r.intent as IntentKind;
  if (typeof r.facility === "string" && r.facility.trim()) out.facility = r.facility.trim().slice(0, 80);
  if (typeof r.date === "string" && /^20\d\d-\d{2}-\d{2}$/.test(r.date)) out.date = r.date;
  if (["morning", "afternoon", "evening"].includes(r.part_of_day as string))
    out.part_of_day = r.part_of_day as PartOfDay;
  if (Number.isInteger(r.hour) && (r.hour as number) >= 0 && (r.hour as number) <= 23) out.hour = r.hour as number;
  if (Number.isInteger(r.duration) && (r.duration as number) >= 15 && (r.duration as number) <= 600)
    out.duration = r.duration as number;
  return out;
}

// ------------------------------------------------------------ free windows --

export interface Window { start: Date; end: Date }

const PART_BOUNDS: Record<PartOfDay, [string, string]> = {
  morning: ["00:00", "12:00"],
  afternoon: ["12:00", "17:00"],
  evening: ["17:00", "23:59"],
};

/** Middle of a part of day, used as the preferred hour when none was given. */
export const PART_CENTRE: Record<PartOfDay, number> = { morning: 10, afternoon: 14, evening: 19 };

/**
 * Free time on one facility on one day: operating hours, minus bookings,
 * minus anything already past, optionally clipped to a part of the day. Gaps
 * shorter than the facility's minimum booking are dropped.
 */
export function freeWindows(
  rule: Pick<FacilityRule, "open_time" | "close_time" | "min_duration_mins">,
  reservations: Pick<Reservation, "start_time" | "end_time" | "status">[],
  dateKey: string,
  now: Date = new Date(),
  part: PartOfDay | null = null
): Window[] {
  let lo = myAt(dateKey, rule.open_time.slice(0, 5)).getTime();
  let hi = myAt(dateKey, rule.close_time.slice(0, 5)).getTime();

  if (part) {
    const [a, b] = PART_BOUNDS[part];
    lo = Math.max(lo, myAt(dateKey, a).getTime());
    hi = Math.min(hi, myAt(dateKey, b).getTime());
  }
  // nothing before now, rounded up to the next quarter hour
  const q = 15 * 60_000;
  lo = Math.max(lo, Math.ceil(now.getTime() / q) * q);
  if (hi <= lo) return [];

  const busy = reservations
    .filter((r) => r.status === "pending" || r.status === "approved")
    .map((r) => [new Date(r.start_time).getTime(), new Date(r.end_time).getTime()] as const)
    .filter(([s, e]) => e > lo && s < hi)
    .sort((a, b) => a[0] - b[0]);

  const out: Window[] = [];
  let cursor = lo;
  for (const [s, e] of busy) {
    if (s > cursor) out.push({ start: new Date(cursor), end: new Date(Math.min(s, hi)) });
    cursor = Math.max(cursor, e);
    if (cursor >= hi) break;
  }
  if (cursor < hi) out.push({ start: new Date(cursor), end: new Date(hi) });

  const min = rule.min_duration_mins * 60_000;
  return out.filter((w) => w.end.getTime() - w.start.getTime() >= min);
}

/** Is [start, start + duration) entirely inside one free window? */
export function fitsIn(windows: Window[], start: Date, durationMins: number): boolean {
  const end = start.getTime() + durationMins * 60_000;
  return windows.some((w) => w.start.getTime() <= start.getTime() && end <= w.end.getTime());
}

/** The free time from `start` onwards, leaving out anything too short to book. */
export function windowsFrom(windows: Window[], start: Date, minMins: number): Window[] {
  return windows
    .filter((w) => w.end.getTime() > start.getTime())
    .map((w) => ({ start: new Date(Math.max(w.start.getTime(), start.getTime())), end: w.end }))
    .filter((w) => w.end.getTime() - w.start.getTime() >= minMins * 60_000);
}

/** One label per room for a list: the room name, plus its type only when two rooms share a name. */
export function roomLabels(rooms: Pick<Facility, "name" | "category_name">[]): string[] {
  return rooms.map((r) =>
    rooms.filter((o) => o.name === r.name).length > 1 ? `${r.name} (${r.category_name})` : r.name);
}

export function describeWindows(windows: Window[]): string {
  return windows.map((w) => `${fmtTime(w.start)} to ${fmtTime(w.end)}`).join(", ");
}
