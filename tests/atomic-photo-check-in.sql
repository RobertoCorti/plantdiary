-- Disposable PostgreSQL only. No real Storage files are touched.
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
grant usage on schema auth, public to authenticated, anon;
\ir ../supabase/migrations/00001_initial_schema.sql
\ir ../supabase/migrations/00003_plant_events_weather.sql
\ir ../supabase/migrations/00005_journal_entries.sql
\ir ../supabase/migrations/00015_recoverable_plant_deletion.sql
\ir ../supabase/migrations/00016_atomic_plant_creation.sql
\ir ../supabase/migrations/00017_discard_initial_plant_photos.sql
\ir ../supabase/migrations/00018_record_photo_check_in.sql
grant select, update on public.plants to authenticated;
grant select, insert on public.plant_events to authenticated;

insert into auth.users values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
insert into public.plants (id, user_id, name) values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001', 'Fern'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000002', 'Pothos');
insert into storage.objects values
  ('plant-photos', '00000000-0000-4000-8000-000000000001/leaf.jpg'),
  ('plant-photos', '00000000-0000-4000-8000-000000000001/second.jpg'),
  ('plant-photos', '00000000-0000-4000-8000-000000000002/foreign.jpg');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
do $$
declare
  plant_id uuid := '10000000-0000-4000-8000-000000000001';
  foreign_plant_id uuid := '10000000-0000-4000-8000-000000000002';
  event_id uuid := gen_random_uuid();
  second_id uuid := gen_random_uuid();
  captured_at timestamptz := '2026-12-06T09:00:00Z';
  photo_path text := auth.uid()::text || '/leaf.jpg';
  analysis text := '{"status":"healthy","observations":"New leaf"}';
  weather jsonb := '{"temperature":20}';
  saved public.plant_events;
  replay public.plant_events;
begin
  saved := public.record_photo_check_in(event_id, plant_id, captured_at, photo_path, analysis,
    weather, 'Morning light');
  assert saved.id = event_id and saved.plant_id = plant_id and saved.user_id = auth.uid()
    and saved.event_type = 'photo' and saved.created_at = captured_at
    and saved.photo_url = photo_path and saved.ai_analysis = analysis
    and saved.weather = weather and saved.notes = 'Morning light';

  replay := public.record_photo_check_in(event_id, plant_id, captured_at, photo_path, analysis,
    weather, 'Morning light');
  assert replay is not distinct from saved;
  assert (select count(*) = 1 from public.plant_events where id = event_id);

  begin
    perform public.record_photo_check_in(event_id, plant_id, captured_at, photo_path, analysis,
      weather, 'Changed notes');
    raise exception 'Expected changed retry to fail';
  exception when invalid_parameter_value then null;
  end;
  assert (select notes = 'Morning light' from public.plant_events where id = event_id);

  begin
    perform public.record_photo_check_in(second_id, foreign_plant_id, captured_at, photo_path, analysis);
    raise exception 'Expected foreign plant to fail';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.record_photo_check_in(second_id, plant_id, captured_at,
      '00000000-0000-4000-8000-000000000002/foreign.jpg', analysis);
    raise exception 'Expected foreign photo to fail';
  exception when invalid_parameter_value then null;
  end;

  begin
    perform public.record_photo_check_in(second_id, plant_id, captured_at,
      auth.uid()::text || '/missing.jpg', analysis);
    raise exception 'Expected missing photo to fail';
  exception when invalid_parameter_value then null;
  end;
  assert not exists (select from public.plant_events where id = second_id);

  saved := public.record_photo_check_in(second_id, plant_id, captured_at,
    auth.uid()::text || '/second.jpg', analysis);
  assert saved.id = second_id and saved.weather is null and saved.notes is null;
  raise notice 'PASS: context, exact replay, mismatched replay, ownership, missing photo and optional weather';
end;
$$;
reset role;
rollback;
