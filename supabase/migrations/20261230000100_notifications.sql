-- Sending notifications to phones and receipts by email. Both queues live here, so a restart loses nothing.
alter table public.notifications
  add column push_at timestamptz,                         -- when to try next; null: nothing left to send
  add column push_tries integer not null default 0;
create index notifications_push_idx on public.notifications (push_at) where push_at is not null;
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;
-- Said once, however often the check runs.
create unique index notifications_due_once on public.notifications (trip_id) where kind = 'payment_due';
create unique index notifications_near_once on public.notifications (trip_id, (data ->> 'driver_id')) where kind = 'nearly_there';

create table public.emails (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  trip_id uuid references public.trips (id) on delete cascade,
  kind text not null check (kind in ('receipt')),
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  tries integer not null default 0,
  next_try_at timestamptz not null default now(),
  error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (trip_id, kind)
);
create index emails_due_idx on public.emails (next_try_at) where status = 'pending';
create index emails_user_idx on public.emails (user_id);
create index trips_ended_idx on public.trips (ended_at) where ended_at is not null;
alter table public.emails enable row level security;
revoke all on public.emails from anon, authenticated;
