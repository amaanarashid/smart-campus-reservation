-- =========================================================================
--  Missed-booking strikes (re-runnable)
--  Run after upgrade-staff-bookings.sql.
--
--  "Cancelling is free, not turning up costs you."
--
--   * A strike = one of your bookings marked no-show (by auto-release or by
--     a manager) in the last 30 days. Strikes expire on their own.
--   * 2 strikes: a warning (notification + banner on the student page).
--   * 3 strikes: until the third-newest strike expires, you can only book
--     up to 2 days ahead and hold 1 upcoming booking at a time. Nobody is
--     banned. Walk-in bookings made by staff at the desk are not limited.
--   * Admins, and the managers of that room, can remove a strike (it was a
--     mistake, or there was a good reason). The no-show itself stays
--     recorded, so the no-show model and the statistics stay truthful.
--   * "Can't make it": the booker can release their own booking up to the
--     check-in deadline (start + grace, or start + 15 min when the room has
--     no grace), even inside the cancellation-notice window. That is never a
--     strike. Recorded as cancel_reason 'released' when it was late.
--   * The no-show MODEL never gives strikes. Only recorded no-shows do.
--
--  The same numbers are in src/lib/strikes.ts; change both together.
--  Checked by scripts/eval/strikes-db.mjs (throwaway Postgres 17).
-- =========================================================================

-- ------------------------------------------------------------ columns ----
alter table public.reservations
  add column if not exists strike_cleared_at timestamptz,
  add column if not exists strike_cleared_by uuid;   -- no FK: keeps profiles(...) joins unambiguous

-- cancel_reason gains 'released' (a late "can't make it")
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.reservations'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) ilike '%cancel_reason%'
  loop
    execute format('alter table public.reservations drop constraint %I', c.conname);
  end loop;
  alter table public.reservations add constraint reservations_cancel_reason_check
    check (cancel_reason is null or cancel_reason in ('user', 'no_checkin', 'early_leave', 'admin', 'staff', 'released', 'checked_out'));   -- every reason, so re-running this never refuses newer rows
end $$;

create index if not exists reservations_strikes_idx
  on public.reservations (user_id, start_time desc) where no_show;

-- ---------------------------------------------------------- the rules ----
-- One place for the numbers (mirrored in src/lib/strikes.ts).
create or replace function public.strike_rules(
  out window_days int, out warn_at int, out limit_at int,
  out limited_advance_days int, out limited_max_upcoming int)
language sql immutable as $$ select 30, 2, 3, 2, 1 $$;

-- A person's live strikes, newest first.
create or replace function public.active_strikes(p_user uuid)
returns table (reservation_id uuid, facility_id uuid, start_time timestamptz, expires_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, r.facility_id, r.start_time,
         r.start_time + make_interval(days => (public.strike_rules()).window_days)
    from public.reservations r
   where r.user_id = p_user
     and r.no_show
     and r.strike_cleared_at is null
     and r.booking_kind is distinct from 'block'
     and r.start_time <= now()
     and r.start_time > now() - make_interval(days => (public.strike_rules()).window_days)
   order by r.start_time desc
$$;
revoke all on function public.active_strikes(uuid) from public, anon, authenticated;

-- Count + until when the limits apply (null = not limited).
create or replace function public.strike_status(p_user uuid,
  out strikes int, out limited_until timestamptz)
language plpgsql stable security definer set search_path = public as $$
declare lim int := (public.strike_rules()).limit_at;
begin
  select count(*)::int into strikes from public.active_strikes(p_user);
  limited_until := null;
  if strikes >= lim then
    -- limited until the strike that keeps the count at the limit expires
    select s.expires_at into limited_until
      from public.active_strikes(p_user) s offset lim - 1 limit 1;
  end if;
end;
$$;
revoke all on function public.strike_status(uuid) from public, anon, authenticated;

-- ------------------------------------------ the check at booking time ----
-- Called from the trigger below for a signed-in user's INSERT. SECURITY
-- DEFINER so it can count the person's bookings; refuses to look at anyone
-- else's (same pattern as check_access_and_limits()).
create or replace function public.check_strike_limits(p_user uuid, p_start timestamptz)
returns void
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'Asia/Kuala_Lumpur';
  sr record;
  st record;
  n int;
  until_txt text;
begin
  if auth.uid() is not null and p_user is distinct from auth.uid() and not public.is_admin() then
    raise exception 'That is not your booking.' using errcode = '42501';
  end if;
  select * into sr from public.strike_rules();
  select * into st from public.strike_status(p_user);
  if st.limited_until is null then return; end if;

  -- one person's bookings one at a time (same lock as the fair-use limits)
  perform pg_advisory_xact_lock(hashtextextended('booking-limit:' || p_user::text, 0));
  until_txt := to_char(st.limited_until at time zone tz, 'FMDD Mon');

  if p_start > now() + make_interval(days => sr.limited_advance_days) then
    raise exception 'You missed % bookings in the last % days, so until % you can only book up to % days ahead.',
      st.strikes, sr.window_days, until_txt, sr.limited_advance_days using errcode = '23514';
  end if;

  select count(*) into n from public.reservations r
   where r.user_id = p_user and r.status in ('pending', 'approved') and r.end_time > now()
     and r.booking_kind is distinct from 'block';
  if n >= sr.limited_max_upcoming then
    raise exception 'You missed % bookings in the last % days, so until % you can hold only % upcoming booking at a time.',
      st.strikes, sr.window_days, until_txt, sr.limited_max_upcoming using errcode = '23514';
  end if;
end;
$$;
revoke all on function public.check_strike_limits(uuid, timestamptz) from public, anon;
grant execute on function public.check_strike_limits(uuid, timestamptz) to authenticated;

-- SECURITY INVOKER on purpose: current_user tells a signed-in request
-- (limited) from trusted code such as staff_create_booking() (not limited).
-- Named so it runs after trg_booking_rules (triggers fire in name order).
create or replace function public.enforce_strike_limits() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  new.strike_cleared_at := null;
  new.strike_cleared_by := null;
  if public.is_admin() then
    return new;
  end if;
  perform public.check_strike_limits(new.user_id, new.start_time);
  return new;
end;
$$;
revoke all on function public.enforce_strike_limits() from public, anon, authenticated;
drop trigger if exists trg_strike_limits on public.reservations;
create trigger trg_strike_limits
  before insert on public.reservations
  for each row execute function public.enforce_strike_limits();

-- --------------------------------------- tell the student about it ----
create or replace function public.notify_strike() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'Asia/Kuala_Lumpur';
  sr record;
  st record;
  fname text;
  what text;
begin
  if not new.no_show or old.no_show or new.booking_kind is not distinct from 'block' then
    return new;
  end if;
  select * into sr from public.strike_rules();
  select * into st from public.strike_status(new.user_id);
  if st.strikes = 0 then return new; end if;   -- e.g. an old booking outside the window
  select name into fname from public.facilities where id = new.facility_id;
  what := coalesce(fname, 'a booking') || ' at '
          || to_char(new.start_time at time zone tz, 'FMDD Mon, FMHH12:MI am');

  insert into public.notifications (user_id, title, body, type, entity_id)
  values (
    new.user_id,
    case when st.limited_until is not null then 'Booking limits are on'
         else 'Missed booking (' || st.strikes || ' of ' || sr.limit_at || ')' end,
    'You did not turn up for ' || what || '. '
      || case
           when st.limited_until is not null then
             'That is ' || st.strikes || ' missed bookings in ' || sr.window_days || ' days, so until '
             || to_char(st.limited_until at time zone tz, 'FMDD Mon')
             || ' you can only book up to ' || sr.limited_advance_days || ' days ahead and hold '
             || sr.limited_max_upcoming || ' booking at a time.'
           when st.strikes >= sr.warn_at then
             'One more missed booking in the next few weeks and your booking will be limited for a while.'
           else
             'Missed bookings count for ' || sr.window_days || ' days. If you cannot come, cancel or tap "Can''t make it" instead.'
         end
      || ' Think this is wrong? Ask the facility team to remove it.',
    'strike',
    new.id
  );
  return new;
end;
$$;
revoke all on function public.notify_strike() from public, anon, authenticated;
drop trigger if exists trg_notify_strike on public.reservations;
create trigger trg_notify_strike
  after update of no_show on public.reservations
  for each row execute function public.notify_strike();

-- ------------------------------------------------ removing a strike ----
-- Admins, or a manager of that room. Keeps no_show = true (it still happened);
-- it just stops counting against the student.
create or replace function public.clear_strike(p_reservation uuid)
returns void
language plpgsql security definer set search_path = public as $$
declare r public.reservations%rowtype;
begin
  select * into r from public.reservations where id = p_reservation for update;
  if not found then
    raise exception 'Booking not found.' using errcode = 'P0002';
  end if;
  if not (public.is_admin() or exists (
            select 1 from public.facility_managers fm
             where fm.facility_id = r.facility_id and fm.manager_id = auth.uid())) then
    raise exception 'Only an admin or this room''s manager can remove a strike.' using errcode = '42501';
  end if;
  if not r.no_show then
    raise exception 'This booking is not a no-show.' using errcode = '23514';
  end if;
  if r.strike_cleared_at is not null then
    return;                                         -- already removed
  end if;
  update public.reservations
     set strike_cleared_at = now(), strike_cleared_by = auth.uid()
   where id = p_reservation;
  insert into public.notifications (user_id, title, body, type, entity_id)
  values (r.user_id, 'Missed booking removed',
    'The facility team removed the missed booking for '
      || coalesce((select name from public.facilities where id = r.facility_id), 'your booking')
      || ' on ' || to_char(r.start_time at time zone 'Asia/Kuala_Lumpur', 'FMDD Mon')
      || '. It no longer counts against you.',
    'strike_cleared', r.id);
end;
$$;
revoke all on function public.clear_strike(uuid) from public, anon;
grant execute on function public.clear_strike(uuid) to authenticated;

-- Admin only: remove all of one person's live strikes. Returns how many.
create or replace function public.clear_user_strikes(p_user uuid)
returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can do this.' using errcode = '42501';
  end if;
  update public.reservations r
     set strike_cleared_at = now(), strike_cleared_by = auth.uid()
   where r.id in (select s.reservation_id from public.active_strikes(p_user) s);
  get diagnostics n = row_count;
  if n > 0 then
    insert into public.notifications (user_id, title, body, type)
    values (p_user, 'Missed bookings removed',
      'An administrator removed your ' || n || ' missed booking' || case when n = 1 then '' else 's' end
        || '. Any booking limits are lifted.', 'strike_cleared');
  end if;
  return n;
end;
$$;
revoke all on function public.clear_user_strikes(uuid) from public, anon;
grant execute on function public.clear_user_strikes(uuid) to authenticated;

-- ---------------------------------------------------- "Can't make it" ----
-- The booker gives their booking back, up to the check-in deadline, even
-- when it is too late for a normal cancel. Never a strike: the room comes
-- back to everyone else, which is the whole point.
create or replace function public.release_my_booking(p_reservation uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  r public.reservations%rowtype;
  e record;
  deadline timestamptz;
  why text;
begin
  select * into r from public.reservations where id = p_reservation for update;
  if not found or r.user_id is distinct from auth.uid() then
    raise exception 'That is not your booking.' using errcode = '42501';
  end if;
  if r.status not in ('pending', 'approved') then
    raise exception 'This booking is already %.', r.status using errcode = '23514';
  end if;
  if r.checked_in_at is not null then
    raise exception 'You have already checked in.' using errcode = '23514';
  end if;
  if r.no_show then
    raise exception 'This booking is already marked as a no-show.' using errcode = '23514';
  end if;
  select * into e from public.effective_facility_rules where facility_id = r.facility_id;
  deadline := r.start_time + make_interval(mins => coalesce(e.checkin_grace_mins, 15));
  if now() >= deadline then
    raise exception 'Too late to release this booking.' using errcode = '23514';
  end if;
  why := case when r.start_time - now() >= make_interval(hours => coalesce(e.cancellation_hours, 0))
              then 'user' else 'released' end;
  update public.reservations
     set status = 'cancelled', cancel_reason = why, released_at = now()
   where id = p_reservation;
  return why;
end;
$$;
revoke all on function public.release_my_booking(uuid) from public, anon;
grant execute on function public.release_my_booking(uuid) to authenticated;

-- Check:  select * from public.strike_status('<user id>');
--         select * from public.active_strikes('<user id>');
