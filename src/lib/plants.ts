import type { SupabaseClient } from "@supabase/supabase-js";
import type { Plant } from "../types";
import { log } from "./logger";
import { resumeInitialPhotoDiscards } from "./initialPlantPhoto";
import { resumePhotoCheckInDiscards } from "./photoCheckIn";

export async function resumeAllPlantPhotoCleanup(supabase: SupabaseClient, userId: string) {
  const initialDiscardsPending = await resumeInitialPhotoDiscards(supabase, userId);
  const checkInDiscardsPending = await resumePhotoCheckInDiscards(supabase, userId);
  const cleanupPending = await resumePlantPhotoCleanup(supabase, userId);
  return initialDiscardsPending || checkInDiscardsPending || cleanupPending;
}

export async function deletePlant(
  supabase: SupabaseClient,
  plant: Pick<Plant, "id" | "user_id">
): Promise<{ photoCleanupPending: boolean }> {
  await requireCurrentAccount(supabase, plant.user_id);
  const { error } = await withCleanupTimeout(supabase.rpc("delete_plant", { p_plant_id: plant.id }));
  if (error) throw error;
  // Only RPC errors mean deletion was not confirmed. Cleanup failure must not
  // invite another deletion or depend on the now-deleted timeline references.
  return { photoCleanupPending: await resumePlantPhotoCleanup(supabase, plant.user_id, plant.id) };
}

async function requireCurrentAccount(supabase: SupabaseClient, userId: string): Promise<void> {
  const { data, error } = await withCleanupTimeout(supabase.auth.getSession());
  if (error || data.session?.user.id !== userId) {
    throw new Error("Sign in to the same account to continue.");
  }
}

// A timed-out request may still complete remotely. Only the guarded RPC can
// acknowledge work, and its retries are safe after a lost/late response.
async function withCleanupTimeout<T>(request: PromiseLike<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(request),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Photo cleanup request timed out")), 10_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Returns true if cleanup remains pending or could not be confirmed.
 * Read queue identities before deleting any rows: offset paging
 * while acknowledging rows would skip work. Failed batches stay for next time
 * without blocking unrelated later batches in this pass.
 */
export async function resumePlantPhotoCleanup(
  supabase: SupabaseClient,
  userId: string,
  plantId?: string
): Promise<boolean> {
  let pending = false;
  try {
    const rows: { plant_id: string; object_path: string }[] = [];
    for (let offset = 0; ; offset += 100) {
      await requireCurrentAccount(supabase, userId);
      let query = supabase.from("plant_photo_cleanup")
        .select("plant_id, object_path").eq("user_id", userId);
      if (plantId) query = query.eq("plant_id", plantId);
      const { data, error } = await withCleanupTimeout(
        query.order("plant_id").order("object_path").range(offset, offset + 99)
      );
      if (error) throw error;
      if (!data) throw new Error("Cleanup could not be read");
      rows.push(...data);
      if (data.length < 100) break;
    }

    for (let offset = 0; offset < rows.length; offset += 100) {
      await requireCurrentAccount(supabase, userId);
      const batch = rows.slice(offset, offset + 100);
      const valid = batch.filter((row) => typeof row.plant_id === "string" &&
        typeof row.object_path === "string" &&
        row.object_path.startsWith(`${userId}/`) &&
        /^[^/]+\/[^/%?#]+$/.test(row.object_path) &&
        ![".", ".."].includes(row.object_path.split("/")[1]));
      if (valid.length !== batch.length) pending = true;
      if (!valid.length) continue;
      try {
        const paths = [...new Set(valid.map((row) => row.object_path))];
        const { error } = await withCleanupTimeout(
          supabase.storage.from("plant-photos").remove(paths)
        );
        if (error) throw error;
      } catch {
        pending = true;
        continue;
      }

      for (const row of valid) {
        // Stop on account change; a per-row failure must not block other rows.
        await requireCurrentAccount(supabase, userId);
        try {
          const { data: acknowledged, error } = await withCleanupTimeout(supabase.rpc(
            "acknowledge_plant_photo_cleanup",
            { p_plant_id: row.plant_id, p_object_path: row.object_path }
          ));
          if (error || acknowledged !== true) pending = true;
        } catch {
          pending = true;
        }
      }
    }
    // Another recovery pass can change offsets while we read, or new work can
    // arrive meanwhile. Never claim completion without checking the live queue.
    if (!pending) {
      await requireCurrentAccount(supabase, userId);
      let query = supabase.from("plant_photo_cleanup")
        .select("plant_id, object_path").eq("user_id", userId);
      if (plantId) query = query.eq("plant_id", plantId);
      const { data, error } = await withCleanupTimeout(query.range(0, 0));
      if (error || !data || data.length > 0) pending = true;
    }
  } catch {
    pending = true;
  }
  if (pending) log.warn("events", "Photo cleanup remains pending");
  return pending;
}
