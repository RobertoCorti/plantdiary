import { randomUUID } from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type { AIIdentificationResult } from "../types";

type PhotoDraft = {
  path: string;
  uri: string;
  webFile?: File;
};

function draftKey(userId: string): string {
  return `plantdiary.initial-photo.${userId}`;
}

function localPhotoUri(path: string): string {
  if (!FileSystem.documentDirectory) throw new Error("Local storage is unavailable.");
  return FileSystem.documentDirectory + "initial-photo-" + path.replace("/", "-");
}

const localActions = new Map<string, Promise<unknown>>();
const discardListeners = new Set<(userId: string) => void>();

export function onInitialPhotoDiscard(listener: (userId: string) => void): () => void {
  discardListeners.add(listener);
  return () => { discardListeners.delete(listener); };
}

function withLocalPhotoLock<T>(userId: string, action: () => Promise<T>): Promise<T> {
  const previous = localActions.get(userId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(action);
  localActions.set(userId, next);
  return next.finally(() => {
    if (localActions.get(userId) === next) localActions.delete(userId);
  });
}

function discardPrefix(userId: string): string {
  return `plantdiary.discard-initial-photo.${userId}.`;
}

function discardKey(userId: string, path: string): string | null {
  const [owner, name, extra] = path.split("/");
  if (owner !== userId || extra !== undefined ||
    !/^initial-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.[a-z0-9]+$/.test(name)) {
    return null;
  }
  return discardPrefix(userId) + name;
}

function discardFile(key: string): string {
  if (!FileSystem.documentDirectory) throw new Error("Local storage is unavailable.");
  return FileSystem.documentDirectory + key;
}

async function selectedPhoto(userId: string): Promise<PhotoDraft | null> {
  if (Platform.OS === "web") return null;
  const path = await SecureStore.getItemAsync(draftKey(userId));
  return path ? { path, uri: localPhotoUri(path) } : null;
}

export function readInitialPhoto(userId: string): Promise<PhotoDraft | null> {
  return withLocalPhotoLock(userId, async () => {
    const draft = await selectedPhoto(userId);
    if (draft) {
      const key = discardKey(userId, draft.path);
      if (key && (await FileSystem.getInfoAsync(discardFile(key))).exists) {
        await releaseSelection(userId, draft);
        return null;
      }
    }
    return draft;
  });
}

async function removeLocalPhoto(draft: PhotoDraft): Promise<void> {
  await FileSystem.deleteAsync(draft.uri, { idempotent: true });
  await FileSystem.deleteAsync(draft.uri + ".json", { idempotent: true });
}

async function releaseSelection(userId: string, draft: PhotoDraft): Promise<void> {
  await removeLocalPhoto(draft);
  await SecureStore.deleteItemAsync(draftKey(userId));
}

async function recordDiscard(userId: string, path: string): Promise<void> {
  const key = discardKey(userId, path);
  if (!key) return;
  if (Platform.OS === "web") localStorage.setItem(key, "1");
  else await FileSystem.writeAsStringAsync(discardFile(key), "1");
  discardListeners.forEach((listener) => listener(userId));
}

export function discardInitialPhoto(userId: string, path: string): Promise<void> {
  return withLocalPhotoLock(userId, async () => {
    await recordDiscard(userId, path);
    const draft = await selectedPhoto(userId);
    if (draft?.path === path) await releaseSelection(userId, draft).catch(() => undefined);
  });
}

export function clearInitialPhoto(userId: string, retainedPath: string | null): Promise<void> {
  return withLocalPhotoLock(userId, async () => {
    const draft = await selectedPhoto(userId);
    if (!draft) return;
    if (draft.path !== retainedPath) await recordDiscard(userId, draft.path);
    await releaseSelection(userId, draft);
  });
}

export async function prepareInitialPhoto(
  userId: string, uri: string, webFile?: File
): Promise<PhotoDraft> {
  const source = webFile?.name ?? uri;
  const extension = source.split(/[?#]/, 1)[0].match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "jpg";
  const path = `${userId}/initial-${randomUUID()}.${extension}`;
  if (Platform.OS === "web") return { path, uri, webFile };

  return withLocalPhotoLock(userId, async () => {
    const previous = await selectedPhoto(userId);
    const draft = { path, uri: localPhotoUri(path) };
    await FileSystem.copyAsync({ from: uri, to: draft.uri });
    try {
      if (previous) await recordDiscard(userId, previous.path);
      await SecureStore.setItemAsync(draftKey(userId), path);
    } catch (error) {
      await removeLocalPhoto(draft).catch(() => undefined);
      throw error;
    }
    if (previous) await removeLocalPhoto(previous).catch(() => undefined);
    return draft;
  });
}

export async function resumeInitialPhotoDiscards(supabase: SupabaseClient, userId: string) {
  const prefix = discardPrefix(userId);
  let pending = false;
  try {
    const keys = Platform.OS === "web"
      ? Object.keys(localStorage)
      : await FileSystem.readDirectoryAsync(discardFile(""));
    for (const key of keys.filter((entry) => entry.startsWith(prefix))) {
      const path = `${userId}/${key.slice(prefix.length)}`;
      if (discardKey(userId, path) !== key) continue;
      try {
        await withLocalPhotoLock(userId, async () => {
          const draft = await selectedPhoto(userId);
          if (draft?.path === path) await releaseSelection(userId, draft);
        });
        const { data: { session }, error: sessionError } = await supabase.auth.getSession();
        if (sessionError || session?.user.id !== userId) return true;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        try {
          // Reserve first so a delayed reservation cannot slip in after a
          // discard of a path that did not have a row yet.
          const { error: reserveError } = await supabase.rpc("reserve_initial_plant_photo", {
            p_object_path: path,
          }).setHeader("Authorization", `Bearer ${session.access_token}`).abortSignal(controller.signal);
          // A prior discard already closed this well-formed, caller-owned path.
          if (reserveError && reserveError.code !== "22023") {
            pending = true;
            continue;
          }
          const { data, error } = await supabase.rpc("discard_initial_plant_photo", {
            p_object_path: path,
          }).setHeader("Authorization", `Bearer ${session.access_token}`).abortSignal(controller.signal);
          if (error || typeof data !== "boolean") {
            pending = true;
            continue;
          }
          // A referenced photo is deliberately retained by the server.
          if (Platform.OS === "web") localStorage.removeItem(key);
          else await FileSystem.deleteAsync(discardFile(key), { idempotent: true });
        } finally {
          clearTimeout(timer);
        }
      } catch {
        pending = true;
      }
    }
  } catch {
    pending = true;
  }
  return pending;
}

function storageRequest(session: Session, method: "HEAD" | "POST", path: string, body?: FormData) {
  return new Promise<number>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
    xhr.open(method, `${url}/storage/v1/object/plant-photos/${path}`);
    xhr.setRequestHeader("Authorization", `Bearer ${session.access_token}`);
    xhr.setRequestHeader("apikey", process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!);
    if (method === "POST") xhr.setRequestHeader("x-upsert", "false");
    xhr.timeout = 30000;
    xhr.onload = () => resolve(xhr.status);
    xhr.ontimeout = () => reject(new Error("Photo request timed out."));
    xhr.onerror = () => reject(new Error("Photo network request failed."));
    xhr.send(body);
  });
}

async function photoExists(session: Session, path: string): Promise<boolean> {
  const status = await storageRequest(session, "HEAD", path);
  if (status >= 200 && status < 300) return true;
  // Storage uses 400 or 404 for a missing object on this endpoint.
  if (status === 400 || status === 404) return false;
  throw new Error("Could not check the uploaded photo.");
}

export async function uploadInitialPhoto(
  supabase: SupabaseClient, session: Session, draft: PhotoDraft, retry: boolean
) {
  if (!draft.path.startsWith(session.user.id + "/")) {
    throw new Error("Sign in to the same account to finish uploading this photo.");
  }
  if (discardKey(session.user.id, draft.path)) {
    const { error } = await supabase.rpc("reserve_initial_plant_photo", {
      p_object_path: draft.path,
    }).setHeader("Authorization", `Bearer ${session.access_token}`);
    if (error) throw error;
  }
  if (retry && await photoExists(session, draft.path)) return;

  const formData = new FormData();
  const name = draft.path.split("/")[1];
  if (Platform.OS === "web") {
    if (!draft.webFile) throw new Error("Choose the photo again to upload it.");
    formData.append("file", draft.webFile, name);
  } else {
    const extension = name.split(".").pop();
    formData.append("file", {
      uri: draft.uri,
      name,
      type: `image/${extension === "jpg" ? "jpeg" : extension}`,
    } as unknown as Blob);
  }
  // POST can succeed remotely even when its response is lost.
  try {
    const status = await storageRequest(session, "POST", draft.path, formData);
    if (status >= 200 && status < 300) return;
  } catch {
    // Reconcile the outcome by checking the exact path reserved for this photo.
  }
  if (!await photoExists(session, draft.path)) throw new Error("Photo upload could not be confirmed.");
}

export type PhotoIdentification = { analysis: AIIdentificationResult | null };

export async function readPhotoIdentification(draft: PhotoDraft): Promise<PhotoIdentification | null> {
  if (Platform.OS === "web") return null;
  const resultUri = draft.uri + ".json";
  if (!(await FileSystem.getInfoAsync(resultUri)).exists) return null;
  try {
    return JSON.parse(await FileSystem.readAsStringAsync(resultUri)) as PhotoIdentification;
  } catch {
    return null;
  }
}

export async function savePhotoIdentification(draft: PhotoDraft, result: PhotoIdentification) {
  if (Platform.OS !== "web") {
    await FileSystem.writeAsStringAsync(draft.uri + ".json", JSON.stringify(result));
  }
}
