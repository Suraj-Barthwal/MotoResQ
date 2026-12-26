-- Extensions, private helpers, people and the service catalogue.
-- The browser never touches these tables: every table has RLS on, no policies, and no grants to
-- anon/authenticated. The C++ server is the only reader and writer (see docs/architecture.md).
create schema if not exists extensions;
create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;

create schema if not exists private;
revoke all on schema private from public;

create type public.user_role as enum ('customer', 'provider', 'driver', 'admin');
create type public.provider_kind as enum ('petrol_pump', 'garage', 'tow_company', 'hospital', 'other');
create type public.provider_status as enum ('pending', 'approved', 'rejected', 'suspended');

create function private.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create table public.cities (
  id text primary key check (id ~ '^[a-z][a-z0-9_-]{1,40}$'),
  name text not null,
  bounds extensions.geography(Polygon, 4326) not null,
  graph_file text not null,
  active boolean not null default true
);

create table public.platform_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role public.user_role not null default 'customer',
  full_name text not null default '' check (char_length(full_name) <= 80),
  phone text check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  photo_path text,
  locale text not null default 'en' check (locale in ('en', 'hi')),
  stripe_customer_id text unique,
  suspended_at timestamptz,
  suspended_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_role_idx on public.profiles (role);
create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();

-- Every new account is a customer. Sign-up metadata is user-controlled, so only the name is read from it.
create function private.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 80));
  return new;
end $$;
revoke all on function private.handle_new_user() from public;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- Run once in the SQL editor to create the first admin. Later admins are made by an admin in the app.
create function private.grant_first_admin(admin_email text) returns text
language plpgsql security definer set search_path = '' as $$
declare uid uuid;
begin
  lock table public.profiles in share row exclusive mode;
  if exists (select 1 from public.profiles where role = 'admin') then
    raise exception 'An admin already exists. Ask them to promote you in the app.';
  end if;
  select id into uid from auth.users where lower(email) = lower(admin_email) and email_confirmed_at is not null;
  if uid is null then
    raise exception 'No confirmed account for %. Sign up and confirm the email first.', admin_email;
  end if;
  update public.profiles set role = 'admin' where id = uid;
  insert into public.audit_logs (actor_id, action, entity, entity_id) values (null, 'admin.first_granted', 'profile', uid::text);
  return 'Admin granted to ' || admin_email;
end $$;
revoke all on function private.grant_first_admin(text) from public;

create table public.vehicles (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('car', 'motorcycle', 'scooter', 'auto', 'van', 'truck', 'other')),
  label text not null check (char_length(label) between 1 and 60),
  plate text check (plate ~ '^[A-Z0-9]{4,12}$'),
  fuel text check (fuel in ('petrol', 'diesel', 'cng', 'electric')),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index vehicles_owner_idx on public.vehicles (owner_id) where archived_at is null;

create table public.services (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{1,40}$'),
  category text not null check (category in ('roadside', 'emergency')),
  need text not null,           -- what the customer would say: "Out of fuel"
  name text not null,
  description text not null,
  helpline text check (helpline ~ '^[0-9]{3,5}$'),
  needs_pickup boolean not null default false,
  transports_to text check (transports_to in ('garage', 'provider')),
  base_paise bigint not null default 0 check (base_paise >= 0),
  per_km_paise bigint not null default 0 check (per_km_paise >= 0),
  work_seconds integer not null check (work_seconds between 0 and 86400),
  active boolean not null default true,
  sort_order integer not null default 0,
  updated_at timestamptz not null default now(),
  -- Emergencies are always free and always show a helpline.
  check (category <> 'emergency' or (base_paise = 0 and per_km_paise = 0 and helpline is not null))
);
create trigger services_touch before update on public.services
  for each row execute function private.touch_updated_at();

create table public.service_items (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{1,40}$'),
  service_id text not null references public.services (id) on delete cascade,
  name text not null,
  unit text not null,
  default_price_paise bigint not null check (default_price_paise >= 0),
  max_quantity numeric(6, 2) not null check (max_quantity > 0),
  active boolean not null default true
);
create index service_items_service_idx on public.service_items (service_id);
