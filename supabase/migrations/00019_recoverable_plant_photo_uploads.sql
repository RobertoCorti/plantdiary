-- Apply manually after 00018, before deploying the check-in caller.
-- Keep existing reservations and discarded paths when adding check-in uploads.
alter table public.initial_plant_photo_uploads rename to plant_photo_uploads;
alter function public.lock_active_initial_plant_photo(text) rename to lock_active_plant_photo;

create or replace function public.lock_active_plant_photo(p_object_path text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_object_path is null or (split_part(p_object_path, '/', 2) not like 'initial-%'
      and split_part(p_object_path, '/', 2) not like 'check-in-%') then
    return;
  end if;

  -- The lock lasts through the Storage write or plant/event reference commit.
  perform 1 from public.plant_photo_uploads
    where object_path = p_object_path and discarded_at is null
    for share;
  if not found then
    raise exception 'Plant photo is not available' using errcode = '22023';
  end if;
end;
$$;
revoke all on function public.lock_active_plant_photo(text)
  from public, anon, authenticated;

create function public.reserve_plant_photo(p_object_path text)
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
    or p_object_path !~ '^[^/]+/(initial|check-in)-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]+$' then
    raise exception 'Invalid plant photo path' using errcode = '22023';
  end if;

  insert into public.plant_photo_uploads (user_id, object_path)
    values (caller, p_object_path) on conflict do nothing;
  perform public.lock_active_plant_photo(p_object_path);
end;
$$;

create function public.discard_plant_photo(p_object_path text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  caller uuid := auth.uid();
  upload public.plant_photo_uploads%rowtype;
  photo_id uuid;
begin
  if caller is null then
    raise exception 'Sign in to discard a plant photo' using errcode = '42501';
  end if;
  select * into upload from public.plant_photo_uploads
    where object_path = p_object_path and user_id = caller for update;
  if not found then return false; end if;
  if upload.discarded_at is not null then return true; end if;
  if not public.plant_photo_is_unused(p_object_path) then return false; end if;

  update public.plant_photo_uploads set discarded_at = now()
    where object_path = p_object_path;

  -- The cleanup worker treats this column as a queue identity, including for
  -- rows whose plant was already deleted. Here the photo UUID supplies it.
  photo_id := split_part(
    regexp_replace(split_part(p_object_path, '/', 2), '^(initial|check-in)-', ''), '.', 1
  )::uuid;
  insert into public.plant_photo_cleanup (user_id, plant_id, object_path)
    values (caller, photo_id, p_object_path) on conflict do nothing;
  return true;
end;
$$;

revoke all on function public.reserve_plant_photo(text),
  public.discard_plant_photo(text) from public, anon;
grant execute on function public.reserve_plant_photo(text),
  public.discard_plant_photo(text) to authenticated;

create or replace function public.check_initial_plant_photo_upload()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.bucket_id = 'plant-photos' then
    perform public.lock_active_plant_photo(new.name);
  end if;
  return new;
end;
$$;
revoke all on function public.check_initial_plant_photo_upload() from public, anon, authenticated;
create or replace function public.check_initial_plant_photo_reference()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.photo_url is not distinct from old.photo_url then return new; end if;
  end if;
  perform public.lock_active_plant_photo(new.photo_url);
  return new;
end;
$$;
revoke all on function public.check_initial_plant_photo_reference()
  from public, anon, authenticated;

-- Keep the existing RPCs for installed clients that only manage first photos.
create or replace function public.reserve_initial_plant_photo(p_object_path text)
returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to upload a plant photo' using errcode = '42501';
  end if;
  if p_object_path is null or split_part(p_object_path, '/', 2) not like 'initial-%' then
    raise exception 'Invalid initial photo path' using errcode = '22023';
  end if;
  perform public.reserve_plant_photo(p_object_path);
end;
$$;

create or replace function public.discard_initial_plant_photo(p_object_path text)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to discard a plant photo' using errcode = '42501';
  end if;
  if p_object_path is null or split_part(p_object_path, '/', 2) not like 'initial-%' then
    return false;
  end if;
  return public.discard_plant_photo(p_object_path);
end;
$$;
