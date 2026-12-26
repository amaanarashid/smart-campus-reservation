-- =========================================================================
--  Check out early (re-runnable)
--  Run after upgrade-strikes.sql.
--
--  A student who checked in and is done before the booking ends can check
--  out from the app. The booking stays approved (it was used) and simply
--  ends now, on the next whole minute, so the rest of the slot is free for
--  others straight away - the same as the device's early release when the
--  room has been empty, but asked for by the student.
--
--    cancel_reason = 'checked_out'   (the device's empty-room release stays 'early_leave')
--    released_at   = when they checked out
--
--  Never a strike, never touches no_show. The room device sees the booking
--  end on its next status poll (lights / AC off when the room empties).
-- =========================================================================

-- one more reason a booking ended or was cancelled
do $$ begin
  alter table public.reservations drop constraint if exists reservations_cancel_reason_check;
  alter table public.reservations add constraint reservations_cancel_reason_check
    check (cancel_reason is null or cancel_reason in
      ('user', 'no_checkin', 'early_leave', 'admin', 'staff', 'released', 'checked_out'));
end $$;

-- The booker ends their own running, checked-in booking now. Returns the new
-- end time and how many minutes were given back.
-- SECURITY DEFINER: the booking-rules trigger lets a student only cancel or
-- check in by a direct update; this is the one other change they may make.
create or replace function public.check_out_my_booking(p_reservation uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.reservations%rowtype;
  v_end timestamptz;
begin
  select * into r from public.reservations where id = p_reservation for update;
  if not found or r.user_id is distinct from auth.uid() then
    raise exception 'That is not your booking.' using errcode = '42501';
  end if;
  if r.status <> 'approved' then
    raise exception 'Only an approved booking can be checked out.' using errcode = '23514';
  end if;
  if r.cancel_reason = 'checked_out' then
    raise exception 'You have already checked out.' using errcode = '23514';
  end if;
  if r.checked_in_at is null then
    raise exception 'You have not checked in, so there is nothing to check out of. Use "Can''t make it" instead.' using errcode = '23514';
  end if;
  if now() < r.start_time or now() >= r.end_time then
    raise exception 'This booking is not running now.' using errcode = '23514';
  end if;
  -- the next whole minute, and never before the start (a booking must last a moment)
  v_end := greatest(date_trunc('minute', now()) + interval '1 minute', r.start_time + interval '1 minute');
  if v_end >= r.end_time then
    raise exception 'Your booking ends within a minute anyway.' using errcode = '23514';
  end if;
  update public.reservations
     set end_time = v_end, cancel_reason = 'checked_out', released_at = now()
   where id = p_reservation;
  return jsonb_build_object('end_time', v_end,
                            'freed_mins', floor(extract(epoch from (r.end_time - v_end)) / 60)::int);
end;
$$;
revoke all on function public.check_out_my_booking(uuid) from public, anon;
grant execute on function public.check_out_my_booking(uuid) to authenticated;

-- Check:  select public.check_out_my_booking('<reservation id>');   -- as the booker
