import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import { Platform } from "react-native";
import type { AIPhotoAnalysisResult, Plant, PlantEvent, WeatherData } from "../types";
import { captureWeather } from "./events";
import { log } from "./logger";
import { uploadPlantPhoto } from "./plantPhotoUpload";

type AnalysisContext = {
  plant: Pick<Plant, "name" | "species">;
  previous_events: Pick<PlantEvent, "event_type" | "created_at" | "notes" | "ai_analysis">[];
};

type NewPhotoCheckIn = AnalysisContext & {
  uri: string;
  capturedAt?: string;
  notes?: string;
};

type PendingCheckIn = {
  id: string;
  plantId: string;
  capturedAt: string;
  photo: { path: string; uri: string };
  context: AnalysisContext;
  notes: string | null;
};

const inFlight = new Map<string, Promise<{ event: PlantEvent; analysis: AIPhotoAnalysisResult }>>();

function draftFile(userId: string, plantId: string): string {
  if (!FileSystem.documentDirectory) throw new Error("Local storage is unavailable.");
  return FileSystem.documentDirectory + `photo-check-in-${userId}-${plantId}.json`;
}

async function writeSnapshot(file: string, value: string): Promise<void> {
  const tempFile = file + ".tmp";
  await FileSystem.writeAsStringAsync(tempFile, value);
  await FileSystem.moveAsync({ from: tempFile, to: file });
}

async function readSnapshot(file: string): Promise<string | null> {
  if (!(await FileSystem.getInfoAsync(file)).exists) return null;
  return FileSystem.readAsStringAsync(file);
}

export async function hasPendingPhotoCheckIn(userId: string, plantId: string): Promise<boolean> {
  if (Platform.OS === "web") return false;
  return (await FileSystem.getInfoAsync(draftFile(userId, plantId))).exists;
}

async function createDraft(
  file: string, userId: string, plantId: string, input: NewPhotoCheckIn
): Promise<PendingCheckIn> {
  const id = randomUUID();
  const extension = input.uri.split(/[?#]/, 1)[0].match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "jpg";
  const name = `check-in-${id}.${extension}`;
  const pending: PendingCheckIn = {
    id,
    plantId,
    capturedAt: input.capturedAt ?? new Date().toISOString(),
    photo: { path: `${userId}/${name}`, uri: FileSystem.documentDirectory + name },
    context: { plant: input.plant, previous_events: input.previous_events },
    notes: input.notes?.trim() || null,
  };

  await FileSystem.copyAsync({ from: input.uri, to: pending.photo.uri });
  try {
    await writeSnapshot(file, JSON.stringify(pending));
  } catch (error) {
    await FileSystem.deleteAsync(pending.photo.uri, { idempotent: true }).catch(() => undefined);
    throw error;
  }
  return pending;
}

function readAnalysis(value: unknown): AIPhotoAnalysisResult {
  const analysis = value as Partial<AIPhotoAnalysisResult> | null;
  if (!analysis ||
    (analysis.status !== "healthy" && analysis.status !== "monitor" && analysis.status !== "concern") ||
    typeof analysis.observations !== "string" || !analysis.observations.trim() ||
    (analysis.recommended_action != null && typeof analysis.recommended_action !== "string")) {
    throw new Error("The photo analysis could not be read.");
  }
  return {
    status: analysis.status,
    observations: analysis.observations,
    recommended_action: analysis.recommended_action ?? null,
  };
}

async function analyzePhoto(session: Session, pending: PendingCheckIn): Promise<AIPhotoAnalysisResult> {
  const response = await fetch(`${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/analyze-plant`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${session.access_token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ ...pending.context, photo_path: pending.photo.path }),
  });
  if (!response.ok) {
    throw new Error(`Analysis failed (${response.status}): ${await response.text()}`);
  }
  return readAnalysis(await response.json());
}

async function saveCheckIn(
  supabase: SupabaseClient, userId: string, plantId: string, input?: NewPhotoCheckIn
) {
  const { data: { session }, error: sessionError } = await supabase.auth.getSession();
  if (sessionError || session?.user.id !== userId) {
    throw new Error("Sign in to the same account to finish this photo check-in.");
  }

  const file = draftFile(userId, plantId);
  const draft = await readSnapshot(file);
  const retry = draft !== null;
  const pending = draft === null ? null : JSON.parse(draft) as PendingCheckIn;
  if (pending && input) throw new Error("Resume the pending check-in before taking another photo.");
  let checkIn = pending;
  if (!checkIn) {
    if (!input) throw new Error("There is no pending photo check-in.");
    checkIn = await createDraft(file, userId, plantId, input);
  }

  // iOS moveAsync removes an existing destination before moving. Write each
  // stage to its own file so an interruption cannot remove the original draft.
  const snapshot = checkIn.photo.uri;
  const weatherFile = snapshot + ".weather.json";
  const analysisFile = snapshot + ".analysis.json";
  let weather: WeatherData | null = null;
  if (retry) {
    const savedWeather = await readSnapshot(weatherFile);
    if (savedWeather !== null) weather = JSON.parse(savedWeather) as WeatherData;
  } else {
    weather = await captureWeather(supabase, userId);
    if (weather !== null) await writeSnapshot(weatherFile, JSON.stringify(weather));
  }

  const authorization = `Bearer ${session.access_token}`;
  let serializedAnalysis = await readSnapshot(analysisFile);
  let analysis: AIPhotoAnalysisResult;
  if (serializedAnalysis !== null) {
    analysis = readAnalysis(JSON.parse(serializedAnalysis));
  } else {
    const { error } = await supabase.rpc("reserve_plant_photo", {
      p_object_path: checkIn.photo.path,
    }).setHeader("Authorization", authorization);
    if (error) throw error;

    await uploadPlantPhoto(session, checkIn.photo, retry);
    analysis = await analyzePhoto(session, checkIn);
    serializedAnalysis = JSON.stringify(analysis);
    await writeSnapshot(analysisFile, serializedAnalysis);
  }

  const { data, error } = await supabase.rpc("record_photo_check_in", {
    p_event_id: checkIn.id,
    p_plant_id: checkIn.plantId,
    p_captured_at: checkIn.capturedAt,
    p_photo_path: checkIn.photo.path,
    p_ai_analysis: serializedAnalysis,
    p_weather: weather,
    p_notes: checkIn.notes,
  }).single().setHeader("Authorization", authorization);
  if (error) throw error;

  const event = data as PlantEvent | null;
  if (event?.id !== checkIn.id || event.plant_id !== plantId || event.user_id !== userId ||
    event.event_type !== "photo" || event.photo_url !== checkIn.photo.path ||
    event.ai_analysis !== serializedAnalysis) {
    throw new Error("Could not confirm the photo check-in was saved.");
  }

  try {
    await FileSystem.deleteAsync(file, { idempotent: true });
    await Promise.all([snapshot, weatherFile, analysisFile].map(
      (path) => FileSystem.deleteAsync(path, { idempotent: true })
    ));
  } catch (error) {
    log.warn("storage", "Could not remove the local photo check-in draft after saving", error);
  }
  return { event, analysis };
}

export async function savePhotoCheckIn(
  supabase: SupabaseClient, userId: string, plantId: string, input?: NewPhotoCheckIn
): Promise<{ event: PlantEvent; analysis: AIPhotoAnalysisResult }> {
  if (Platform.OS === "web") throw new Error("Photo check-in recovery is available on mobile.");
  const key = draftFile(userId, plantId);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const request = saveCheckIn(supabase, userId, plantId, input).finally(() => inFlight.delete(key));
  inFlight.set(key, request);
  return request;
}
