/**
 * Database checks for upgrade-checkout.sql ("Check out" from the app) on the
 * throwaway Postgres 17 (pg-harness.mjs). Nothing here touches the live database.
 *
 *   cd scripts/eval && npm install && node checkout-db.mjs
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
for (const f of ["upgrade-staff-bookings.sql", "upgrade-strikes.sql", "upgrade-checkout.sql", "upgrade-checkout.sql"]) {   // twice: re-runnable
  await c.query(readFileSync(SUPA + f, "utf8"));
}
const u = new pg.Client(CONN); u.on("error", () => {}); await u.connect();

try {
  for (const [n, role] of [[1, "admin"], [3, "student"], [4, "student"]]) {
    await c.query("insert into auth.users(id,email) values($1,$2)", [uid(n), `u${n}@eval.campus`]);
    await c.query("insert into profiles(id,full_name,email,role) values($1,$2,$3,$4)", [uid(n), `U${n}`, `u${n}@eval.campus`, role]);
  }
  const S = uid(3), T = uid(4);
  const cat = (await c.query(`insert into facility_categories(name,slug,venue,auto_approve,checkin_grace_mins,cancellation_hours,open_time,close_time,max_advance_days)
    values('Eval Room','eval_room','Library',true,10,1,'00:00','23:59',14) returning id`)).rows[0].id;
  let roomNo = 0;
  const room = async () => (await c.query("insert into facilities(category_id,name,capacity) values($1,$2,6) returning id", [cat, `Room ${++roomNo}`])).rows[0].id;
  /** a booking written directly: starts `from` from now, ends `to` from now */
  const put = async (who, facility, from, to, extra = {}) => (await c.query(
    `insert into reservations(facility_id,user_id,start_time,end_time,participants,status,checked_in_at)
     values($1,$2,now() + $3::interval, now() + $4::interval,1,$5,$6) returning id`,
    [facility, who, from, to, extra.status ?? "approved", extra.checked_in_at ?? null])).rows[0].id;
  const row = async (id) => (await c.query("select * from reservations where id=$1", [id])).rows[0];
  const out = (who, id) => asUser(u, who, "select public.check_out_my_booking($1) r", [id]);

  // ---- the happy path ----
  const A = await room();
  const b1 = await put(S, A, "-20 minutes", "40 minutes", { checked_in_at: new Date(Date.now() - 19 * 60_000) });
  const before = await row(b1);
  const r1 = await out(S, b1);
  check("the booker checks out of a running, checked-in booking", r1.ok, r1.error);
  const after = await row(b1);
  check("it ends on the next whole minute", after.end_time.getSeconds() === 0 && after.end_time > new Date() &&
    after.end_time.getTime() - Date.now() <= 60_000, after.end_time.toISOString());
  check("stays approved, checked in, not a no-show", after.status === "approved" && !!after.checked_in_at && after.no_show === false);
  check("marked checked_out with released_at", after.cancel_reason === "checked_out" && !!after.released_at);
  const freed = r1.ok ? r1.rows[0].r.freed_mins : -1;
  const expectFreed = Math.floor((before.end_time - after.end_time) / 60_000);
  check("returns the minutes given back", freed === expectFreed && freed >= 38, `${freed} vs ${expectFreed}`);
  const again = await out(S, b1);
  check("checking out twice is refused", !again.ok && /already checked out/.test(again.error ?? ""), again.error);

  // ---- the freed time can be booked straight away ----
  const next = await asUser(u, T,
    `insert into reservations(facility_id,user_id,start_time,end_time,participants)
     values($1,$2,$3::timestamptz, $3::timestamptz + interval '1 hour',1) returning id`,
    [A, T, after.end_time]);
  check("another student books the freed time right away", next.ok, next.error);

  // ---- refusals ----
  const B = await room();
  const notMine = await put(S, B, "-10 minutes", "50 minutes", { checked_in_at: new Date() });
  const r2 = await out(T, notMine);
  check("someone else's booking is refused", !r2.ok && r2.code === "42501" && (await row(notMine)).cancel_reason === null, r2.error);

  const C = await room();
  const notIn = await put(S, C, "-5 minutes", "55 minutes");
  const r3 = await out(S, notIn);
  check("not checked in: refused, points to Can't make it", !r3.ok && /Can't make it/.test(r3.error ?? ""), r3.error);

  const D = await room();
  const future = await put(S, D, "2 hours", "3 hours", { checked_in_at: null });
  const r4 = await out(S, future);
  check("a booking that has not started is refused", !r4.ok && /not checked in|not running/.test(r4.error ?? ""), r4.error);

  const E = await room();
  const pend = await put(S, E, "-5 minutes", "55 minutes", { status: "pending", checked_in_at: new Date() });
  const r5 = await out(S, pend);
  check("a pending booking is refused", !r5.ok && /approved/.test(r5.error ?? ""), r5.error);

  const F = await room();
  const ending = await put(S, F, "-59 minutes", "1 minute", { checked_in_at: new Date(Date.now() - 50 * 60_000) });
  // end exactly on the coming whole minute, so "now" can't be rounded up past it
  await c.query("update reservations set end_time = date_trunc('minute', now()) + interval '1 minute' where id=$1", [ending]);
  const r6 = await out(S, ending);
  check("under a minute left: refused, nothing changes", !r6.ok && /within a minute/.test(r6.error ?? "") &&
    (await row(ending)).cancel_reason === null, r6.error);

  // ---- the old way is still closed ----
  const G = await room();
  const direct = await put(S, G, "-10 minutes", "50 minutes", { checked_in_at: new Date() });
  const r7 = await asUser(u, S, "update reservations set end_time = now() + interval '1 minute' where id=$1", [direct]);
  check("a student still can't change end_time directly", !r7.ok, r7.error);

  // ---- grants ----
  const anon = await c.query(`select has_function_privilege('anon', 'public.check_out_my_booking(uuid)', 'execute') a,
                                     has_function_privilege('authenticated', 'public.check_out_my_booking(uuid)', 'execute') b`);
  check("anon can't call it, signed-in users can", anon.rows[0].a === false && anon.rows[0].b === true);
  const reasons = await c.query(`select pg_get_constraintdef(oid) d from pg_constraint where conname='reservations_cancel_reason_check'`);
  check("cancel_reason keeps every older reason", ["user", "no_checkin", "early_leave", "admin", "staff", "released", "checked_out"]
    .every((x) => reasons.rows[0].d.includes(`'${x}'`)));
} finally {
  await u.end();
  await stop();
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
