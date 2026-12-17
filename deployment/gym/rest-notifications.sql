-- Supabase-only scheduler. Runs only while a rest notification is pending.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;
create schema if not exists gym_private;
revoke all on schema gym_private from public, anon, authenticated;

create or replace function gym_private.ensure_rest_scheduler()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.cancelled or new.delivered_at is not null then return new; end if;
  perform pg_advisory_xact_lock(6120875301941);
  if exists (select 1 from cron.job where jobname='gym-rest-alerts' and command<>'select gym_private.dispatch_rest_alerts()') then
    raise exception 'Existing scheduler name belongs to another task';
  end if;
  if not exists (select 1 from cron.job where jobname='gym-rest-alerts') then
    perform cron.schedule('gym-rest-alerts', '1 second', 'select gym_private.dispatch_rest_alerts()');
  end if;
  return new;
end;
$$;

create or replace function gym_private.dispatch_rest_alerts()
returns void language plpgsql security invoker set search_path = '' as $$
declare
  config public.notification_settings%rowtype;
  ids jsonb;
begin
  if not exists (
    select 1 from public.rest_reminders r
    join public.access_sessions s on s.token_hash=r.session_hash
    join public.workouts w on w.id=r.workout_id
    where not r.cancelled and r.delivered_at is null and r.attempts<4
      and r.rest_until>now()-interval '2 minutes' and s.expires_at>now()
      and w.status='in_progress' and w.deleted_at is null
  ) then
    perform pg_advisory_xact_lock(6120875301941);
    -- A reminder may have committed while this invocation waited for the lock.
    if exists (
      select 1 from public.rest_reminders r
      join public.access_sessions s on s.token_hash=r.session_hash
      join public.workouts w on w.id=r.workout_id
      where not r.cancelled and r.delivered_at is null and r.attempts<4
        and r.rest_until>now()-interval '2 minutes' and s.expires_at>now()
        and w.status='in_progress' and w.deleted_at is null
    ) then return; end if;
    if exists (select 1 from cron.job where jobname='gym-rest-alerts') then
      perform cron.unschedule('gym-rest-alerts');
    end if;
    delete from cron.job_run_details where command='select gym_private.dispatch_rest_alerts()'
      and end_time<now()-interval '7 days';
    return;
  end if;
  select * into config from public.notification_settings where id=1 and ready;
  if not found then return; end if;
  with due as (
    select r.id from public.rest_reminders r
    join public.access_sessions s on s.token_hash=r.session_hash
    join public.workouts w on w.id=r.workout_id
    where not r.cancelled and r.delivered_at is null and r.attempts<4
      and r.rest_until between now()-interval '2 minutes' and now()
      and s.expires_at>now() and w.status='in_progress' and w.deleted_at is null
      and (r.attempted_at is null or r.attempted_at<now()-interval '20 seconds')
    order by r.rest_until limit 10
  ), claimed as (
    update public.rest_reminders r set attempted_at=now(), attempts=r.attempts+1
    from due where r.id=due.id returning r.id
  ) select jsonb_agg(id) into ids from claimed;
  if ids is not null then
    perform net.http_post(
      url := config.edge_url,
      headers := jsonb_build_object('Content-Type','application/json','x-gym-notify-key',config.dispatch_secret),
      body := jsonb_build_object('ids',ids), timeout_milliseconds := 15000
    );
  end if;
end;
$$;

revoke all on function gym_private.ensure_rest_scheduler() from public, anon, authenticated;
revoke all on function gym_private.dispatch_rest_alerts() from public, anon, authenticated;
drop trigger if exists gym_rest_scheduler on public.rest_reminders;
create trigger gym_rest_scheduler after insert or update of rest_until, cancelled on public.rest_reminders
for each row execute function gym_private.ensure_rest_scheduler();
