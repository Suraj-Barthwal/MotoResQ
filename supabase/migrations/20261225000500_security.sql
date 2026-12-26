-- Deny by default. No browser role can touch any table directly; reads and writes go through the C++ API.
do $$
declare t record;
begin
  for t in select tablename from pg_tables where schemaname = 'public' and tablename <> 'spatial_ref_sys' loop
    execute format('alter table public.%I enable row level security', t.tablename);
    execute format('revoke all on public.%I from anon, authenticated', t.tablename);
  end loop;
end $$;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

-- Private Realtime channels. Topics: user:<id>, provider:<id>, trip:<id>, admin:ops.
-- Clients may only listen. There is no insert policy, so only the server can broadcast.
create function private.can_listen(topic text) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  kind text := split_part(topic, ':', 1);
  ref text := split_part(topic, ':', 2);
  ref_id uuid;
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
  ref_id := ref::uuid;
  return case kind
    when 'user' then ref_id = uid
    when 'provider' then exists (select 1 from public.providers p where p.id = ref_id and p.owner_id = uid)
    when 'trip' then exists (
      select 1 from public.trips t
      left join public.providers p on p.id = t.provider_id
      left join public.drivers d on d.id = t.driver_id
      where t.id = ref_id and private.trip_is_open(t.status) and uid in (t.customer_id, p.owner_id, d.user_id))
    else false
  end;
end $$;
revoke all on function private.can_listen(text) from public;
grant usage on schema private to authenticated;
grant execute on function private.can_listen(text) to authenticated;

create policy "listen to own channels" on realtime.messages for select to authenticated
  using (extension = 'broadcast' and (select private.can_listen((select realtime.topic()))));

-- Private buckets. A user may add files only inside a folder named after their own id.
-- Reading goes through short-lived signed URLs issued by the server after a permission check.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('provider-documents', 'provider-documents', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']),
  ('trip-photos', 'trip-photos', false, 8388608, array['image/jpeg', 'image/png', 'image/webp']),
  ('avatars', 'avatars', false, 4194304, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
create policy "upload into own folder" on storage.objects for insert to authenticated
  with check (bucket_id in ('provider-documents', 'trip-photos', 'avatars')
              and (storage.foldername(name))[1] = (select auth.uid())::text);
