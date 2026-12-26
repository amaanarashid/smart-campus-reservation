/**
 * Database checks for upgrade-alerts.sql (reminder before a booking, staff
 * alerts, email queue) on the throwaway Postgres 17 (pg-harness.mjs). The
 * mail server and pg_net are stand-ins; nothing here touches the live
 * database or sends an email.
 *
 *   cd scripts/eval && npm install && node alerts-db.mjs
 */
import pg from "pg";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { startDb, asUser, CONN } from "./pg-harness.mjs";

const SUPA = join(dirname(fileURLToPath(import.meta.url)), "../../supabase/");
let failed = 0, total = 0;
const check = (name, ok, detail) => {
  total++; if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const { c, stop } = await startDb();
c.on("error", () => {});
await c.query(`create schema net; create table net.calls(url text, body jsonb);
  create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
    headers jsonb default '{}'::jsonb, timeout_milliseconds int default 5000) returns bigint
    language sql as $$ insert into net.calls values (url, body); select 1::bigint $$;`);
for (const f of ["upgrade-staff-bookings.sql", "upgrade-strikes.sql", "upgrade-checkout.sql", "upgrade-alerts.sql", "upgrade-alerts.sql"]) {   // twice: re-runnable
  await c.query(readFileSync(SUPA + f, "utf8").replace(/create extension if not exists pg_(cron|net);/g, ""));
}
const u = new pg.Client(CONN); u.on("error", () => {}); await u.connect();

try {
  const people = [[1, "admin", "admin@apu.test"], [2, "facility_manager", "manager@apu.test"], [3, "student", "aina@apu.test"],
    [4, "student", "off@apu.test"], [5, "student", "p01@study.campus"], [6, "facility_manager", "second@apu.test"]];
  for (const [n, role, email] of people) {
    await c.query("insert into auth.users(id,email) values($1,$2)", [uid(n), email]);
    await c.query("insert into profiles(id,full_name,email,role) values($1,$2,$3,$4)", [uid(n), `U${n}`, email, role]);
  }
  const [A, M, S, OFF, STUDY, M2] = [1, 2, 3, 4, 5, 6].map(uid);
  await c.query("update profiles set email_alerts = false where id = $1", [OFF]);
  const cat = async (slug, auto) => (await c.query(`insert into facility_categories(name,slug,venue,auto_approve,checkin_grace_mins,cancellation_hours,open_time,close_time,max_advance_days)
    values($1,$1,'Library',$2,10,0,'00:00','23:59',14) returning id`, [slug, auto])).rows[0].id;
  const autoCat = await cat("eval_auto", true), askCat = await cat("eval_ask", false);
  let roomNo = 0;
  const room = async (category = autoCat, managers = [M]) => {
    const id = (await c.query("insert into facilities(category_id,name,capacity) values($1,$2,6) returning id", [category, `Room ${++roomNo}`])).rows[0].id;
    for (const m of managers) await c.query("insert into facility_managers(facility_id,manager_id) values($1,$2)", [id, m]);
    return id;
  };
  /** a booking written directly (as a seed or the scheduler would): starts `from` from now, booked `ago` ago */
  const put = async (who, from, { status = "approved", ago = "1 day", kind = null, checkedIn = null, facility } = {}) => (await c.query(
    `insert into reservations(facility_id,user_id,start_time,end_time,participants,status,created_at,booking_kind,checked_in_at)
     values($1,$2,now() + $3::interval, now() + $3::interval + interval '1 hour',2,$4,now() - $5::interval,$6,$7) returning id`,
    [facility ?? await room(), who, from, status, ago, kind, checkedIn])).rows[0].id;
  const notes = async (entity, type) => (await c.query(
    "select * from notifications where entity_id=$1 and ($2::text is null or type=$2) order by created_at", [entity, type ?? null])).rows;
  const remind = async () => (await c.query("select remind_booking_start() n")).rows[0].n;
  const emailOf = async (entity, type) => (await c.query(
    "select o.*, n.user_id from email_outbox o join notifications n on n.id=o.notification_id where n.entity_id=$1 and n.type=$2", [entity, type])).rows;

  // ---- reminder before a booking ----
  const soon = await put(S, "50 minutes");
  const far = await put(S, "3 hours");
  const pend = await put(S, "40 minutes", { status: "pending" });
  const fresh = await put(S, "45 minutes", { ago: "5 minutes" });
  const block = await put(M, "30 minutes", { kind: "block" });
  const inAlready = await put(S, "10 minutes", { checkedIn: new Date() });
  const risky = await put(S, "55 minutes");
  await c.query("insert into booking_risk(reservation_id,risk,reminded_at) values($1,0.5,now())", [risky]);
  const n1 = await remind();
  const [r1] = await notes(soon, "booking_reminder");
  check("an approved booking 50 minutes away gets a reminder", !!r1 && r1.user_id === S, r1?.body);
  check("it names the room, the time and the check-in deadline", /^Room 1, Library at \d{1,2}:\d\d [ap]m\. Check in by \d{1,2}:\d\d [ap]m/.test(r1?.body ?? ""));
  check("only that one was due", n1 === 1, `${n1} sent`);
  for (const [name, id] of [["3 hours away", far], ["still waiting for approval", pend], ["booked 45 minutes ahead", fresh],
    ["a staff block", block], ["already checked in", inAlready], ["already asked \"Still coming?\"", risky]]) {
    check(`no reminder: ${name}`, (await notes(id, "booking_reminder")).length === 0);
  }
  check("running again sends nothing twice", (await remind()) === 0 && (await notes(soon, "booking_reminder")).length === 1);

  // ---- staff alerts ----
  const book = (who, facility, hours, status = "approved") => asUser(u, who,
    `insert into reservations(facility_id,user_id,start_time,end_time,participants,status)
     values($1,$2,date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur' + interval '3 days' + make_interval(hours => $3),
                 date_trunc('day', now() at time zone 'Asia/Kuala_Lumpur') at time zone 'Asia/Kuala_Lumpur' + interval '3 days' + make_interval(hours => $3 + 1),3,$4) returning id`, [facility, who, hours, status]);
  const R = await room(autoCat, [M, M2]);
  const b = await book(S, R, 10); const bid = b.rows?.[0]?.id;
  const nb = await notes(bid, "staff_new_booking");
  check("both managers hear about a new auto-approved booking", b.ok && nb.length === 2 && nb.every((x) => [M, M2].includes(x.user_id)), b.error ?? nb[0]?.body);
  check("the student is not told about their own booking", (await notes(bid)).every((x) => x.user_id !== S));
  const can = await asUser(u, S, "update reservations set status='cancelled' where id=$1", [bid]);
  const nc = await notes(bid, "staff_cancelled");
  check("both managers hear when the student cancels", can.ok && nc.length === 2, can.error ?? nc[0]?.body);

  const noMgr = await room(autoCat, []);
  const b2 = await book(S, noMgr, 11);
  check("a room with no manager: the admin hears", (await notes(b2.rows?.[0]?.id, "staff_new_booking")).map((x) => x.user_id).join() === A);

  const ask = await room(askCat);
  const b3 = await book(S, ask, 12, "pending"); const pid = b3.rows?.[0]?.id;
  check("a request needing approval sends the old alert only", (await notes(pid, "new_request")).length === 1 && (await notes(pid, "staff_new_booking")).length === 0);
  await asUser(u, M, "update reservations set status='approved' where id=$1", [pid]);
  check("approving it does not alert staff again", (await notes(pid, "staff_new_booking")).length === 0 && (await notes(pid, "booking_approved")).length === 1);
  await asUser(u, M, "update reservations set status='cancelled', cancel_reason='staff', staff_note='Pipe burst' where id=$1", [pid]);
  check("staff cancelling tells the student, not staff", (await notes(pid, "staff_cancelled")).length === 0 && (await notes(pid, "booking_cancelled")).length === 1);

  const late = await put(S, "30 minutes", { facility: await room() });
  await c.query("update facility_categories set cancellation_hours = 2 where id = $1", [autoCat]);
  const rel = await asUser(u, S, "select release_my_booking($1)", [late]);
  check("\"Can't make it\" tells staff too", rel.ok && (await notes(late, "staff_cancelled")).length === 1, rel.error);
  await c.query("update facility_categories set cancellation_hours = 0 where id = $1", [autoCat]);
  const seeded = await put(S, "5 days");
  check("rows written by a seed or the scheduler stay quiet", (await notes(seeded)).length === 0);
  const own = await room(autoCat, [M]);
  const b4 = await book(M, own, 13);
  check("a manager booking their own room is not told about it", b4.ok && (await notes(b4.rows[0].id)).length === 0, b4.error);

  // ---- email queue ----
  check("a reminder is queued as an email", (await emailOf(soon, "booking_reminder")).length === 1);
  check("a cancellation is emailed to staff, a new auto-approved booking is not",
    (await emailOf(bid, "staff_cancelled")).length === 2 && (await emailOf(bid, "staff_new_booking")).length === 0);
  const offB = await put(OFF, "50 minutes"), studyB = await put(STUDY, "50 minutes");
  await remind();
  check("emails switched off: bell only", (await notes(offB, "booking_reminder")).length === 1 && (await emailOf(offB, "booking_reminder")).length === 0);
  check("demo and study accounts are never emailed", (await notes(studyB, "booking_reminder")).length === 1 && (await emailOf(studyB, "booking_reminder")).length === 0);

  const pinged = (await c.query("select ping_alert_emails() p")).rows[0].p;
  const calls = (await c.query("select * from net.calls")).rows;
  check("with emails waiting, the site is asked to send them", pinged === true && calls.length === 1 && calls[0].url.endsWith("/api/notify/send"), calls[0]?.url);

  const c2 = new pg.Client(CONN); await c2.connect();
  const waiting = Number((await c.query("select count(*) n from email_outbox where status='queued'")).rows[0].n);
  const [x, y] = await Promise.all([c.query("select * from claim_alert_emails(50)"), c2.query("select * from claim_alert_emails(50)")]);
  const ids = [...x.rows, ...y.rows].map((r) => r.id);
  check("two runs at once never take the same email", new Set(ids).size === ids.length && ids.length > 0, `${ids.length} of ${waiting}`);
  const mine = [...x.rows, ...y.rows].find((r) => r.kind === "booking_reminder" && r.to_email === "aina@apu.test");
  check("a claimed email has the address, name and text", !!mine && mine.to_name === "U3" && mine.title === "Your booking starts soon");
  check("nothing left to take straight after", (await c.query("select * from claim_alert_emails(50)")).rows.length === 0);

  await c.query("select finish_alert_email($1)", [mine.id]);
  check("sent is recorded", (await c.query("select status, sent_at from email_outbox where id=$1", [mine.id])).rows[0].status === "sent");
  const other = ids.find((i) => i !== mine.id);
  await c.query("select finish_alert_email($1,'mailbox full')", [other]);
  check("a failed send goes back in the queue", (await c.query("select status from email_outbox where id=$1", [other])).rows[0].status === "queued");
  for (let i = 0; i < 2; i++) { await c.query("select * from claim_alert_emails(50)"); await c.query("select finish_alert_email($1,'mailbox full')", [other]); }
  const gaveUp = (await c.query("select status, attempts from email_outbox where id=$1", [other])).rows[0];
  check("it gives up after 3 tries", gaveUp.status === "failed" && gaveUp.attempts === 3, `${gaveUp.status}, ${gaveUp.attempts}`);

  const gone = await put(S, "52 minutes"); await remind();
  await c.query("update reservations set status='cancelled', cancel_reason='user' where id=$1", [gone]);
  const old = await put(S, "53 minutes"); await remind();
  await c.query("update email_outbox set created_at = now() - interval '31 minutes' where notification_id in (select id from notifications where entity_id=$1)", [old]);
  await c.query("select * from claim_alert_emails(50)");
  check("no email for a booking cancelled in the meantime", (await emailOf(gone, "booking_reminder"))[0].status === "skipped");
  check("a reminder older than 30 minutes is dropped", (await emailOf(old, "booking_reminder"))[0].status === "expired");
  await c.query("update email_outbox set status='sent' where status in ('queued','sending')");
  check("nothing waiting: the site is left alone", (await c.query("select ping_alert_emails() p")).rows[0].p === false);

  // ---- who may do what ----
  const peek = await asUser(u, S, "select * from email_outbox");
  check("students can't read the email queue", !peek.ok || peek.rows.length === 0, peek.error);
  const grants = (await c.query(`select p.oid::regprocedure::text f, has_function_privilege('authenticated', p.oid, 'execute') a, has_function_privilege('anon', p.oid, 'execute') b
    from pg_proc p where proname in ('remind_booking_start','notify_staff_booking','queue_alert_email','claim_alert_emails','finish_alert_email','ping_alert_emails')`)).rows;
  check("none of the new functions can be called from the browser", grants.length === 6 && grants.every((g) => !g.a && !g.b));
  check("the server can take and finish emails", (await c.query(`select has_function_privilege('service_role','claim_alert_emails(int)','execute') a,
    has_function_privilege('service_role','finish_alert_email(uuid,text)','execute') b`)).rows.every((g) => g.a && g.b));
  const pref = await asUser(u, S, "update profiles set email_alerts=false where id=$1 returning email_alerts", [S]);
  check("a student can switch their own emails off", pref.ok && pref.rows[0]?.email_alerts === false, pref.error);
  const jobs = (await c.query("select jobname from cron.job where jobname in ('remind-booking-start','ping-alert-emails')")).rows;
  check("both jobs are scheduled once, even after a re-run", jobs.length === 2);
  await c2.end();
} catch (e) {
  failed++; console.log("FAIL  stopped early:", e.message, e.where ?? "");
} finally {
  await u.end();
  await stop();
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
