-- Live tracking, ratings of customers, and personal channels only.

-- The latest progress of a running trip, replaced as the driver moves. Everything here can be worked out again.
create table public.trip_live (
  trip_id uuid primary key references public.trips (id) on delete cascade,
  driver_id uuid not null references public.drivers (id) on delete cascade,
  leg text not null check (leg in ('pickup', 'customer', 'destination')),
  leg_seconds integer not null check (leg_seconds >= 0),      -- to the next stop
  leg_m integer not null check (leg_m >= 0),
  eta_seconds integer not null check (eta_seconds >= 0),      -- to the customer, or to the destination of a tow
  distance_m integer not null check (distance_m >= 0),
  route text not null,                                        -- to the next stop, encoded polyline
  route_after text not null default '',                       -- from the pickup on to the customer
  route_version integer not null default 1,                   -- goes up when the line on the map has to change
  updated_at timestamptz not null default now()
);
alter table public.trip_live enable row level security;

alter table public.profiles
  add column rating_sum integer not null default 0 check (rating_sum >= 0),
  add column rating_count integer not null default 0 check (rating_count >= 0);

-- A channel per trip would keep sending to someone who has left the trip, because Realtime checks permission
-- when a person joins and not for each message. So there are only personal channels, and the server addresses
-- each update to the people on the trip at that moment.
create or replace function private.can_listen(topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  kind text := split_part(topic, ':', 1);
  ref text := split_part(topic, ':', 2);
begin
  if uid is null or exists (select 1 from public.profiles where id = uid and suspended_at is not null) then
    return false;
  end if;
  if topic = 'admin:ops' then
    return exists (select 1 from public.profiles where id = uid and role = 'admin');
  end if;
  if ref !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' or topic <> kind || ':' || ref then
    return false;
  end if;
  return case kind
    when 'user' then ref::uuid = uid
    when 'provider' then exists (select 1 from public.providers p where p.id = ref::uuid and p.owner_id = uid)
    else false
  end;
end $$;
