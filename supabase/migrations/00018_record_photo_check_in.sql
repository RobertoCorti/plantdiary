-- Apply manually in Supabase after 00017, before deploying the check-in caller.
-- The caller retains the event UUID and original payload until confirmed.
create function public.record_photo_check_in(
  p_event_id uuid,
  p_plant_id uuid,
  p_captured_at timestamptz,
  p_photo_path text,
  p_ai_analysis text,
  p_weather jsonb default null,
  p_notes text default null
)
returns public.plant_events
language plpgsql
security invoker
set search_path = ''
as $$
declare
  caller_id uuid := auth.uid();
  saved_event public.plant_events%rowtype;
begin
  if caller_id is null then
    raise exception 'Sign in to record a photo check-in' using errcode = '42501';
  end if;
  if p_event_id is null or p_captured_at is null or not isfinite(p_captured_at)
    or nullif(btrim(p_photo_path), '') is null
    or nullif(btrim(p_ai_analysis), '') is null then
    raise exception 'A check-in ID, capture time, photo and analysis are required'
      using errcode = '22023';
  end if;

  perform 1 from public.plants
  where id = p_plant_id and user_id = caller_id
  for share;
  if not found then
    raise exception 'Plant not available' using errcode = '42501';
  end if;

  select * into saved_event from public.plant_events where id = p_event_id;
  if not found then
    -- Existing photo-reference triggers check ownership and lock the Storage object.
    insert into public.plant_events (
      id, plant_id, user_id, event_type, created_at, photo_url, ai_analysis, weather, notes
    ) values (
      p_event_id, p_plant_id, caller_id, 'photo', p_captured_at, p_photo_path,
      p_ai_analysis, p_weather, p_notes
    ) on conflict (id) do nothing
    returning * into saved_event;
    if found then
      return saved_event;
    end if;

    -- Another request may have committed while this INSERT was waiting.
    select * into saved_event from public.plant_events where id = p_event_id;
  end if;

  if not found
    or saved_event.plant_id is distinct from p_plant_id
    or saved_event.user_id is distinct from caller_id
    or saved_event.event_type is distinct from 'photo'
    or saved_event.created_at is distinct from p_captured_at
    or saved_event.photo_url is distinct from p_photo_path
    or saved_event.ai_analysis is distinct from p_ai_analysis
    or saved_event.weather is distinct from p_weather
    or saved_event.notes is distinct from p_notes then
    raise exception 'Check-in ID already used for a different action' using errcode = '22023';
  end if;
  return saved_event;
end;
$$;

revoke all on function public.record_photo_check_in(uuid, uuid, timestamptz, text, text, jsonb, text)
  from public, anon;
grant execute on function public.record_photo_check_in(uuid, uuid, timestamptz, text, text, jsonb, text)
  to authenticated;
