import * as Device from "expo-device";
import * as SecureStore from "expo-secure-store";
import Constants from "expo-constants";
import { Platform } from "react-native";
import { syncPushTokenIfAuthorized } from "./notifications";
import { supabase } from "./supabase";

const deviceTokenKey = "plantdiary-device-push-token";
const supportsPush = () =>
  Platform.OS !== "web" && Device.isDevice && Constants.appOwnership !== "expo";
let pending: Promise<unknown> = Promise.resolve();

function inOrder<T>(action: () => Promise<T>): Promise<T> {
  const result = pending.then(action);
  pending = result.catch(() => {});
  return result;
}

async function isCurrentAccount(userId: string): Promise<boolean> {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session?.user.id === userId;
}

export function registerPushDevice(userId: string, getToken: () => Promise<string | null>) {
  return inOrder(async () => {
    if (!(await isCurrentAccount(userId))) return;
    const token = await getToken();
    if (!token || !(await isCurrentAccount(userId))) return;
    await SecureStore.setItemAsync(deviceTokenKey, token);
    const { error } = await supabase.from("profiles").upsert(
      { id: userId, push_token: token },
      { onConflict: "id" },
    );
    if (error) throw error;
  });
}

export function signOutAndDetachPush(userId: string) {
  return inOrder(async () => {
    if (!(await isCurrentAccount(userId))) return;
    if (supportsPush()) {
      const { data, error } = await supabase.from("profiles")
        .select("push_token").eq("id", userId).maybeSingle();
      if (error) throw error;
      if (data?.push_token) {
        const savedToken = await SecureStore.getItemAsync(deviceTokenKey);
        const token = savedToken ?? await syncPushTokenIfAuthorized();
        if (!token) throw new Error("Could not identify this device's push token");
        if (data.push_token === token) {
          const { error: updateError } = await supabase.from("profiles")
            .update({ push_token: null }).eq("id", userId).eq("push_token", token);
          if (updateError) throw updateError;
        }
      }
    }

    const { error } = await supabase.auth.signOut({ scope: "local" });
    if (error) throw error;
  });
}
