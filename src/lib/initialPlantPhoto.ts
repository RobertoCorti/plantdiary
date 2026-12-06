import { randomUUID } from "expo-crypto";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import type { Session } from "@supabase/supabase-js";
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

export async function readInitialPhoto(userId: string): Promise<PhotoDraft | null> {
  if (Platform.OS === "web") return null;
  const path = await SecureStore.getItemAsync(draftKey(userId));
  return path ? { path, uri: localPhotoUri(path) } : null;
}

async function removeLocalPhoto(draft: PhotoDraft): Promise<void> {
  await FileSystem.deleteAsync(draft.uri, { idempotent: true });
  await FileSystem.deleteAsync(draft.uri + ".json", { idempotent: true });
}

export async function clearInitialPhoto(userId: string): Promise<void> {
  const draft = await readInitialPhoto(userId);
  if (!draft) return;
  await removeLocalPhoto(draft);
  await SecureStore.deleteItemAsync(draftKey(userId));
}

export async function prepareInitialPhoto(
  userId: string, uri: string, webFile?: File
): Promise<PhotoDraft> {
  const source = webFile?.name ?? uri;
  const extension = source.split(/[?#]/, 1)[0].match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase() ?? "jpg";
  const path = `${userId}/${randomUUID()}.${extension}`;
  if (Platform.OS === "web") return { path, uri, webFile };

  const previous = await readInitialPhoto(userId);
  const draft = { path, uri: localPhotoUri(path) };
  await FileSystem.copyAsync({ from: uri, to: draft.uri });
  try {
    await SecureStore.setItemAsync(draftKey(userId), path);
  } catch (error) {
    await removeLocalPhoto(draft).catch(() => undefined);
    throw error;
  }
  if (previous) await removeLocalPhoto(previous).catch(() => undefined);
  return draft;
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

export async function uploadInitialPhoto(session: Session, draft: PhotoDraft, retry: boolean) {
  if (!draft.path.startsWith(session.user.id + "/")) {
    throw new Error("Sign in to the same account to finish uploading this photo.");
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
