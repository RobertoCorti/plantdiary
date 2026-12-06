import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import type { Plant, WeatherData } from "../types";
import { captureWeather } from "./events";
import { clearInitialPhoto } from "./initialPlantPhoto";

type NewPlant = Pick<Plant, "name" | "species" | "location" | "photo_url"
  | "watering_frequency_days" | "last_watered_at"> & { aiAnalysis: string | null };

type PendingPlant = {
  p_plant_id: string;
  p_name: string;
  p_species: string | null;
  p_location: string | null;
  p_photo_path: string | null;
  p_watering_frequency_days: number | null;
  p_last_watered_at: string | null;
  p_ai_analysis: string | null;
  p_weather: WeatherData | null;
};

const inFlight = new Map<string, Promise<Plant>>();

function pendingKey(userId: string): string {
  return `plantdiary.pending-plant.${userId}.json`;
}

function pendingFile(key: string): string {
  if (!FileSystem.documentDirectory) throw new Error("Local storage is unavailable.");
  return FileSystem.documentDirectory + key;
}

async function readPendingPlant(userId: string): Promise<PendingPlant | null> {
  const key = pendingKey(userId);
  let value: string | null;
  if (Platform.OS === "web") {
    value = localStorage.getItem(key);
  } else {
    const file = pendingFile(key);
    value = (await FileSystem.getInfoAsync(file)).exists
      ? await FileSystem.readAsStringAsync(file)
      : null;
  }
  if (value === null) return null;
  const pending: PendingPlant = JSON.parse(value);
  if (!pending || typeof pending.p_plant_id !== "string" ||
    typeof pending.p_name !== "string" || !pending.p_name.trim()) {
    throw new Error("Could not read the pending plant.");
  }
  return pending;
}

export async function pendingPlantName(userId: string): Promise<string | null> {
  await inFlight.get(userId)?.catch(() => undefined);
  return (await readPendingPlant(userId))?.p_name ?? null;
}

async function persistPendingPlant(userId: string, pending: PendingPlant): Promise<void> {
  const key = pendingKey(userId);
  const value = JSON.stringify(pending);
  if (Platform.OS === "web") {
    localStorage.setItem(key, value);
    return;
  }
  const file = pendingFile(key);
  await FileSystem.writeAsStringAsync(file + ".tmp", value);
  await FileSystem.moveAsync({ from: file + ".tmp", to: file });
}

async function savePlant(
  supabase: SupabaseClient, userId: string, input?: NewPlant
): Promise<Plant> {
  let pending = await readPendingPlant(userId);
  if (!pending) {
    if (!input?.name.trim()) throw new Error("Give your plant a name.");
    pending = {
      p_plant_id: randomUUID(),
      p_name: input.name.trim(),
      p_species: input.species?.trim() || null,
      p_location: input.location?.trim() || null,
      p_photo_path: input.photo_url,
      p_watering_frequency_days: input.watering_frequency_days,
      p_last_watered_at: input.last_watered_at,
      p_ai_analysis: input.photo_url ? input.aiAnalysis : null,
      p_weather: input.photo_url ? await captureWeather(supabase, userId) : null,
    };
    await persistPendingPlant(userId, pending);
  }

  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || session?.user.id !== userId) {
    throw new Error("Sign in to the same account to finish adding this plant.");
  }
  // The pending plant now owns the remote reference. Clear the photo selection
  // before submission so it can't appear on the next plant after a lost response.
  await clearInitialPhoto(userId, pending.p_photo_path);
  // Use the checked session even if the global client switches accounts mid-request.
  const { data, error } = await supabase.rpc("create_plant_with_initial_event", pending)
    .single()
    .setHeader("Authorization", `Bearer ${session.access_token}`);
  if (error) throw error;
  const plant = data as Plant | null;
  if (plant?.id !== pending.p_plant_id || plant.user_id !== userId) {
    throw new Error("Could not confirm the plant was saved.");
  }

  const key = pendingKey(userId);
  if (Platform.OS === "web") localStorage.removeItem(key);
  else await FileSystem.deleteAsync(pendingFile(key), { idempotent: true });
  return plant;
}

export function savePlantCreation(
  supabase: SupabaseClient, userId: string, input?: NewPlant
): Promise<Plant> {
  const existing = inFlight.get(userId);
  if (existing) return existing;
  const request = savePlant(supabase, userId, input).finally(() => inFlight.delete(userId));
  inFlight.set(userId, request);
  return request;
}
