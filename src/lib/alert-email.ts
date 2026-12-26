/**
 * What an alert email says. Pure, so it can be tested without a mail server;
 * the sending is in app/api/notify/send. The words are the notification's own,
 * so the bell and the email never disagree.
 */
export interface AlertEmail {
  to_name: string | null;
  title: string;
  body: string | null;
  kind: string;
}

/** Alerts for managers and admins; everything else goes to the person who booked. */
const STAFF_KINDS = new Set(["new_request", "staff_cancelled", "staff_new_booking"]);

const BUTTON: Record<string, string> = {
  booking_reminder: "Open my booking",
  noshow_check: "Keep it or give it back",
  new_request: "Review the request",
};

/** Room names and staff notes are typed by people: never let them become HTML. */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

export function buildAlertEmail(a: AlertEmail, siteUrl: string): { subject: string; text: string; html: string } {
  const url = `${siteUrl.replace(/\/+$/, "")}/login`;
  const title = oneLine(a.title);
  const body = oneLine(a.body ?? "");
  // the whole name: a first word can be a title ("Encik Faiz") or half a name
  const name = oneLine(a.to_name ?? "");
  const hello = name ? `Hi ${name},` : "Hi,";
  const button = BUTTON[a.kind] ?? "Open Campus Reserve";
  const why = STAFF_KINDS.has(a.kind)
    ? "You get this because you look after this room in Campus Reserve."
    : "You get this because you have a booking in Campus Reserve.";
  const off = "To stop these emails, open the bell in the app and switch off \"Email me too\".";

  const text = [hello, "", title, ...(body ? [body] : []), "", `${button}: ${url}`, "", why, off].join("\n");

  // inline styles and a table: mail apps ignore style sheets
  const html = `<!doctype html>
<html lang="en"><body style="margin:0;padding:24px 12px;background:#f7f5f2;font-family:Arial,Helvetica,sans-serif;color:#23262e">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e6e1da;border-radius:10px">
<tr><td style="background:#a21921;border-radius:9px 9px 0 0;padding:14px 24px;color:#ffffff;font-size:15px;font-weight:bold">Campus Reserve</td></tr>
<tr><td style="padding:24px">
<p style="margin:0 0 12px;font-size:15px">${escapeHtml(hello)}</p>
<h1 style="margin:0 0 8px;font-size:20px;line-height:1.3">${escapeHtml(title)}</h1>
${body ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.5">${escapeHtml(body)}</p>` : ""}
<a href="${escapeHtml(url)}" style="display:inline-block;background:#a21921;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;padding:12px 20px;border-radius:8px">${escapeHtml(button)}</a>
</td></tr>
<tr><td style="border-top:1px solid #e6e1da;padding:14px 24px;font-size:12px;line-height:1.5;color:#5c6270">${escapeHtml(why)}<br>${escapeHtml(off)}</td></tr>
</table></td></tr></table></body></html>`;

  return { subject: `${title} - Campus Reserve`, text, html };
}

export interface MailConfig { host: string; port: number; user: string; pass: string; from: string }

/** The mail login from the server's environment, or null when email is not set up. */
export function mailConfig(env: Record<string, string | undefined>): MailConfig | null {
  const user = env.SMTP_USER?.trim();
  // Google shows app passwords in groups of four; the spaces are not part of it
  const pass = env.SMTP_PASS?.replace(/\s+/g, "");
  if (!user || !pass) return null;
  const port = Number(env.SMTP_PORT) || 465;
  return { host: env.SMTP_HOST?.trim() || "smtp.gmail.com", port, user, pass, from: env.MAIL_FROM?.trim() || user };
}
