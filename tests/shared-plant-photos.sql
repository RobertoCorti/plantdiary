-- Disposable PostgreSQL only: psql -v ON_ERROR_STOP=1 -f tests/shared-plant-photos.sql
-- Storage metadata/policies are fixtures; no real files are touched.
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
create table storage.objects (bucket_id text, name text, primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant usage on schema auth, public, storage to authenticated;
grant select, delete on storage.objects to authenticated;
create policy read_own on storage.objects for select to authenticated
 using (split_part(name,'/',1)=auth.uid()::text);
create policy delete_own on storage.objects for delete to authenticated
 using (split_part(name,'/',1)=auth.uid()::text);
\ir ../supabase/migrations/00001_initial_schema.sql
\ir ../supabase/migrations/00005_journal_entries.sql
alter table public.plant_events drop constraint plant_events_plant_id_fkey;
alter table public.plant_events add foreign key(plant_id) references plants(id) on delete cascade;
\ir ../supabase/migrations/00015_recoverable_plant_deletion.sql
grant select, insert, update, delete on plants, plant_events to authenticated;
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),
 ('00000000-0000-4000-8000-000000000002');
insert into storage.objects values
 ('plant-photos','00000000-0000-4000-8000-000000000001/shared.jpg'),
 ('other-bucket','00000000-0000-4000-8000-000000000001/shared.jpg'),
 ('plant-photos','00000000-0000-4000-8000-000000000001/event.jpg'),
 ('plant-photos','00000000-0000-4000-8000-000000000002/other.jpg');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
insert into plants(id,user_id,name,photo_url) values
 ('10000000-0000-4000-8000-000000000001',auth.uid(),'First',auth.uid()::text||'/shared.jpg'),
 ('10000000-0000-4000-8000-000000000002',auth.uid(),'Second',auth.uid()::text||'/shared.jpg'),
 ('10000000-0000-4000-8000-000000000003',auth.uid(),'Event only',null);
insert into plant_events(plant_id,user_id,event_type,photo_url) values
 ('10000000-0000-4000-8000-000000000001',auth.uid(),'photo',auth.uid()::text||'/event.jpg'),
 ('10000000-0000-4000-8000-000000000003',auth.uid(),'photo',auth.uid()::text||'/event.jpg');
select delete_plant('10000000-0000-4000-8000-000000000001');
-- Simulate Storage's authorized metadata deletion after its object lock.
delete from storage.objects where bucket_id='plant-photos';
do $$ begin
 assert (select count(*)=2 from storage.objects where bucket_id='plant-photos'),
  'profile or event reference did not protect its object';
 assert not acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
  auth.uid()::text||'/shared.jpg'), 'shared object acknowledged as absent';
 assert (select count(*)=2 from plant_photo_cleanup), 'shared references lost from queue';
end; $$;
-- The restrictive policy must not affect other buckets or widen owner access.
delete from storage.objects where bucket_id='other-bucket';
delete from storage.objects where name='00000000-0000-4000-8000-000000000002/other.jpg';
reset role;
do $$ begin
 assert not exists(select from storage.objects where bucket_id='other-bucket');
 assert exists(select from storage.objects where name='00000000-0000-4000-8000-000000000002/other.jpg');
end; $$;
set local role authenticated;
select delete_plant('10000000-0000-4000-8000-000000000002');
select delete_plant('10000000-0000-4000-8000-000000000003');
delete from storage.objects where bucket_id='plant-photos';
select acknowledge_plant_photo_cleanup(plant_id,object_path) from plant_photo_cleanup;
do $$ begin
 assert not exists(select from storage.objects where bucket_id='plant-photos'), 'unused objects retained';
 assert not exists(select from plant_photo_cleanup), 'cleanup not acknowledged';
 -- An app resuming an old creation cannot attach a photo already cleaned up.
 begin
  insert into plants(user_id,name,photo_url) values(auth.uid(),'Stale',auth.uid()::text||'/shared.jpg');
  raise exception 'missing photo accepted';
 exception when invalid_parameter_value then null; end;
 begin
  insert into plants(user_id,name,photo_url) values
   (auth.uid(),'Foreign','00000000-0000-4000-8000-000000000002/other.jpg');
  raise exception 'foreign photo reference allowed';
 exception when invalid_parameter_value then null; end;
end; $$;
insert into plants(id,user_id,name) values
 ('10000000-0000-4000-8000-000000000004',auth.uid(),'Name only');
do $$ begin
 begin
  update plants set photo_url=auth.uid()::text||'/shared.jpg'
   where id='10000000-0000-4000-8000-000000000004';
  raise exception 'missing updated photo accepted';
 exception when invalid_parameter_value then null; end;
 begin
  insert into plant_events(plant_id,user_id,event_type,photo_url) values
   ('10000000-0000-4000-8000-000000000004',auth.uid(),'photo',auth.uid()::text||'/event.jpg');
  raise exception 'missing event photo accepted';
 exception when invalid_parameter_value then null; end;
end; $$;
-- Non-photo events and unrelated edits still work.
insert into plant_events(plant_id,user_id,event_type) values
 ('10000000-0000-4000-8000-000000000004',auth.uid(),'watered');
update plants set name='Renamed' where id='10000000-0000-4000-8000-000000000004';
rollback;
