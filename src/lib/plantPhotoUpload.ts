import type { Session } from "@supabase/supabase-js";
import { Platform } from "react-native";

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

export async function uploadPlantPhoto(
  session: Session, photo: { path: string; uri: string; webFile?: File }, retry: boolean
) {
  if (!photo.path.startsWith(session.user.id + "/")) {
    throw new Error("Sign in to the same account to finish uploading this photo.");
  }
  if (retry && await photoExists(session, photo.path)) return;

  const formData = new FormData();
  const name = photo.path.split("/")[1];
  if (Platform.OS === "web") {
    if (!photo.webFile) throw new Error("Choose the photo again to upload it.");
    formData.append("file", photo.webFile, name);
  } else {
    const extension = name.split(".").pop();
    formData.append("file", {
      uri: photo.uri,
      name,
      type: `image/${extension === "jpg" ? "jpeg" : extension}`,
    } as unknown as Blob);
  }
  // POST can succeed remotely even when its response is lost.
  try {
    const status = await storageRequest(session, "POST", photo.path, formData);
    if (status >= 200 && status < 300) return;
  } catch {
    // Reconcile the outcome by checking the exact path reserved for this photo.
  }
  if (!await photoExists(session, photo.path)) throw new Error("Photo upload could not be confirmed.");
}
