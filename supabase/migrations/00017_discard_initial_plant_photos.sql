-- Apply manually after 00016. New first-photo paths use owner/initial-<uuid>.<ext>.
-- Keep discarded paths until account deletion so late uploads stay blocked
-- even after the existing cleanup queue acknowledges their removal.
create table public.initial_plant_photo_uploads (
  user_id uuid not null references auth.users(id) on delete cascade,
  object_path text primary key,
  discarded_at timestamptz,
  check (split_part(object_path, '/', 1) = user_id::text)
);
alter table public.initial_plant_photo_uploads enable row level security;
revoke all on public.initial_plant_photo_uploads from public, anon, authenticated;

create function public.lock_active_initial_plant_photo(p_object_path text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_object_path is null or split_part(p_object_path, '/', 2) not like 'initial-%' then
    return;
  end if;

  -- The lock lasts through the Storage write or plant/event reference commit.
  perform 1 from public.initial_plant_photo_uploads
    where object_path = p_object_path and discarded_at is null
    for share;
  if not found then
    raise exception 'Initial photo is not available' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.lock_active_initial_plant_photo(text)
  from public, anon, authenticated;

create function public.reserve_initial_plant_photo(p_object_path text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
begin
  if caller is null then
    raise exception 'Sign in to upload a plant photo' using errcode = '42501';
  end if;
  if p_object_path is null or split_part(p_object_path, '/', 1) <> caller::text
    or p_object_path !~ '^[^/]+/initial-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]+$' then
    raise exception 'Invalid initial photo path' using errcode = '22023';
  end if;

  insert into public.initial_plant_photo_uploads (user_id, object_path)
    values (caller, p_object_path) on conflict do nothing;
  perform public.lock_active_initial_plant_photo(p_object_path);
end;
$$;

create function public.discard_initial_plant_photo(p_object_path text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  upload public.initial_plant_photo_uploads%rowtype;
  photo_id uuid;
begin
  if caller is null then
    raise exception 'Sign in to discard a plant photo' using errcode = '42501';
  end if;
  select * into upload from public.initial_plant_photo_uploads
    where object_path = p_object_path and user_id = caller for update;
  if not found then return false; end if;
  if upload.discarded_at is not null then return true; end if;
  if not public.plant_photo_is_unused(p_object_path) then return false; end if;

  update public.initial_plant_photo_uploads set discarded_at = now()
    where object_path = p_object_path;

  -- The cleanup worker treats this column as a queue identity, including for
  -- rows whose plant was already deleted. Here the photo UUID supplies it.
  photo_id := split_part(substr(split_part(p_object_path, '/', 2), 9), '.', 1)::uuid;
  insert into public.plant_photo_cleanup (user_id, plant_id, object_path)
    values (caller, photo_id, p_object_path) on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.reserve_initial_plant_photo(text),
  public.discard_initial_plant_photo(text) from public, anon;
grant execute on function public.reserve_initial_plant_photo(text),
  public.discard_initial_plant_photo(text) to authenticated;

create function public.check_initial_plant_photo_upload()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.bucket_id = 'plant-photos' then
    perform public.lock_active_initial_plant_photo(new.name);
  end if;
  return new;
end;
$$;
revoke all on function public.check_initial_plant_photo_upload() from public, anon, authenticated;
create trigger check_initial_plant_photo_upload
  before insert or update of bucket_id, name on storage.objects
  for each row execute function public.check_initial_plant_photo_upload();

create function public.check_initial_plant_photo_reference()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.photo_url is not distinct from old.photo_url then return new; end if;
  end if;
  perform public.lock_active_initial_plant_photo(new.photo_url);
  return new;
end;
$$;
revoke all on function public.check_initial_plant_photo_reference()
  from public, anon, authenticated;
-- These checks run before 00015's lock_* triggers.
create trigger check_initial_plant_photo_reference
  before insert or update of photo_url on public.plants
  for each row execute function public.check_initial_plant_photo_reference();
create trigger check_initial_plant_photo_reference
  before insert or update of photo_url on public.plant_events
  for each row execute function public.check_initial_plant_photo_reference();
