-- =========================================================================
--  Alerts: reminder before a booking, staff alerts, email (re-runnable)
--  Run after upgrade-checkout.sql (needs the no-show, staff-booking and
--  strike migrations).
--
--  Added after the informal survey of 25 Dec 2026, where people asked for a
--  reminder before a booking (P05, P09) and an alert for staff when a
--  booking is made or cancelled (P14).
--
--    1. Reminder: one note an hour before EVERY approved booking. Before
--       this, only bookings the no-show model thought risky got one
--       ("Still coming?"). Nobody gets both.
--    2. Staff alerts: the room's managers (or the admins, if it has none)
--       are told when a student books a room that needs no approval, and when
--       a student cancels or gives a booking back. Requests waiting for
--       approval already had an alert.
--    3. Email: the alerts that matter with the app closed are queued here and
--       sent by the site (POST /api/notify/send). Each person can switch
--       their emails off from the bell. Nothing is sent until the site has a
--       mail login (SMTP_USER / SMTP_PASS); the bell works without it.
-- =========================================================================

alter table public.reservations add column if not exists start_reminded_at timestamptz;
alter table public.profiles     add column if not exists email_alerts boolean not null default true;

-- ------------------------------------------- 1. reminder before a booking --
-- Runs every minute. Bookings made less than 90 minutes ahead get none: the
-- student has only just booked.
create or replace function public.remind_booking_start()
returns int
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'Asia/Kuala_Lumpur';
  rec record;
  n int := 0;
begin
  for rec in
    update public.reservations r
       set start_reminded_at = now()
     where r.status = 'approved'
       and r.start_reminded_at is null
       and r.checked_in_at is null
       and r.booking_kind is distinct from 'block'
       and r.start_time >  now() + interval '5 minutes'
       and r.start_time <= now() + interval '60 minutes'
       and r.created_at <= r.start_time - interval '90 minutes'
    returning r.id, r.user_id, r.facility_id, r.start_time
  loop
    -- "Still coming?" has already gone out for this one
    continue when exists (
      select 1 from public.booking_risk br where br.reservation_id = rec.id and br.reminded_at is not null);

    insert into public.notifications (user_id, title, body, type, entity_id)
    select rec.user_id,
           'Your booking starts soon',
           coalesce(f.name, 'Your room') || coalesce(', ' || nullif(e.venue, ''), '') || ' at '
             || to_char(rec.start_time at time zone tz, 'FMHH12:MI am') || '.'
             || case when e.checkin_grace_mins is not null
                     then ' Check in by ' || to_char((rec.start_time + make_interval(mins => e.checkin_grace_mins)) at time zone tz, 'FMHH12:MI am')
                          || ' or the room is given to someone else.'
                     else '' end
             || ' Can''t come? Give it back so others can use it.',
           'booking_reminder', rec.id
      from (select rec.facility_id as id) x
      left join public.facilities f on f.id = x.id
      left join public.effective_facility_rules e on e.facility_id = x.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.remind_booking_start() from public, anon, authenticated;

-- ---------------------------------------------------- 2. alerts for staff --
-- Only for what a student does in the app: auth.uid() is the booker. Seeds,
-- the scheduler, devices and staff's own actions stay quiet.
create or replace function public.notify_staff_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'Asia/Kuala_Lumpur';
  v_title text;
  v_body  text;
  v_type  text;
  v_what  text;
begin
  if auth.uid() is null or auth.uid() is distinct from new.user_id or new.booking_kind is not null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'approved' then return new; end if;      -- pending: notify_new_request() does it
    v_type := 'staff_new_booking';  v_title := 'New booking';
  else
    if new.status is not distinct from old.status or new.status <> 'cancelled'
       or coalesce(new.cancel_reason, 'user') not in ('user', 'released') then
      return new;
    end if;
    v_type := 'staff_cancelled';  v_title := 'Booking cancelled';
  end if;

  select coalesce(f.name, 'A room') || ', ' || to_char(new.start_time at time zone tz, 'Dy FMDD Mon, FMHH12:MI am')
           || ' - ' || to_char(new.end_time at time zone tz, 'FMHH12:MI am')
    into v_what from (select 1) x left join public.facilities f on f.id = new.facility_id;
  v_body := v_what || case when tg_op = 'INSERT'
                           then ', ' || new.participants || case when new.participants = 1 then ' person.' else ' people.' end
                           else '. The room is free again at that time.' end;

  insert into public.notifications (user_id, title, body, type, entity_id)
  select s.id, v_title, v_body, v_type, new.id
    from (
      select fm.manager_id as id from public.facility_managers fm where fm.facility_id = new.facility_id
      union
      select p.id from public.profiles p
       where p.role = 'admin'
         and not exists (select 1 from public.facility_managers fm where fm.facility_id = new.facility_id)
    ) s
   where s.id is distinct from new.user_id;
  return new;
end;
$$;
revoke all on function public.notify_staff_booking() from public, anon, authenticated;

drop trigger if exists trg_notify_staff_booking on public.reservations;
create trigger trg_notify_staff_booking
  after insert or update of status on public.reservations
  for each row execute function public.notify_staff_booking();

-- -------------------------------------------------------------- 3. email --
-- One row per email to send. Holds no address or text: those are read from
-- the profile and the notification when it is sent. No policies on purpose:
-- only the server (service role) can read it.
create table if not exists public.email_outbox (
  id              uuid primary key default gen_random_uuid(),
  notification_id uuid not null unique references public.notifications(id) on delete cascade,
  status          text not null default 'queued'
                  check (status in ('queued', 'sending', 'sent', 'failed', 'expired', 'skipped')),
  attempts        int not null default 0,
  error           text,
  created_at      timestamptz not null default now(),
  claimed_at      timestamptz,
  sent_at         timestamptz
);
create index if not exists email_outbox_open_idx on public.email_outbox (created_at) where status in ('queued', 'sending');
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;

-- Which alerts are worth an email. Left out: "ending soon" (they are in the
-- room) and every new auto-approved booking for staff (bell only, or a busy
-- day would fill the inbox).
create or replace function public.queue_alert_email() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.type in ('booking_reminder', 'noshow_check', 'booking_approved', 'booking_rejected', 'booking_cancelled',
                  'booking_made', 'booking_released', 'strike', 'new_request', 'staff_cancelled')
     and exists (select 1 from public.profiles p
                  where p.id = new.user_id and p.email_alerts
                    and p.email like '%_@_%' and p.email not ilike '%.campus')   -- demo, seed and study accounts
  then
    insert into public.email_outbox (notification_id) values (new.id) on conflict do nothing;
  end if;
  return new;
end;
$$;
revoke all on function public.queue_alert_email() from public, anon, authenticated;

drop trigger if exists trg_queue_alert_email on public.notifications;
create trigger trg_queue_alert_email
  after insert on public.notifications
  for each row execute function public.queue_alert_email();

-- The site takes a few emails at a time. "skip locked" and the claim stop two
-- runs sending the same one. A claim that never came back is retried after 5
-- minutes, 3 tries at most; anything older than 30 minutes is dropped, because
-- a late reminder is worse than none.
create or replace function public.claim_alert_emails(p_limit int default 20)
returns table (id uuid, to_email text, to_name text, title text, body text, kind text)
language plpgsql security definer set search_path = public as $$
begin
  update public.email_outbox o set status = 'expired'
   where o.status in ('queued', 'sending') and o.created_at < now() - interval '30 minutes';

  -- switched off since, or a reminder for a booking that is gone
  update public.email_outbox o set status = 'skipped'
    from public.notifications nt
    join public.profiles p on p.id = nt.user_id
    left join public.reservations r on r.id = nt.entity_id
   where o.notification_id = nt.id and o.status = 'queued'
     and (not p.email_alerts
          or (nt.type in ('booking_reminder', 'noshow_check') and r.status is distinct from 'approved'));

  return query
  with picked as (
    select o.id from public.email_outbox o
     where o.attempts < 3
       and (o.status = 'queued' or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes'))
     order by o.created_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
       for update skip locked
  ), taken as (
    update public.email_outbox o
       set status = 'sending', claimed_at = now(), attempts = o.attempts + 1
      from picked where o.id = picked.id
    returning o.id, o.notification_id
  )
  select t.id, p.email, p.full_name, nt.title, nt.body, nt.type
    from taken t
    join public.notifications nt on nt.id = t.notification_id
    join public.profiles p on p.id = nt.user_id;
end;
$$;
revoke all on function public.claim_alert_emails(int) from public, anon, authenticated;
grant execute on function public.claim_alert_emails(int) to service_role;

create or replace function public.finish_alert_email(p_id uuid, p_error text default null)
returns void
language sql security definer set search_path = public as $$
  update public.email_outbox o
     set status  = case when p_error is null then 'sent' when o.attempts >= 3 then 'failed' else 'queued' end,
         sent_at = case when p_error is null then now() end,
         error   = left(p_error, 300)
   where o.id = p_id and o.status = 'sending';
$$;
revoke all on function public.finish_alert_email(uuid, text) from public, anon, authenticated;
grant execute on function public.finish_alert_email(uuid, text) to service_role;

-- Every minute: if emails are waiting, ask the site to send them. The call
-- carries no secret and no data; the site only sends what is in the queue.
create or replace function public.ping_alert_emails()
returns boolean
language plpgsql security definer set search_path = public as $$
declare
  site constant text := 'https://smart-campus-reservation.vercel.app';   -- change here if the site moves
begin
  delete from public.email_outbox where created_at < now() - interval '30 days';
  if not exists (select 1 from public.email_outbox o
                  where o.created_at >= now() - interval '30 minutes' and o.attempts < 3
                    and (o.status = 'queued' or (o.status = 'sending' and o.claimed_at < now() - interval '5 minutes'))) then
    return false;
  end if;
  perform net.http_post(url := site || '/api/notify/send', body := '{}'::jsonb, timeout_milliseconds := 25000);
  return true;
end;
$$;
revoke all on function public.ping_alert_emails() from public, anon, authenticated;

-- --------------------------------------------------------------- schedule --
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$
declare j text;
begin
  foreach j in array array['remind-booking-start', 'ping-alert-emails'] loop
    if exists (select 1 from cron.job where jobname = j) then perform cron.unschedule(j); end if;
  end loop;
  perform cron.schedule('remind-booking-start', '* * * * *', 'select public.remind_booking_start()');
  perform cron.schedule('ping-alert-emails',    '* * * * *', 'select public.ping_alert_emails()');
end $$;

-- Check:  select jobname, schedule, active from cron.job order by 1;
--         select status, count(*) from public.email_outbox group by 1;
