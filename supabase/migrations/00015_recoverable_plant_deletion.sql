-- Apply manually before installing the #52 client change. Requires 00006/00011.
-- Storage deletion is separate: clients remove objects, then call the guarded
-- acknowledgement RPC. Queue rows can only disappear once object metadata is gone.

create table public.plant_photo_cleanup (
  user_id uuid not null references auth.users(id) on delete cascade,
  plant_id uuid not null, -- deliberately survives deletion of the plant
  object_path text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, plant_id, object_path),
  check (split_part(object_path, '/', 1) = user_id::text)
);
alter table public.plant_photo_cleanup enable row level security;
revoke all on public.plant_photo_cleanup from public, anon, authenticated;
grant select on public.plant_photo_cleanup to authenticated;
create policy "owners read pending photo cleanup" on public.plant_photo_cleanup
  for select to authenticated using (user_id = auth.uid());

create function public.delete_plant(p_plant_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  target public.plants%rowtype;
  paths text[];
begin
  if caller is null then
    raise exception 'Sign in to delete a plant' using errcode = '42501';
  end if;
  if p_plant_id is null then
    raise exception 'Plant ID is required' using errcode = '22023';
  end if;
  select * into target from public.plants
    where id = p_plant_id and user_id = caller for update;
  -- Missing and foreign-owned IDs are identical no-ops; retries remain safe
  -- even after cleanup is acknowledged. Never reveal another owner's plant.
  if not found then return; end if;

  -- Canonical paths are established by 00011. Fail closed on unexpected
  -- references rather than lose the only record of an object needing cleanup.
  select array_agg(distinct path) into paths from (
    select target.photo_url as path
    union all
    select photo_url from public.plant_events where plant_id = p_plant_id
  ) photos where path is not null;
  if exists (select from unnest(paths) path where
    split_part(path, '/', 1) <> caller::text
    or path !~ '^[^/]+/[^/]+$'
    or split_part(path, '/', 2) in ('.', '..')
    or path ~ '[%?#]') then
    raise exception 'Photo references require repair before deletion' using errcode = '22023';
  end if;

  insert into public.plant_photo_cleanup (user_id, plant_id, object_path)
    select caller, p_plant_id, path from unnest(paths) path
    on conflict do nothing;
  -- Existing foreign keys cascade events/journals and clear onboarding links.
  delete from public.plants where id = p_plant_id and user_id = caller;
end;
$$;
revoke all on function public.delete_plant(uuid) from public, anon;
grant execute on function public.delete_plant(uuid) to authenticated;

-- Do not infer success from Storage's HTTP status or an empty result: DELETE
-- policies can silently filter objects. Check metadata independently of caller
-- Storage RLS, but only for an exact queue row belonging to this caller.
create function public.acknowledge_plant_photo_cleanup(p_plant_id uuid, p_object_path text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'Sign in to acknowledge photo cleanup' using errcode = '42501';
  end if;
  if p_plant_id is null or p_object_path is null then
    raise exception 'Plant ID and object path are required' using errcode = '22023';
  end if;
  perform 1 from public.plant_photo_cleanup
    where user_id = caller and plant_id = p_plant_id and object_path = p_object_path
    for update;
  -- Includes foreign rows: no Storage lookup and no cross-account disclosure.
  if not found then return true; end if;

  if exists (select from storage.objects
    where bucket_id = 'plant-photos' and name = p_object_path) then
    return false;
  end if;
  delete from public.plant_photo_cleanup
    where user_id = caller and plant_id = p_plant_id and object_path = p_object_path;
  return true;
end;
$$;
revoke all on function public.acknowledge_plant_photo_cleanup(uuid, text) from public, anon;
grant execute on function public.acknowledge_plant_photo_cleanup(uuid, text) to authenticated;

-- A cleanup row is not permission to remove a file still used elsewhere.
-- RESTRICTIVE combines with the existing owner-folder DELETE policy (00006).
-- Definer access includes references hidden by table RLS; foreign paths reveal
-- nothing. Volatile reads see references committed while Storage waited for locks.
create function public.plant_photo_is_unused(p_object_path text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or split_part(p_object_path, '/', 1) <> auth.uid()::text then
    return false;
  end if;
  return not exists (select from public.plants where photo_url = p_object_path)
    and not exists (select from public.plant_events where photo_url = p_object_path);
end;
$$;
revoke all on function public.plant_photo_is_unused(text) from public, anon;
grant execute on function public.plant_photo_is_unused(text) to authenticated;

create policy "preserve referenced plant photos" on storage.objects
  as restrictive for delete to authenticated
  using (bucket_id <> 'plant-photos' or public.plant_photo_is_unused(name));

-- Serialize a new/changed reference with Storage's object deletion lock. If
-- reference creation wins, DELETE sees it; if deletion wins, reject the now-
-- missing photo. These triggers only read/lock metadata, never mutate Storage.
create function public.lock_plant_photo_reference()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.photo_url is null then return new; end if;
  if tg_op = 'UPDATE' then
    if new.photo_url is not distinct from old.photo_url then return new; end if;
  end if;
  if split_part(new.photo_url, '/', 1) <> new.user_id::text then
    raise exception 'Photo must belong to this account.' using errcode = '22023';
  end if;
  perform 1 from storage.objects
    where bucket_id = 'plant-photos' and name = new.photo_url
    for key share;
  if not found then
    raise exception 'Photo is no longer available. Upload it again before saving.'
      using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function public.lock_plant_photo_reference() from public, anon, authenticated;
create trigger lock_plant_photo_before_reference
  before insert or update of photo_url on public.plants
  for each row execute function public.lock_plant_photo_reference();
create trigger lock_event_photo_before_reference
  before insert or update of photo_url on public.plant_events
  for each row execute function public.lock_plant_photo_reference();
