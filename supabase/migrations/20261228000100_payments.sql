-- Card payments: work the server still owes the gateway, what each provider is due, and how a trip's payment stands.
alter table public.trips drop constraint trips_payment_method_check;
alter table public.trips add constraint trips_payment_method_check check (payment_method in ('card', 'online', 'cash', 'none'));
alter table public.trips add column funded_at timestamptz;     -- card trips are offered to nobody before the card is held

alter table public.payments
  add column capture_later boolean not null default false,    -- true: a hold; false: charged as soon as it is confirmed
  add column charge_id text,
  add column destination_account text,                        -- the provider's account at the gateway; null: the platform holds their share
  add column provider_paise bigint not null default 0 check (provider_paise >= 0),
  add column commission_refunded_paise bigint not null default 0 check (commission_refunded_paise >= 0),
  add column method_label text,
  -- Decided together with the trip and carried out by a timer, so a crash in between loses nothing.
  add column todo text check (todo in ('capture', 'release')),
  add column todo_paise bigint,
  add column todo_at timestamptz,
  add column tries integer not null default 0,
  add column dispute_status text,
  add column settled_at timestamptz,                          -- the held share was paid to the provider outside the gateway
  add column settled_by uuid references public.profiles (id) on delete set null,
  add column settle_reference text check (char_length(settle_reference) between 3 and 200);
create index payments_todo_idx on public.payments (todo_at) where todo is not null;

alter table public.refunds add column error text, add column tries integer not null default 0, add column next_try_at timestamptz not null default now();
create index refunds_unsent_idx on public.refunds (next_try_at) where status = 'pending' and gateway_refund_id is null;
alter table public.stripe_events add column tries integer not null default 0, add column next_try_at timestamptz not null default now();

insert into public.platform_settings (key, value) values ('card_wait_seconds', '900') on conflict do nothing;

-- Only a trip that may be offered to providers.
create function private.trip_ready(t public.trips) returns boolean language sql stable set search_path = '' as $$
  select t.payment_method <> 'card' or t.funded_at is not null
$$;

-- What the customer still has to pay for a trip that has ended.
create function private.payment_due(t public.trips) returns bigint language sql stable set search_path = '' as $$
  select case
    when t.payment_method not in ('card', 'online') then 0
    when exists (select 1 from public.payments p where p.trip_id = t.id and p.purpose = 'trip' and (p.captured_paise > 0 or p.todo = 'capture')) then 0
    when t.status = 'completed' then t.total_paise
    when t.status = 'cancelled_by_customer' then t.cancel_fee_paise
    else 0 end
$$;

create function private.payment_view(t public.trips) returns json language sql stable set search_path = '' as $$
  select json_build_object('state', case
      when t.payment_method = 'cash' then case when t.status = 'completed' then 'paid' else 'cash' end
      when p.status in ('disputed', 'refunded', 'partially_refunded') then p.status
      when p.status = 'captured' then 'paid'
      when p.todo = 'capture' then 'charging'
      when d.due > 0 then 'due'
      when o.is_open and t.payment_method = 'card' then
        case when p.status = 'authorised' and (p.destination_account is null or t.provider_id is null or p.destination_account = v.payment_account_id) then 'held' else 'needs_card' end
      when o.is_open and t.payment_method = 'online' then 'later'
      else 'none' end,
    'amount_paise', case when d.due > 0 then d.due when p.captured_paise > 0 then p.captured_paise when o.is_open then t.total_paise else 0 end,
    'refunded_paise', coalesce(p.refunded_paise, 0), 'method', p.method_label, 'again', t.funded_at is not null, 'problem', p.failure_message,
    'tip_paise', t.tip_paise,
    'tip_allowed', t.status = 'completed' and t.tip_paise = 0 and t.ended_at > now() - interval '7 days' and not coalesce(v.is_demo, false))
  from (select 1) x cross join lateral (select private.payment_due(t) as due) d cross join lateral (select private.trip_is_open(t.status) as is_open) o
  left join public.providers v on v.id = t.provider_id
  left join lateral (select * from public.payments where trip_id = t.id and purpose = 'trip'
    order by status not in ('failed', 'released', 'expired') desc, created_at desc limit 1) p on true
$$;
revoke all on function private.trip_ready(public.trips), private.payment_due(public.trips), private.payment_view(public.trips) from public;
