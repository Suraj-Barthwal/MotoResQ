-- The roles and schemas a new Supabase project already has. Local stack only.
do $$ begin
  create role anon nologin noinherit; create role authenticated nologin noinherit;
  create role service_role nologin noinherit bypassrls;
  create role supabase_auth_admin login noinherit createrole password 'postgres';
exception when duplicate_object then null; end $$;
do $$ begin create role supabase_admin login superuser password 'postgres'; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_storage_admin login noinherit createrole password 'postgres'; exception when duplicate_object then null; end $$;
do $$ begin create role supabase_realtime_admin nologin noinherit; exception when duplicate_object then null; end $$;
do $$ begin create role dashboard_user nologin; exception when duplicate_object then null; end $$;
grant supabase_realtime_admin to postgres;
grant anon, authenticated, service_role to supabase_storage_admin;
create schema if not exists extensions;
grant usage on schema public, extensions to anon, authenticated, service_role;
create schema if not exists auth authorization supabase_auth_admin;
grant usage on schema auth to anon, authenticated, service_role;
grant create on database postgres to supabase_auth_admin;
alter role supabase_auth_admin set search_path = auth;
alter role postgres set search_path = "$user", public, extensions;

-- Realtime and Storage create their own tables in these when they start.
create schema if not exists _realtime authorization supabase_admin;
create schema if not exists realtime authorization supabase_admin;
create schema if not exists storage authorization supabase_storage_admin;
grant usage on schema realtime, storage to anon, authenticated, service_role;
grant create on database postgres to supabase_storage_admin;
alter role supabase_storage_admin set search_path = storage;
