-- Trips, offers, history, chat, ratings, sharing.
create type public.trip_status as enum (
  'searching', 'offered', 'accepted', 'driver_assigned', 'en_route_to_pickup', 'picked_up',
  'en_route_to_customer', 'arrived', 'in_service', 'transporting', 'completed',
  'cancelled_by_customer', 'cancelled_by_provider', 'no_provider_found');
create type public.offer_status as enum ('pending', 'accepted', 'declined', 'expired', 'withdrawn');

create function private.trip_is_open(s public.trip_status) returns boolean language sql immutable set search_path = '' as $$
  select s not in ('completed', 'cancelled_by_customer', 'cancelled_by_provider', 'no_provider_found')
$$;

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[A-Z0-9]{6}$'),
  customer_id uuid not null references public.profiles (id) on delete restrict,
  city_id text not null references public.cities (id),
  service_id text not null references public.services (id),
  status public.trip_status not null default 'searching',
  provider_id uuid references public.providers (id) on delete restrict,
  driver_id uuid references public.drivers (id) on delete restrict,
  preferred_provider_id uuid references public.providers (id) on delete set null,
  vehicle_id uuid references public.vehicles (id) on delete set null,
  item_id text references public.service_items (id),
  quantity numeric(6, 2) check (quantity > 0),
  location extensions.geography(Point, 4326) not null,
  address text not null default '' check (char_length(address) <= 300),
  destination extensions.geography(Point, 4326),
  destination_name text check (char_length(destination_name) <= 200),
  note text check (char_length(note) <= 500),
  photo_path text,
  proof_photo_path text,
  -- The quote is frozen at booking. A re-match may lower total_paise but never raise it.
  quote jsonb not null,
  total_paise bigint not null check (total_paise >= 0),
  tip_paise bigint not null default 0 check (tip_paise >= 0),
  cancel_fee_paise bigint not null default 0 check (cancel_fee_paise >= 0),
  commission_bps integer not null check (commission_bps between 0 and 5000),
  payment_method text not null check (payment_method in ('card', 'cash', 'none')),
  pin text not null check (pin ~ '^[0-9]{4}$'),
  pin_attempts integer not null default 0 check (pin_attempts between 0 and 10),
  search_radius_m integer not null default 5000,
  search_deadline timestamptz,                          -- timers live here, so a restart loses nothing
  eta_seconds integer check (eta_seconds >= 0),
  eta_distance_m integer check (eta_distance_m >= 0),
  cancel_reason text check (char_length(cancel_reason) <= 300),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 80),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  arrived_at timestamptz,
  ended_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (customer_id, idempotency_key),
  check ((item_id is null) = (quantity is null)),
  check (private.trip_is_open(status) = (ended_at is null)),
  check (status in ('searching', 'offered', 'cancelled_by_customer', 'no_provider_found') or provider_id is not null),
  check (status in ('searching', 'offered', 'accepted', 'cancelled_by_customer', 'cancelled_by_provider', 'no_provider_found')
         or driver_id is not null)
);
-- Backstops for the row locks in the server: one open trip per driver and per customer.
create unique index trips_one_open_per_driver on public.trips (driver_id) where private.trip_is_open(status);
create unique index trips_one_open_per_customer on public.trips (customer_id) where private.trip_is_open(status);
create index trips_customer_idx on public.trips (customer_id, created_at desc);
create index trips_provider_idx on public.trips (provider_id, created_at desc);
create index trips_driver_idx on public.trips (driver_id, created_at desc);
create index trips_open_idx on public.trips (status, search_deadline) where private.trip_is_open(status);
create index trips_location_gix on public.trips using gist (location);
create trigger trips_touch before update on public.trips
  for each row execute function private.touch_updated_at();

create table public.trip_offers (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  provider_id uuid not null references public.providers (id) on delete cascade,
  status public.offer_status not null default 'pending',
  round integer not null check (round > 0),
  payout_paise bigint not null check (payout_paise >= 0),
  eta_seconds integer not null check (eta_seconds >= 0),
  distance_m integer not null check (distance_m >= 0),
  expires_at timestamptz not null,
  responded_at timestamptz,
  created_at timestamptz not null default now(),
  unique (trip_id, provider_id, round)
);
create unique index trip_offers_one_pending on public.trip_offers (trip_id) where status = 'pending';
create index trip_offers_expiry_idx on public.trip_offers (expires_at) where status = 'pending';
create index trip_offers_provider_idx on public.trip_offers (provider_id, created_at desc);

create table public.trip_events (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  from_status public.trip_status,
  to_status public.trip_status not null,
  actor_id uuid references public.profiles (id) on delete set null,
  actor_role text not null check (actor_role in ('customer', 'provider', 'driver', 'admin', 'system')),
  location extensions.geography(Point, 4326),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index trip_events_trip_idx on public.trip_events (trip_id, id);

create table public.trip_locations (
  id bigint generated always as identity primary key,
  trip_id uuid not null references public.trips (id) on delete cascade,
  driver_id uuid not null references public.drivers (id) on delete cascade,
  location extensions.geography(Point, 4326) not null,
  recorded_at timestamptz not null
);
create index trip_locations_trip_idx on public.trip_locations (trip_id, recorded_at);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete restrict,
  body text not null check (char_length(body) between 1 and 1000),
  client_id text not null check (char_length(client_id) between 8 and 80),
  created_at timestamptz not null default now(),
  unique (trip_id, sender_id, client_id)                -- a retried send is stored once
);
create index messages_trip_idx on public.messages (trip_id, created_at);

create table public.ratings (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  rater_id uuid not null references public.profiles (id) on delete restrict,
  subject text not null check (subject in ('provider', 'driver', 'customer')),
  stars smallint not null check (stars between 1 and 5),
  comment text check (char_length(comment) <= 500),
  created_at timestamptz not null default now(),
  unique (trip_id, rater_id, subject)
);

create table public.share_links (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  token_hash bytea not null unique,
  created_by uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index share_links_trip_idx on public.share_links (trip_id);
