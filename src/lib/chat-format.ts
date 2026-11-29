/**
 * Turns a chatbot reply (plain text from /api/chat) into simple blocks the
 * chat window can lay out: paragraphs, bullet lists and room-by-room rows.
 * Never produces HTML, so nothing in a reply can inject markup.
 *
 * Recognised shapes:
 *  - room rows, as the server writes them:
 *      "Today (Thu 26 Nov) at 3:00 pm:"      <- optional title
 *      "Court 1: Free 3:00pm - 5:00pm"
 *      "Court 2: Not free"
 *    (also the Malay "Kosong" / "Tidak kosong" / "Tiada masa kosong")
 *  - bullet lines: "- x", "* x", "• x", "1. x"
 *  - "Lead: a; b; c." (2+ items split by "; "), e.g. the recommender's
 *    "Best alternatives: ..." or "Your upcoming bookings: ..."
 *  - **bold** inside any text
 */
export interface Span { text: string; bold?: boolean }
export type RowTone = "free" | "busy" | "none";
export interface Row { label: string; value: string; tone: RowTone }
export type Block =
  | { kind: "p"; spans: Span[] }
  | { kind: "list"; lead: Span[] | null; items: Span[][] }
  | { kind: "rows"; title: string | null; rows: Row[] };

const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+(.+)$/;
const ROW = /^([^:\n]{1,60}):\s+(Free\b.*|Not free\b.*|No free time\b.*|Kosong\b.*|Tidak kosong\b.*|Tiada masa kosong\b.*)$/;

export function spans(text: string): Span[] {
  const out: Span[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[1], bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out.length ? out : [{ text }];
}

function tone(value: string): RowTone {
  if (/^(Not free|Tidak kosong)/.test(value)) return "busy";
  if (/^(No free time|Tiada masa kosong)/.test(value)) return "none";
  return "free";
}

/** A paragraph, or a paragraph with a trailing "Lead: a; b; c." turned into a list. */
function paragraph(text: string): Block[] {
  const firstSemi = text.indexOf("; ");
  const semis = text.split("; ").length - 1;
  if (semis >= 1) {
    const colon = text.lastIndexOf(": ", firstSemi);
    if (colon > 0) {
      // the lead is the sentence the colon ends: back up to the previous ". "
      const sentence = text.lastIndexOf(". ", colon);
      const leadStart = sentence >= 0 ? sentence + 2 : 0;
      const before = text.slice(0, leadStart).trim();
      const lead = text.slice(leadStart, colon + 1).trim();
      const items = text.slice(colon + 2).replace(/\.\s*$/, "").split("; ").map((s) => s.trim()).filter(Boolean);
      if (items.length >= 2) {
        const out: Block[] = [];
        if (before) out.push({ kind: "p", spans: spans(before) });
        out.push({ kind: "list", lead: spans(lead), items: items.map(spans) });
        return out;
      }
    }
  }
  return [{ kind: "p", spans: spans(text) }];
}

export function formatReply(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(...paragraph(para.join(" ").trim()));
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) { flush(); continue; }

    const row = ROW.exec(line);
    if (row) {
      // a title line just before the rows ("Today ... at 3:00 pm:") belongs to them
      let title: string | null = null;
      if (para.length && para[para.length - 1].endsWith(":")) title = para.pop()!.replace(/:$/, "");
      flush();
      const rows: Row[] = [];
      for (; i < lines.length; i++) {
        const r = ROW.exec(lines[i].trim());
        if (!r) { i--; break; }
        rows.push({ label: r[1].trim(), value: r[2].trim(), tone: tone(r[2].trim()) });
      }
      blocks.push({ kind: "rows", title, rows });
      continue;
    }

    const bullet = BULLET.exec(line);
    if (bullet) {
      const lead = para.length && para[para.length - 1].endsWith(":") ? para.pop()! : null;
      flush();
      const items: Span[][] = [];
      for (; i < lines.length; i++) {
        const b = BULLET.exec(lines[i]);
        if (!b) { i--; break; }
        items.push(spans(b[1].trim()));
      }
      blocks.push({ kind: "list", lead: lead ? spans(lead) : null, items });
      continue;
    }

    para.push(line);
  }
  flush();
  return blocks;
}
