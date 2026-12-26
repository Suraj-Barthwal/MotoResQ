-- Providers, their catalogue and stock, documents, drivers and driver invitations.
create table public.providers (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid unique references public.profiles (id) on delete restrict,
  city_id text not null references public.cities (id),
  kind public.provider_kind not null,
  name text not null check (char_length(name) between 2 and 100),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  address text not null check (char_length(address) between 3 and 300),
  location extensions.geography(Point, 4326) not null,
  service_radius_m integer not null default 10000 check (service_radius_m between 500 and 50000),
  opening_hours jsonb not null default '{}'::jsonb,   -- {} means open all day; else {"mon": [["09:00","21:00"]], ...}
  status public.provider_status not null default 'pending',
  status_reason text,
  reviewed_by uuid references public.profiles (id),
  reviewed_at timestamptz,
  online boolean not null default false,
  auto_assign boolean not null default false,
  commission_bps integer check (commission_bps between 0 and 5000),  -- null: platform default
  payment_account_id text unique,
  payouts_enabled boolean not null default false,
  rating_sum integer not null default 0 check (rating_sum >= 0),
  rating_count integer not null default 0 check (rating_count >= 0),
  offers_received integer not null default 0,
  offers_accepted integer not null default 0,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (owner_id is not null or is_demo),
  check (not is_demo or phone is null),                -- demo listings never carry a phone number
  check (not online or status = 'approved')
);
create index providers_location_gix on public.providers using gist (location) where status = 'approved' and online;
create index providers_status_idx on public.providers (status, created_at);
create trigger providers_touch before update on public.providers
  for each row execute function private.touch_updated_at();

create table public.provider_services (
  provider_id uuid not null references public.providers (id) on delete cascade,
  service_id text not null references public.services (id),
  base_paise bigint check (base_paise >= 0),           -- null: catalogue price
  per_km_paise bigint check (per_km_paise >= 0),
  active boolean not null default true,
  primary key (provider_id, service_id)
);
create index provider_services_service_idx on public.provider_services (service_id) where active;

create table public.provider_items (
  provider_id uuid not null references public.providers (id) on delete cascade,
  item_id text not null references public.service_items (id),
  price_paise bigint check (price_paise >= 0),
  stock numeric(10, 2) not null default 0 check (stock >= 0),
  primary key (provider_id, item_id)
);

create table public.provider_documents (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.providers (id) on delete cascade,
  kind text not null check (kind in ('business_registration', 'gst', 'licence', 'identity', 'insurance', 'other')),
  storage_path text not null unique,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  note text,
  uploaded_at timestamptz not null default now()
);
create index provider_documents_provider_idx on public.provider_documents (provider_id);

create table public.drivers (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.providers (id) on delete restrict,
  user_id uuid unique references public.profiles (id) on delete restrict,
  display_name text not null check (char_length(display_name) between 1 and 80),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  vehicle_kind text not null check (vehicle_kind in ('scooter', 'motorcycle', 'van', 'tow_truck', 'ambulance', 'car')),
  vehicle_label text not null default '',
  plate text check (plate ~ '^[A-Z0-9]{4,12}$'),
  photo_path text,
  online boolean not null default false,
  active boolean not null default true,
  rating_sum integer not null default 0 check (rating_sum >= 0),
  rating_count integer not null default 0 check (rating_count >= 0),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  check (user_id is not null or is_demo),
  check (not is_demo or phone is null),
  check (active or not online)
);
create index drivers_provider_idx on public.drivers (provider_id) where active;

create table public.driver_invites (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.providers (id) on delete cascade,
  email text not null check (email = lower(email) and char_length(email) <= 254),
  token_hash bytea not null unique,                    -- SHA-256; the link itself is never stored
  vehicle_kind text not null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references public.profiles (id),
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index driver_invites_open_idx on public.driver_invites (provider_id, email)
  where accepted_at is null and revoked_at is null;

-- Latest position only. History for a trip is sampled into trip_locations.
create table public.driver_locations (
  driver_id uuid primary key references public.drivers (id) on delete cascade,
  location extensions.geography(Point, 4326) not null,
  heading real check (heading >= 0 and heading < 360),
  speed_mps real check (speed_mps >= 0),
  accuracy_m real check (accuracy_m >= 0),
  recorded_at timestamptz not null,
  received_at timestamptz not null default now()
);
create index driver_locations_gix on public.driver_locations using gist (location);
