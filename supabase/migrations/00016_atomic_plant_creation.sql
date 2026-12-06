-- Apply manually after 00015, which validates and locks photo references.
create function public.create_plant_with_initial_event(
  p_plant_id uuid,
  p_name text,
  p_species text default null,
  p_location text default null,
  p_photo_path text default null,
  p_watering_frequency_days integer default null,
  p_last_watered_at timestamptz default null,
  p_ai_analysis text default null,
  p_weather jsonb default null
)
returns public.plants
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  saved_plant public.plants%rowtype;
begin
  if caller_id is null then
    raise exception 'Sign in to add a plant' using errcode = '42501';
  end if;
  if p_plant_id is null or nullif(btrim(p_name), '') is null then
    raise exception 'A plant ID and name are required' using errcode = '22023';
  end if;

  -- A confirmed retry can succeed even if the plant was edited in the meantime.
  select * into saved_plant from public.plants
  where id = p_plant_id and user_id = caller_id;
  if found then
    return saved_plant;
  end if;

  insert into public.plants (
    id, user_id, name, species, location, photo_url, watering_frequency_days, last_watered_at
  ) values (
    p_plant_id, caller_id, btrim(p_name), nullif(btrim(p_species), ''),
    nullif(btrim(p_location), ''), p_photo_path, p_watering_frequency_days, p_last_watered_at
  )
  on conflict (id) do nothing
  returning * into saved_plant;

  if not found then
    -- A concurrent request may have committed while this INSERT was waiting.
    select * into saved_plant from public.plants
    where id = p_plant_id and user_id = caller_id;
    if not found then
      raise exception 'Plant is not available' using errcode = '42501';
    end if;
    return saved_plant;
  end if;

  if p_photo_path is not null then
    insert into public.plant_events (
      id, plant_id, user_id, event_type, photo_url, ai_analysis, weather, created_at
    ) values (
      p_plant_id, p_plant_id, caller_id, 'photo', p_photo_path, p_ai_analysis, p_weather,
      saved_plant.created_at
    );
  end if;

  return saved_plant;
end;
$$;

revoke all on function public.create_plant_with_initial_event(
  uuid, text, text, text, text, integer, timestamptz, text, jsonb
) from public, anon;
grant execute on function public.create_plant_with_initial_event(
  uuid, text, text, text, text, integer, timestamptz, text, jsonb
) to authenticated;
