-- Apply manually after verification. Storage files require separate cleanup.
begin;

alter table public.plants
  drop constraint plants_user_id_fkey,
  add constraint plants_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

alter table public.plant_events
  drop constraint plant_events_user_id_fkey,
  add constraint plant_events_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

alter table public.journal_entries
  drop constraint journal_entries_user_id_fkey,
  add constraint journal_entries_user_id_fkey
    foreign key (user_id) references auth.users(id) on delete cascade;

commit;
