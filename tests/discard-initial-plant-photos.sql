-- Disposable PostgreSQL only. Storage rows simulate the API's metadata writes.
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role anon;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
create schema storage;
create table storage.objects (bucket_id text, name text, primary key (bucket_id, name));
alter table storage.objects enable row level security;
grant usage on schema auth, public, storage to authenticated, anon;
grant select, insert, delete on storage.objects to authenticated;
create policy own_storage on storage.objects to authenticated
  using (split_part(name, '/', 1) = auth.uid()::text);
\ir ../supabase/migrations/00001_initial_schema.sql
\ir ../supabase/migrations/00003_plant_events_weather.sql
\ir ../supabase/migrations/00005_journal_entries.sql
\ir ../supabase/migrations/00015_recoverable_plant_deletion.sql
\ir ../supabase/migrations/00016_atomic_plant_creation.sql
\ir ../supabase/migrations/00017_discard_initial_plant_photos.sql
grant select, insert, update on public.plants, public.plant_events to authenticated;
insert into auth.users values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
do $$
declare
  uploaded text := auth.uid()::text || '/initial-10000000-0000-4000-8000-000000000001.jpg';
  late text := auth.uid()::text || '/initial-10000000-0000-4000-8000-000000000002.jpg';
  attached text := auth.uid()::text || '/initial-10000000-0000-4000-8000-000000000003.jpg';
  legacy text := auth.uid()::text || '/legacy.jpg';
  plant_id uuid := '20000000-0000-4000-8000-000000000001';
  saved public.plants%rowtype;
begin
  begin
    insert into storage.objects values ('plant-photos', uploaded);
    raise exception 'Unreserved first-photo upload was accepted';
  exception when invalid_parameter_value then null;
  end;
  perform public.reserve_initial_plant_photo(uploaded);
  perform public.reserve_initial_plant_photo(uploaded);
  insert into storage.objects values ('plant-photos', uploaded);
  assert public.discard_initial_plant_photo(uploaded);
  assert public.discard_initial_plant_photo(uploaded);
  assert (select count(*) = 1 from public.plant_photo_cleanup where object_path = uploaded);
  assert not public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001', uploaded);
  begin
    perform public.create_plant_with_initial_event(plant_id, 'Discarded', p_photo_path => uploaded);
    raise exception 'A discarded photo was attached before cleanup';
  exception when invalid_parameter_value then null;
  end;
  delete from storage.objects where name = uploaded;
  assert public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001', uploaded);
  assert public.discard_initial_plant_photo(uploaded);
  assert not exists (select from public.plant_photo_cleanup where object_path = uploaded);

  perform public.reserve_initial_plant_photo(late);
  assert public.discard_initial_plant_photo(late);
  assert public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000002', late);
  begin
    insert into storage.objects values ('plant-photos', late);
    raise exception 'A late upload was accepted after cleanup acknowledgement';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.reserve_initial_plant_photo(late);
    raise exception 'A discarded path was reserved again';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS: both upload/discard orders and retry after acknowledgement';

  perform public.reserve_initial_plant_photo(attached);
  insert into storage.objects values ('plant-photos', attached);
  saved := public.create_plant_with_initial_event(plant_id, 'Fern', p_photo_path => attached);
  assert saved.photo_url = attached;
  assert not public.discard_initial_plant_photo(attached);
  delete from storage.objects where name = attached;
  assert exists (select from storage.objects where name = attached);
  assert not exists (select from public.plant_photo_cleanup where object_path = attached);

  insert into storage.objects values ('plant-photos', legacy), ('other-bucket', late);
  assert not public.discard_initial_plant_photo(legacy);
  assert exists (select from storage.objects where name = legacy);
  raise notice 'PASS: attached and legacy plant photos, and other buckets';
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
do $$
declare
  foreign_path text := '00000000-0000-4000-8000-000000000001/initial-10000000-0000-4000-8000-000000000003.jpg';
begin
  assert not public.discard_initial_plant_photo(foreign_path);
  begin
    perform public.reserve_initial_plant_photo(foreign_path);
    raise exception 'Another account reserved a foreign path';
  exception when invalid_parameter_value then null;
  end;
  assert not has_table_privilege('public.initial_plant_photo_uploads', 'UPDATE');
  assert not has_table_privilege('public.initial_plant_photo_uploads', 'SELECT');
  raise notice 'PASS: account isolation and no direct table access';
end;
$$;
set local role anon;
do $$ begin
  assert not has_function_privilege('public.reserve_initial_plant_photo(text)', 'EXECUTE');
  assert not has_function_privilege('public.discard_initial_plant_photo(text)', 'EXECUTE');
end; $$;
rollback;
