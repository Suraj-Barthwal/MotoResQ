-- Offers carry their own price, trips keep the current price beside the frozen quote, and provider capacity.
alter table public.trip_offers
  add column total_paise bigint not null default 0 check (total_paise >= 0),
  add column quote jsonb not null default '{}'::jsonb;
-- quote: what the customer agreed to. price: the lines behind total_paise now, lower if a cheaper provider took over.
alter table public.trips add column price jsonb not null default '{}'::jsonb;

insert into public.platform_settings (key, value) values
  ('search_seconds', '300'),          -- stop looking after this long
  ('cancel_fee_paise', '5000'),       -- once a driver has set off; card payments only
  ('cancel_grace_seconds', '120')     -- free for this long after the driver sets off
on conflict (key) do nothing;

create function private.setting(k text) returns jsonb language sql stable set search_path = '' as $$
  select value from public.platform_settings where key = k
$$;

-- Drivers who could start this service now: online, heard from recently, right vehicle, no open trip.
create function private.free_drivers(p uuid, service text) returns setof public.drivers language sql stable set search_path = '' as $$
  select d.* from public.drivers d join public.driver_locations l on l.driver_id = d.id
  where d.provider_id = p and d.active and d.online
    and (d.is_demo or l.received_at > now() - interval '2 minutes')
    and (service <> 'tow' or d.vehicle_kind = 'tow_truck')
    and not exists (select 1 from public.trips t where t.driver_id = d.id and private.trip_is_open(t.status))
$$;

-- Offers waiting for an answer and accepted trips without a driver each hold one driver back,
-- so a provider is never offered more work than it has people for.
create function private.spare_drivers(p uuid, service text) returns bigint language sql stable set search_path = '' as $$
  select (select count(*) from private.free_drivers(p, service))
       - (select count(*) from public.trip_offers where provider_id = p and status = 'pending')
       - (select count(*) from public.trips where provider_id = p and status = 'accepted')
$$;
revoke all on function private.setting(text), private.free_drivers(uuid, text), private.spare_drivers(uuid, text) from public;
create index trips_provider_open_idx on public.trips (provider_id) where private.trip_is_open(status);
