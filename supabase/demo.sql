-- Turns a NEW, separate Supabase project into the public demo. Never run this in the real project.
-- Run after the migrations and seed.sql. The demo server starts only on a database with this mark, and a production server never does.
do $$ begin
  if exists (select 1 from public.providers where not is_demo) or exists (select 1 from public.profiles where role <> 'customer') then
    raise exception 'This project has real providers, drivers or admins. The demo needs a project of its own.';
  end if;
end $$;

create table private.demo_site (marked_at timestamptz not null default now());
insert into private.demo_site default values;
revoke all on private.demo_site from public, anon, authenticated;

-- Erases every visitor and everything they did, and puts the demo providers back as they were.
create function private.demo_reset() returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from private.demo_site) or exists (select 1 from public.providers where not is_demo) then
    raise exception 'Not a demo database';
  end if;
  -- Offers, events, positions, messages, ratings, payments, reports, notifications and emails go with their trips.
  truncate public.trips cascade;
  truncate public.stripe_events, public.audit_logs, public.push_subscriptions;
  delete from auth.users;
  update public.providers set online = true, rating_sum = 0, rating_count = 0, offers_received = 0, offers_accepted = 0;
  update public.drivers set online = true, rating_sum = 0, rating_count = 0;
  update public.provider_items set stock = 500;
  update public.driver_locations l set location = p.location, received_at = now(), recorded_at = now()
    from public.drivers d join public.providers p on p.id = d.provider_id where d.id = l.driver_id;
end $$;
revoke all on function private.demo_reset() from public, anon, authenticated;
