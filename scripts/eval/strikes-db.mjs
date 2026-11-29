/**
 * Database checks for upgrade-strikes.sql (missed-booking strikes and
 * "Can't make it") on the throwaway Postgres 17 (pg-harness.mjs).
 * Nothing here touches the live database.
 *
 *   cd scripts/eval && npm install && node strikes-db.mjs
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
for (const f of ["upgrade-staff-bookings.sql", "upgrade-strikes.sql", "upgrade-strikes.sql"]) {   // twice: re-runnable
  await c.query(readFileSync(SUPA + f, "utf8"));
}
const u = new pg.Client(CONN); u.on("error", () => {}); await u.connect();

try {
  for (const [n, role] of [[1, "admin"], [2, "facility_manager"], [3, "student"], [4, "student"]]) {
    await c.query("insert into auth.users(id,email) values($1,$2)", [uid(n), `u${n}@eval.campus`]);
    await c.query("insert into profiles(id,full_name,email,role) values($1,$2,$3,$4)", [uid(n), `U${n}`, `u${n}@eval.campus`, role]);
  }
  const ADMIN = uid(1), MANAGER = uid(2), S = uid(3), T = uid(4);
  // grace 10 min, 2 h cancel notice, open all day
  const cat = (await c.query(`insert into facility_categories(name,slug,venue,auto_approve,checkin_grace_mins,cancellation_hours,open_time,close_time,max_advance_days)
    values('Eval Room','eval_room','Library',true,10,2,'00:00','23:59',14) returning id`)).rows[0].id;
  // no grace at all
  const cat2 = (await c.query(`insert into facility_categories(name,slug,venue,auto_approve,checkin_grace_mins,cancellation_hours,open_time,close_time,max_advance_days)
    values('Eval Court','eval_court','Sports',true,null,2,'00:00','23:59',14) returning id`)).rows[0].id;
  const roomA = (await c.query("insert into facilities(category_id,name,capacity) values($1,'Room A',6) returning id", [cat])).rows[0].id;
  const roomB = (await c.query("insert into facilities(category_id,name,capacity) values($1,'Court B',6) returning id", [cat2])).rows[0].id;
  await c.query("insert into facility_managers(facility_id,manager_id) values($1,$2)", [roomA, MANAGER]);

  /** a booking written directly (no rules), start = now + `offset` */
  const put = async (who, room, offset, extra = {}) => {
    const cols = { status: "approved", no_show: false, ...extra };
    const r = await c.query(
      `insert into reservations(facility_id,user_id,start_time,end_time,participants,status,no_show,booking_kind,checked_in_at)
       values($1,$2,now() + $3::interval, now() + $3::interval + interval '1 hour',1,$4,$5,$6,$7) returning id`,
      [room, who, offset, cols.status, cols.no_show, cols.booking_kind ?? null, cols.checked_in_at ?? null]);
    return r.rows[0].id;
  };
  /** a student's own booking through the table (all rules apply): N days ahead, 10:00 + h Malaysia time */
  const book = (who, days, h = 0, room = roomA) => asUser(u, who,
    `insert into reservations(facility_id,user_id,start_time,end_time,participants)
     values($1,$2, ((now() at time zone 'Asia/Kuala_Lumpur')::date + $3::int + time '10:00' + make_interval(hours => $4::int)) at time zone 'Asia/Kuala_Lumpur',
                   ((now() at time zone 'Asia/Kuala_Lumpur')::date + $3::int + time '11:00' + make_interval(hours => $4::int)) at time zone 'Asia/Kuala_Lumpur', 1) returning id`,
    [room, who, days, h]);
  const status = async (who) => (await c.query("select * from strike_status($1)", [who])).rows[0];
  // notes written in one transaction share created_at, so ask for the type
  const lastNote = async (who, type) => (await c.query(
    "select * from notifications where user_id=$1 and ($2::text is null or type=$2) order by created_at desc limit 1", [who, type ?? null])).rows[0];
  let roomNo = 0;
  /** a new room of the same type, so test bookings never overlap */
  const fresh = async (category) => (await c.query("insert into facilities(category_id,name,capacity) values($1,$2,6) returning id", [category, `Spare ${++roomNo}`])).rows[0].id;
  const notes = async (who, type) => (await c.query("select count(*)::int n from notifications where user_id=$1 and type=$2", [who, type])).rows[0].n;
  const drop = (id) => c.query("delete from reservations where id=$1", [id]);

  // ---- schema ----
  const cols = (await c.query(`select column_name from information_schema.columns
    where table_schema='public' and table_name='reservations' and column_name like 'strike_cleared%'`)).rows.length;
  check("reservations has strike_cleared_at / _by", cols === 2);
  check("cancel_reason accepts 'released' (and still 'staff')",
    !!(await c.query(`select 1 from pg_constraint where conname='reservations_cancel_reason_check'
       and pg_get_constraintdef(oid) like '%released%' and pg_get_constraintdef(oid) like '%staff%'`)).rows.length);

  // ---- no strikes: normal booking ----
  const free = await book(S, 5);
  check("with no strikes a student books 5 days ahead", free.ok, free.error);
  if (free.ok) await drop(free.rows[0].id);
  check("strike_status starts at 0, not limited", (await status(S)).strikes === 0 && (await status(S)).limited_until === null);

  // ---- strike 1: manager marks a no-show ----
  const p1 = await put(S, roomA, "-3 days");
  const m1 = await asUser(u, MANAGER, "update reservations set no_show = true where id = $1", [p1]);
  check("a manager marks a no-show in their room", m1.ok, m1.error);
  let n = await lastNote(S);
  check("student is told: 'Missed booking (1 of 3)'", n?.type === "strike" && n.title === "Missed booking (1 of 3)", n?.title);
  check("first note explains cancelling instead", /Can't make it/.test(n?.body ?? ""), n?.body);

  // ---- strike 2: warning ----
  const p2 = await put(S, roomA, "-2 days");
  await asUser(u, MANAGER, "update reservations set no_show = true where id = $1", [p2]);
  n = await lastNote(S);
  check("second note is a warning (2 of 3)", n?.title === "Missed booking (2 of 3)" && /One more/.test(n.body), n?.title);
  const two = await book(S, 5);
  check("2 strikes: still no limits", two.ok, two.error);
  if (two.ok) await drop(two.rows[0].id);

  // ---- strike 3: from auto-release ----
  const p3 = await put(S, roomA, "-20 minutes");
  const released = (await c.query("select release_no_shows() n")).rows[0].n;
  check("auto-release marks the un-checked-in booking", released === 1 &&
    (await c.query("select no_show from reservations where id=$1", [p3])).rows[0].no_show === true);
  n = await lastNote(S, "strike");
  check("third note says limits are on", n?.title === "Booking limits are on" && /2 days ahead/.test(n.body), n?.body);
  let st = await status(S);
  const expect = (await c.query("select start_time + interval '30 days' t from reservations where id=$1", [p1])).rows[0].t;
  check("3 strikes; limited until the oldest of the three expires", st.strikes === 3 &&
    st.limited_until?.getTime() === expect.getTime(), `${st.strikes}, ${st.limited_until?.toISOString()}`);

  // ---- the limits ----
  const far = await book(S, 5);
  check("limited: 5 days ahead is refused", !far.ok && /only book up to 2 days ahead/.test(far.error ?? ""), far.error);
  const near = await book(S, 1);
  check("limited: 1 day ahead is allowed", near.ok, near.error);
  const second = await book(S, 1, 3);
  check("limited: a second upcoming booking is refused", !second.ok && /hold only 1 upcoming booking/.test(second.error ?? ""), second.error);
  const otherType = await book(S, 1, 5, roomB);
  check("the one-booking limit covers every facility type", !otherType.ok, otherType.error);
  check("another student is not affected", (await book(T, 5)).ok);
  const walkIn = await asUser(u, MANAGER,
    `select staff_create_booking($1, ((now() at time zone 'Asia/Kuala_Lumpur')::date + 6 + time '10:00') at time zone 'Asia/Kuala_Lumpur',
       ((now() at time zone 'Asia/Kuala_Lumpur')::date + 6 + time '11:00') at time zone 'Asia/Kuala_Lumpur', 'walk_in', $2) as id`, [roomA, S]);
  check("a manager's walk-in for the student is not limited", walkIn.ok, walkIn.error);
  if (walkIn.ok) await drop(walkIn.rows[0].id);

  // ---- privacy ----
  check("students cannot call strike_status()", !(await asUser(u, T, "select * from strike_status($1)", [S])).ok);
  check("students cannot call active_strikes()", !(await asUser(u, T, "select * from active_strikes($1)", [S])).ok);
  check("check_strike_limits() refuses someone else's id",
    !(await asUser(u, T, "select check_strike_limits($1, now() + interval '5 days')", [S])).ok);

  // ---- what does not count ----
  const old = await put(S, roomA, "-31 days", { no_show: true });
  const blk = await put(S, roomA, "-1 day", { no_show: true, booking_kind: "block" });
  check("strikes older than 30 days and blocks do not count", (await status(S)).strikes === 3);
  await drop(old); await drop(blk);

  // ---- students cannot touch strikes ----
  const self = await asUser(u, S, "update reservations set strike_cleared_at = now() where id = $1", [p1]);
  check("a student cannot clear their own strike through the table", !self.ok, self.error);
  check("a student cannot call clear_strike()", !(await asUser(u, S, "select clear_strike($1)", [p1])).ok);
  check("another student cannot call clear_strike()", !(await asUser(u, T, "select clear_strike($1)", [p1])).ok);
  const sneak = await asUser(u, T,
    `insert into reservations(facility_id,user_id,start_time,end_time,participants,strike_cleared_at)
     values($1,$2, ((now() at time zone 'Asia/Kuala_Lumpur')::date + 3 + time '15:00') at time zone 'Asia/Kuala_Lumpur',
                   ((now() at time zone 'Asia/Kuala_Lumpur')::date + 3 + time '16:00') at time zone 'Asia/Kuala_Lumpur', 1, now()) returning strike_cleared_at`, [roomA, T]);
  check("strike_cleared_at cannot be set on a new booking", sneak.ok && sneak.rows[0].strike_cleared_at === null, sneak.error);

  // ---- manager removes one ----
  const cl = await asUser(u, MANAGER, "select clear_strike($1)", [p2]);
  check("the room's manager removes a strike", cl.ok, cl.error);
  st = await status(S);
  check("2 strikes left, limits lifted", st.strikes === 2 && st.limited_until === null);
  const row = (await c.query("select no_show, strike_cleared_by from reservations where id=$1", [p2])).rows[0];
  check("the no-show stays recorded (only the strike goes)", row.no_show === true && row.strike_cleared_by === MANAGER);
  check("the student is told it was removed", (await lastNote(S))?.type === "strike_cleared");
  check("removing it again changes nothing", (await asUser(u, MANAGER, "select clear_strike($1)", [p2])).ok && (await notes(S, "strike_cleared")) === 1);
  const otherRoom = await put(S, roomB, "-1 day", { no_show: true });
  check("a manager cannot clear a strike from a room they do not manage", !(await asUser(u, MANAGER, "select clear_strike($1)", [otherRoom])).ok);
  check("a booking that is not a no-show cannot be 'cleared'", !(await asUser(u, MANAGER, "select clear_strike($1)", [await put(S, roomA, "-4 days")])).ok);

  // ---- admin clears everything ----
  check("only an admin can clear all of a person's strikes", !(await asUser(u, MANAGER, "select clear_user_strikes($1)", [S])).ok);
  const all = await asUser(u, ADMIN, "select clear_user_strikes($1) n", [S]);
  check("admin clears all live strikes", all.ok && all.rows[0].n === 3 && (await status(S)).strikes === 0, all.error ?? all.rows[0].n);

  // ---- "Can't make it" ----
  const soon = await put(S, await fresh(cat), "30 minutes");
  const r1 = await asUser(u, S, "select release_my_booking($1) why", [soon]);
  const r1row = (await c.query("select status, cancel_reason, no_show, released_at from reservations where id=$1", [soon])).rows[0];
  check("release inside the 2 h notice works (too late for a normal cancel)", r1.ok && r1.rows[0].why === "released" &&
    r1row.status === "cancelled" && r1row.cancel_reason === "released" && !r1row.no_show && !!r1row.released_at, r1.error);
  const direct = await asUser(u, S, "update reservations set status='cancelled' where id=$1", [await put(S, await fresh(cat), "40 minutes")]);
  check("(a normal cancel is still refused inside the notice)", !direct.ok);
  const early = await put(S, await fresh(cat), "5 days");
  const r2 = await asUser(u, S, "select release_my_booking($1) why", [early]);
  check("release well ahead counts as a normal cancel", r2.ok && r2.rows[0].why === "user", r2.error);
  const started = await put(S, await fresh(cat), "-5 minutes");
  check("release 5 min after the start (grace 10) works", (await asUser(u, S, "select release_my_booking($1)", [started])).ok);
  const late = await put(S, await fresh(cat), "-12 minutes");
  const r3 = await asUser(u, S, "select release_my_booking($1)", [late]);
  check("release after the grace is refused", !r3.ok && /Too late/.test(r3.error ?? ""), r3.error);
  const ng1 = await put(S, await fresh(cat2), "-14 minutes"), ng2 = await put(S, await fresh(cat2), "-16 minutes");
  check("room without grace: release until start + 15 min",
    (await asUser(u, S, "select release_my_booking($1)", [ng1])).ok && !(await asUser(u, S, "select release_my_booking($1)", [ng2])).ok);
  check("someone else's booking cannot be released", !(await asUser(u, T, "select release_my_booking($1)", [await put(S, await fresh(cat), "1 hour")])).ok);
  check("a checked-in booking cannot be released",
    !(await asUser(u, S, "select release_my_booking($1)", [await put(S, await fresh(cat), "-2 minutes", { checked_in_at: new Date() })])).ok);
  check("a pending booking can be released", (await asUser(u, S, "select release_my_booking($1)", [await put(S, await fresh(cat), "20 minutes", { status: "pending" })])).ok);
  await drop(late);                                   // would be auto-released (a real no-show)
  const strikesBefore = await notes(S, "strike");
  await c.query("select release_no_shows()");
  check("released bookings never become strikes", (await notes(S, "strike")) === strikesBefore &&
    (await c.query("select count(*)::int n from reservations where id = any($1) and no_show", [[soon, started, ng1]])).rows[0].n === 0);

  // ---- grants ----
  const grants = (await c.query(`select p.proname, has_function_privilege('anon', p.oid, 'execute') a, has_function_privilege('authenticated', p.oid, 'execute') au
    from pg_proc p where p.pronamespace = 'public'::regnamespace
     and p.proname in ('active_strikes','strike_status','enforce_strike_limits','notify_strike','clear_strike','clear_user_strikes','release_my_booking','check_strike_limits')`)).rows;
  check("anon can run none of the strike functions", grants.length === 8 && grants.every((g) => !g.a));
  check("signed-in users only get clear_strike / clear_user_strikes / release_my_booking / check_strike_limits",
    grants.filter((g) => g.au).map((g) => g.proname).sort().join() === "check_strike_limits,clear_strike,clear_user_strikes,release_my_booking");
} catch (e) {
  check("no unexpected error", false, e.message);
} finally {
  await u.end(); await stop();
}
console.log(`\n${total - failed}/${total} passed`);
process.exit(failed ? 1 : 0);
