import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";
import { buildAlertEmail, mailConfig } from "@/lib/alert-email";

/**
 * Send the alert emails that are waiting (upgrade-alerts.sql).
 *
 *   POST /api/notify/send
 *
 * Called by the database every minute while the queue is not empty. It takes
 * no input and gives nothing away, so it needs no secret: whoever calls it can
 * only make emails that are already due go out, each of them once.
 *
 * Needs on Vercel: SUPABASE_SERVICE_ROLE_KEY, and a mail login, e.g. a Gmail
 * address in SMTP_USER and its app password in SMTP_PASS. Without the login
 * nothing is taken from the queue and the bell in the app still works.
 */
export const runtime = "nodejs";
export const maxDuration = 60;

interface Claimed { id: string; to_email: string; to_name: string | null; title: string; body: string | null; kind: string }

const json = (body: unknown, status = 200) => NextResponse.json(body, { status });

export async function POST() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const mail = mailConfig(process.env);
  if (!url || !service || !mail) return json({ ok: false, error: "Email is not set up." }, 503);

  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc("claim_alert_emails", { p_limit: 20 });
  if (error) {
    console.error("claim_alert_emails:", error.message);
    return json({ ok: false, error: "The queue could not be read." }, 500);
  }
  const waiting = (data as Claimed[] | null) ?? [];
  if (waiting.length === 0) return json({ ok: true });

  const smtp = nodemailer.createTransport({
    host: mail.host, port: mail.port, secure: mail.port === 465, requireTLS: mail.port !== 465,
    auth: { user: mail.user, pass: mail.pass },
    connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
  });
  const site = process.env.SITE_URL || "https://smart-campus-reservation.vercel.app";
  try {
    // one at a time: mail servers slow down or refuse a burst
    for (const m of waiting) {
      let failure: string | null = null;
      try {
        await smtp.sendMail({
          from: { name: "Campus Reserve", address: mail.from },
          to: { name: m.to_name ?? "", address: m.to_email },
          ...buildAlertEmail(m, site),
        });
      } catch (e) {
        failure = e instanceof Error ? e.message : "send failed";
        console.error("alert email:", failure);
      }
      const { error: doneErr } = await db.rpc("finish_alert_email", { p_id: m.id, p_error: failure });
      if (doneErr) console.error("finish_alert_email:", doneErr.message);
    }
  } finally {
    smtp.close();
  }
  return json({ ok: true });
}
