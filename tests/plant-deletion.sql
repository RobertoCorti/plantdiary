-- Disposable PostgreSQL only: psql -v ON_ERROR_STOP=1 -f tests/plant-deletion.sql
\set ON_ERROR_STOP on
begin;
create role authenticated;
create role anon;
create schema auth;
create table auth.users (id uuid primary key);
-- Minimal Storage metadata fixture, deliberately invisible to callers under RLS.
create schema storage;
create table storage.objects (bucket_id text not null, name text not null,
 primary key (bucket_id, name));
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select on storage.objects to authenticated;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
grant usage on schema auth, public to authenticated, anon;
\ir ../supabase/migrations/00001_initial_schema.sql
\ir ../supabase/migrations/00005_journal_entries.sql
-- Same FK as 00006; its Storage policy needs the hosted Storage schema.
alter table public.plant_events drop constraint plant_events_plant_id_fkey;
alter table public.plant_events add foreign key (plant_id)
  references public.plants(id) on delete cascade;
\ir ../supabase/migrations/00015_recoverable_plant_deletion.sql
grant select on public.plants, public.plant_events, public.journal_entries to authenticated;
insert into auth.users values
 ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
insert into storage.objects values
 ('plant-photos','00000000-0000-4000-8000-000000000001/a.jpg'),
 ('plant-photos','00000000-0000-4000-8000-000000000002/private.jpg');
insert into public.plants(id,user_id,name,photo_url) values
 ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','Giorgio','00000000-0000-4000-8000-000000000001/a.jpg'),
 ('10000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','Other',null);
insert into public.plant_events(plant_id,user_id,event_type,photo_url)
 select id,user_id,'photo',photo_url from public.plants;
insert into public.journal_entries(plant_id,user_id,period,narrative)
 select id,user_id,'2026-12','Test' from public.plants;
create function public.reject_test_delete() returns trigger language plpgsql as $$
begin raise exception 'forced failure' using errcode = '23514'; end; $$;
create trigger reject_delete before delete on public.plants
 for each row execute function public.reject_test_delete();
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ begin
 begin
  perform public.delete_plant('10000000-0000-4000-8000-000000000001');
  raise exception 'Expected failure';
 exception when check_violation then null; end;
 assert (select count(*)=1 from public.plants), 'plant lost';
 assert (select count(*)=1 from public.plant_events), 'history lost';
 assert not exists(select from public.plant_photo_cleanup), 'queue survived rollback';
end; $$;
reset role;
drop trigger reject_delete on public.plants;
set local role authenticated;
select public.delete_plant('10000000-0000-4000-8000-000000000001');
select public.delete_plant('10000000-0000-4000-8000-000000000001');
select public.delete_plant('10000000-0000-4000-8000-000000000002');
do $$ begin
 assert not exists(select from public.plants), 'plant remains';
 assert not exists(select from public.plant_events), 'events remain';
 assert not exists(select from public.journal_entries), 'journal remains';
 assert (select count(*)=1 from public.plant_photo_cleanup), 'missing or duplicate cleanup';
 begin
  insert into public.plant_photo_cleanup values
   (auth.uid(),'10000000-0000-4000-8000-000000000001',auth.uid()::text || '/forged.jpg',now());
  raise exception 'Direct queue write allowed';
 exception when insufficient_privilege then null; end;
end; $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$ begin
 assert (select count(*)=1 from public.plants), 'foreign plant deleted';
 assert not exists(select from public.plant_photo_cleanup), 'foreign queue exposed';
end; $$;
select public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
 '00000000-0000-4000-8000-000000000001/a.jpg');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ begin
 assert (select count(*)=1 from public.plant_photo_cleanup), 'foreign acknowledgement allowed';
end; $$;
reset role;
-- Simulate a pre-existing malformed row, before the new reference guard existed.
alter table public.plants disable trigger lock_plant_photo_before_reference;
insert into public.plants(id,user_id,name,photo_url) values
 ('10000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000001','Invalid','00000000-0000-4000-8000-000000000002/private.jpg');
alter table public.plants enable trigger lock_plant_photo_before_reference;
set local role authenticated;
do $$ begin
 begin
  perform public.delete_plant('10000000-0000-4000-8000-000000000003');
  raise exception 'Foreign photo accepted';
 exception when invalid_parameter_value then null; end;
 assert exists(select from public.plants), 'invalid photo lost its reference';
 begin
  perform public.delete_plant(null);
  raise exception 'Null ID accepted';
 exception when invalid_parameter_value then null; end;
end; $$;
reset role;
update public.plants set photo_url=null where id='10000000-0000-4000-8000-000000000003';
set local role authenticated;
select public.delete_plant('10000000-0000-4000-8000-000000000003');
select set_config('request.jwt.claim.sub','',true);
do $$ begin
 begin
  perform public.delete_plant('10000000-0000-4000-8000-000000000002');
  raise exception 'Missing identity accepted';
 exception when insufficient_privilege then null; end;
end; $$;
-- An existing object, even hidden by Storage RLS, must keep its queue row.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ begin
 assert not exists(select from storage.objects), 'fixture must be hidden by RLS';
 assert not public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001/a.jpg'), 'existing object acknowledged';
 assert (select count(*)=1 from public.plant_photo_cleanup), 'pending object lost';
 begin
  delete from public.plant_photo_cleanup;
  raise exception 'Direct acknowledgement bypass allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform public.acknowledge_plant_photo_cleanup(null, null);
  raise exception 'Null acknowledgement accepted';
 exception when invalid_parameter_value then null; end;
end; $$;
select set_config('request.jwt.claim.sub','',true);
do $$ begin
 begin
  perform public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000001/a.jpg');
  raise exception 'Missing identity acknowledgement allowed';
 exception when insufficient_privilege then null; end;
end; $$;
-- Simulate confirmed Storage deletion. Another bucket's same name is irrelevant.
reset role;
delete from storage.objects where bucket_id='plant-photos';
insert into storage.objects values ('other-bucket','00000000-0000-4000-8000-000000000001/a.jpg');
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$ begin
 assert public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001/a.jpg'), 'absent object not acknowledged';
 assert public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000001/a.jpg'), 'acknowledgement retry failed';
end; $$;
select public.delete_plant('10000000-0000-4000-8000-000000000001');
do $$ begin
 assert not exists(select from public.plant_photo_cleanup), 'retry recreated cleanup';
end; $$;
set local role anon;
do $$ begin
 begin
  perform public.delete_plant('10000000-0000-4000-8000-000000000002');
  raise exception 'Anonymous execution allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform public.acknowledge_plant_photo_cleanup('10000000-0000-4000-8000-000000000001',
   '00000000-0000-4000-8000-000000000001/a.jpg');
  raise exception 'Anonymous acknowledgement allowed';
 exception when insufficient_privilege then null; end;
end; $$;
rollback;
