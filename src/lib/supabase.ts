import { createClient } from "@supabase/supabase-js";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

const SecureStoreAdapter = {
  getItem: (key: string) => SecureStore.getItemAsync(key),
  setItem: (key: string, value: string) => SecureStore.setItemAsync(key, value),
  removeItem: (key: string) => SecureStore.deleteItemAsync(key),
};

const recoveryKey = "plantdiary-password-recovery";

export const recoveryStateStorage = {
  read: () => Platform.OS === "web"
    ? globalThis.localStorage.getItem(recoveryKey)
    : SecureStoreAdapter.getItem(recoveryKey),
  save: (userId: string) => Platform.OS === "web"
    ? globalThis.localStorage.setItem(recoveryKey, userId)
    : SecureStoreAdapter.setItem(recoveryKey, userId),
  clear: () => Platform.OS === "web"
    ? globalThis.localStorage.removeItem(recoveryKey)
    : SecureStoreAdapter.removeItem(recoveryKey),
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: Platform.OS === "web" ? undefined : SecureStoreAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
    flowType: "pkce",
  },
});
