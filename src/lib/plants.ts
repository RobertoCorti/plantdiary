import type { SupabaseClient } from "@supabase/supabase-js";
import type { Plant } from "../types";
import { log } from "./logger";
import { getHomeCoords } from "./location";
import { fetchWeather } from "./weather";

type NewPlant = Pick<Plant, "user_id" | "name"> & Partial<Pick<Plant,
  "species" | "location" | "photo_url" | "watering_frequency_days" | "last_watered_at"
>>;

export async function createPlant(supabase: SupabaseClient, input: NewPlant): Promise<Plant> {
  if (!input.name.trim()) throw new Error("Give your plant a name.");
  const { data, error } = await supabase.from("plants").insert({
    user_id: input.user_id,
    name: input.name.trim(),
    species: input.species?.trim() || null,
    location: input.location?.trim() || null,
    photo_url: input.photo_url || null,
    last_watered_at: input.last_watered_at ?? null,
    watering_frequency_days: input.watering_frequency_days ?? null,
  }).select("*").single();
  if (error) throw error;
  return data as Plant;
}

/** The plant ID also identifies its first photo event, making event retries safe. */
export async function saveInitialPlantPhoto(
  supabase: SupabaseClient, plant: Plant, aiAnalysis: string | null
): Promise<void> {
  if (!plant.photo_url) return;
  let weather = null;
  try {
    const coords = await getHomeCoords(supabase, plant.user_id);
    if (coords) weather = await fetchWeather(coords.lat, coords.lon);
  } catch (error) {
    log.warn("weather", "Initial photo weather unavailable", error);
  }
  const { error } = await supabase.from("plant_events").upsert({
    id: plant.id,
    plant_id: plant.id,
    user_id: plant.user_id,
    event_type: "photo",
    photo_url: plant.photo_url,
    ai_analysis: aiAnalysis,
    weather,
    created_at: plant.created_at,
  }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw error;
}

export async function deletePlant(
  supabase: SupabaseClient,
  plant: Pick<Plant, "id" | "user_id">
): Promise<{ photoCleanupPending: boolean }> {
  await requireCurrentAccount(supabase, plant.user_id);
  const { error } = await supabase.rpc("delete_plant", { p_plant_id: plant.id });
  if (error) throw error;
  // Only RPC errors mean deletion was not confirmed. Cleanup failure must not
  // invite another deletion or depend on the now-deleted timeline references.
  return { photoCleanupPending: await resumePlantPhotoCleanup(supabase, plant.user_id, plant.id) };
}

async function requireCurrentAccount(supabase: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await supabase.auth.getSession();
  if (error || data.session?.user.id !== userId) {
    throw new Error("Sign in to the same account to continue.");
  }
}

/** Returns true if cleanup remains pending or could not be confirmed.
 * Queue rows are durable on the server, so a new app session can resume them.
 * Storage remove is repeatable, including when a previous response was lost.
 */
export async function resumePlantPhotoCleanup(
  supabase: SupabaseClient,
  userId: string,
  plantId?: string
): Promise<boolean> {
  try {
    // Bound each pass; a large backlog can continue on the next foreground/login.
    for (let batch = 0; batch < 10; batch++) {
      await requireCurrentAccount(supabase, userId);
      let query = supabase.from("plant_photo_cleanup")
        .select("plant_id, object_path").eq("user_id", userId);
      if (plantId) query = query.eq("plant_id", plantId);
      const { data, error } = await query.order("plant_id").order("object_path").limit(100);
      if (error) throw error;
      if (!data) throw new Error("Cleanup could not be read");
      if (data.length === 0) return false;
      if (data.some((row) => typeof row.plant_id !== "string" ||
        typeof row.object_path !== "string" ||
        !row.object_path.startsWith(`${userId}/`) ||
        !/^[^/]+\/[^/%?#]+$/.test(row.object_path) ||
        [".", ".."].includes(row.object_path.split("/")[1]))) {
        throw new Error("Invalid cleanup references");
      }

      await requireCurrentAccount(supabase, userId);
      const paths = [...new Set(data.map((row) => row.object_path as string))];
      const { error: storageError } = await supabase.storage.from("plant-photos").remove(paths);
      if (storageError) throw storageError;

      // Storage can return success for a partial/empty deletion. The database
      // independently verifies absence before removing each exact queue row.
      let pending = false;
      for (const row of data) {
        await requireCurrentAccount(supabase, userId);
        const { data: acknowledged, error: ackError } = await supabase.rpc(
          "acknowledge_plant_photo_cleanup",
          { p_plant_id: row.plant_id, p_object_path: row.object_path }
        );
        if (ackError) throw ackError;
        if (typeof acknowledged !== "boolean") throw new Error("Cleanup could not be confirmed");
        if (!acknowledged) pending = true;
      }
      if (pending) return true;
    }
  } catch {
    log.warn("events", "Photo cleanup remains pending");
  }
  return true;
}
