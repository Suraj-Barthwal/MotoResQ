-- Opening hours that count, reviewed documents, problems people report, and commission on cash jobs.
alter table public.cities add column timezone text not null default 'Asia/Kolkata';

-- Hours are local. {} means always open; a day that is missing is closed; a range that ends at or before its start runs past midnight.
create function private.open_at(hours jsonb, moment timestamp) returns boolean language sql stable set search_path = '' as $$
  select hours = '{}'::jsonb
    or exists (select 1 from jsonb_array_elements(coalesce(hours -> to_char(moment, 'dy'), '[]'::jsonb)) r
      where moment::time >= (r ->> 0)::time and (r ->> 1 <= r ->> 0 or moment::time < (r ->> 1)::time))
    or exists (select 1 from jsonb_array_elements(coalesce(hours -> to_char(moment - interval '1 day', 'dy'), '[]'::jsonb)) r
      where r ->> 1 <= r ->> 0 and moment::time < (r ->> 1)::time)
$$;
create function private.open_now(p public.providers) returns boolean language sql stable set search_path = '' as $$
  select private.open_at(p.opening_hours, now() at time zone (select c.timezone from public.cities c where c.id = p.city_id))
$$;
revoke all on function private.open_at(jsonb, timestamp), private.open_now(public.providers) from public;

alter table public.provider_documents
  add column reviewed_by uuid references public.profiles (id) on delete set null,
  add column reviewed_at timestamptz,
  add constraint provider_documents_note_length check (char_length(note) <= 300);

-- Something went wrong on a trip: the customer or the provider says what, and an admin answers.
create table public.trip_reports (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete restrict,
  opened_by uuid not null references public.profiles (id) on delete restrict,
  role text not null check (role in ('customer', 'provider')),
  reason text not null check (reason in ('price', 'quality', 'behaviour', 'no_show', 'damage', 'payment', 'other')),
  body text not null check (char_length(body) between 3 and 1000),
  status text not null default 'open' check (status in ('open', 'resolved')),
  answer text check (char_length(answer) between 3 and 1000),
  resolved_by uuid references public.profiles (id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  check ((status = 'resolved') = (answer is not null and resolved_at is not null))
);
alter table public.trip_reports enable row level security;
revoke all on public.trip_reports from anon, authenticated;
create unique index trip_reports_one_open on public.trip_reports (trip_id, role) where status = 'open';
create index trip_reports_trip_idx on public.trip_reports (trip_id);
create index trip_reports_open_idx on public.trip_reports (created_at) where status = 'open';

create index trips_created_idx on public.trips (created_at desc, id desc);
create index trip_offers_trip_idx on public.trip_offers (trip_id);
