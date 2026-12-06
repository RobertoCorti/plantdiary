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
grant select, insert, update on public.plants, public.plant_events to authenticated;

insert into auth.users values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
insert into storage.objects values
  ('plant-photos', '00000000-0000-4000-8000-000000000001/first.jpg'),
  ('plant-photos', '00000000-0000-4000-8000-000000000002/foreign.jpg');
alter table public.plant_events add constraint reject_test_analysis
  check (ai_analysis <> 'force event failure');

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000001', true);
do $$
declare
  name_only_id uuid := '10000000-0000-4000-8000-000000000001';
  photo_id uuid := '10000000-0000-4000-8000-000000000002';
  failed_id uuid := '10000000-0000-4000-8000-000000000003';
  photo_path text := auth.uid()::text || '/first.jpg';
  saved public.plants%rowtype;
begin
  saved := public.create_plant_with_initial_event(name_only_id, '  Pothos  ');
  assert saved.id = name_only_id and saved.user_id = auth.uid() and saved.name = 'Pothos';
  assert saved.species is null and saved.location is null and saved.photo_url is null
    and saved.watering_frequency_days is null and saved.last_watered_at is null;
  assert not exists (select from public.plant_events where plant_id = name_only_id);

  saved := public.create_plant_with_initial_event(
    photo_id, 'Fern', '  Boston fern ', ' Living room ', photo_path, 7,
    '2026-11-18T12:00:00Z', '{"species":"Nephrolepis exaltata"}', '{"temperature":20}'
  );
  assert saved.species = 'Boston fern' and saved.location = 'Living room'
    and saved.photo_url = photo_path and saved.watering_frequency_days = 7
    and saved.last_watered_at = '2026-11-18T12:00:00Z'::timestamptz;
  assert (select count(*) = 1 from public.plant_events
    where plant_id = photo_id and user_id = auth.uid() and event_type = 'photo'
    and photo_url = photo_path and created_at = saved.created_at
    and ai_analysis = '{"species":"Nephrolepis exaltata"}'
    and weather = '{"temperature":20}'::jsonb);

  update public.plants set name = 'Renamed' where id = photo_id;
  saved := public.create_plant_with_initial_event(photo_id, 'Fern', p_photo_path => photo_path);
  assert saved.name = 'Renamed';
  assert (select count(*) = 1 from public.plant_events where plant_id = photo_id);

  begin
    perform public.create_plant_with_initial_event(
      failed_id, 'Rollback', p_photo_path => photo_path, p_ai_analysis => 'force event failure'
    );
    raise exception 'Expected the photo event to fail';
  exception when check_violation then null;
  end;
  assert not exists (select from public.plants where id = failed_id);
  assert not exists (select from public.plant_events where plant_id = failed_id);

  begin
    perform public.create_plant_with_initial_event(
      failed_id, 'Foreign photo',
      p_photo_path => '00000000-0000-4000-8000-000000000002/foreign.jpg'
    );
    raise exception 'Expected the foreign photo to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_plant_with_initial_event(
      failed_id, 'Missing photo', p_photo_path => auth.uid()::text || '/missing.jpg'
    );
    raise exception 'Expected the missing photo to be rejected';
  exception when invalid_parameter_value then null;
  end;
  saved := public.create_plant_with_initial_event(failed_id, 'Retry', p_photo_path => photo_path);
  assert saved.id = failed_id;
  assert (select count(*) = 1 from public.plant_events where plant_id = failed_id
    and ai_analysis is null and weather is null);

  begin
    perform public.create_plant_with_initial_event(null, 'Missing ID');
    raise exception 'Expected the missing ID to be rejected';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.create_plant_with_initial_event(gen_random_uuid(), '   ');
    raise exception 'Expected the blank name to be rejected';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS: name-only, photo context, replay, rollback, retry, and input validation';
end;
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000002', true);
do $$ begin
  begin
    perform public.create_plant_with_initial_event('10000000-0000-4000-8000-000000000002', 'Foreign');
    raise exception 'Expected another account''s ID to be rejected';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS: another account cannot recover or overwrite the plant';
end; $$;

select set_config('request.jwt.claim.sub', '', true);
do $$ begin
  begin
    perform public.create_plant_with_initial_event(gen_random_uuid(), 'No identity');
    raise exception 'Expected the missing identity to be rejected';
  exception when insufficient_privilege then null;
  end;
end; $$;
set local role anon;
do $$ begin
  assert not has_function_privilege(
    'public.create_plant_with_initial_event(uuid,text,text,text,text,integer,timestamptz,text,jsonb)',
    'EXECUTE'
  );
  raise notice 'PASS: missing identity and anonymous execution denied';
end; $$;
rollback;
