-- Payments, refunds, payouts, webhook ledger, notifications and the audit log. All money is INR paise.
create table public.payments (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete restrict,
  purpose text not null check (purpose in ('trip', 'tip', 'cancellation_fee')),
  gateway text not null check (gateway in ('stripe', 'razorpay', 'cash')),
  gateway_payment_id text,
  status text not null check (status in ('created', 'requires_action', 'authorised', 'captured', 'released', 'failed',
                                         'expired', 'partially_refunded', 'refunded', 'disputed')),
  currency text not null default 'INR' check (currency = 'INR'),
  amount_paise bigint not null check (amount_paise >= 0),
  captured_paise bigint not null default 0 check (captured_paise >= 0 and captured_paise <= amount_paise),
  refunded_paise bigint not null default 0 check (refunded_paise >= 0 and refunded_paise <= captured_paise),
  commission_paise bigint not null default 0 check (commission_paise >= 0 and commission_paise <= amount_paise),
  failure_code text,
  failure_message text,
  authorised_until timestamptz,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (gateway, gateway_payment_id)
);
create index payments_trip_idx on public.payments (trip_id);
create unique index payments_one_live_per_purpose on public.payments (trip_id, purpose)
  where status not in ('failed', 'released', 'expired');
create trigger payments_touch before update on public.payments
  for each row execute function private.touch_updated_at();

create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.payments (id) on delete restrict,
  gateway_refund_id text unique,
  amount_paise bigint not null check (amount_paise > 0),
  reason text not null check (char_length(reason) between 3 and 300),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  requested_by uuid references public.profiles (id) on delete set null,
  idempotency_key text not null unique,
  created_at timestamptz not null default now()
);
create index refunds_payment_idx on public.refunds (payment_id);

create table public.payouts (
  id uuid primary key default gen_random_uuid(),
  provider_id uuid not null references public.providers (id) on delete restrict,
  gateway_payout_id text not null unique,
  amount_paise bigint not null,
  status text not null check (status in ('pending', 'in_transit', 'paid', 'failed', 'cancelled')),
  arrival_date date,
  created_at timestamptz not null default now()
);
create index payouts_provider_idx on public.payouts (provider_id, created_at desc);

create table public.stripe_events (
  id text primary key,                                  -- evt_...; a duplicate delivery conflicts here
  type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text
);
create index stripe_events_unprocessed_idx on public.stripe_events (received_at) where processed_at is null;

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  trip_id uuid references public.trips (id) on delete cascade,
  kind text not null,
  data jsonb not null default '{}'::jsonb,              -- values only; the client owns the wording and language
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);

create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid references public.profiles (id) on delete set null,
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}'::jsonb,
  request_id text,
  created_at timestamptz not null default now()
);
create index audit_logs_entity_idx on public.audit_logs (entity, entity_id, id desc);
create function private.refuse_change() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception '% is append-only', tg_table_name;
end $$;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function private.refuse_change();
