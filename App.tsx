import { useEffect, useState } from "react";
import { NavigationContainer } from "@react-navigation/native";
import {
  createNativeStackNavigator,
  NativeStackScreenProps,
} from "@react-navigation/native-stack";
import { Session } from "@supabase/supabase-js";
import { Alert, AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import {
  useFonts,
  Spectral_400Regular,
  Spectral_500Medium,
  Spectral_600SemiBold,
  Spectral_400Regular_Italic,
} from "@expo-google-fonts/spectral";
import {
  HankenGrotesk_400Regular,
  HankenGrotesk_500Medium,
  HankenGrotesk_600SemiBold,
  HankenGrotesk_700Bold,
} from "@expo-google-fonts/hanken-grotesk";
import {
  IBMPlexMono_400Regular,
  IBMPlexMono_500Medium,
} from "@expo-google-fonts/ibm-plex-mono";
import { recoveryStateStorage, supabase } from "./src/lib/supabase";
import { completeAuthCallback } from "./src/lib/auth";
import {
  createOnboardingReplayState,
  loadOnboardingState,
  type OnboardingState,
} from "./src/lib/onboarding";
import { syncPushTokenIfAuthorized } from "./src/lib/notifications";
import { registerPushDevice } from "./src/lib/pushRegistration";
import { resumeAllPlantPhotoCleanup } from "./src/lib/plants";
import { onInitialPhotoDiscard } from "./src/lib/initialPlantPhoto";
import { onPhotoCheckInDiscard } from "./src/lib/photoCheckIn";
import { log } from "./src/lib/logger";
import { colors } from "./src/lib/theme";
import { BreathingMark } from "./src/components/BreathingMark";
import { SplashReveal } from "./src/components/SplashReveal";
import AuthScreen, { ResetPasswordScreen } from "./src/screens/AuthScreen";
import HomeScreen from "./src/screens/HomeScreen";
import AddPlantScreen from "./src/screens/AddPlantScreen";
import PlantProfileScreen from "./src/screens/PlantProfileScreen";
import PlantJournalScreen from "./src/screens/PlantJournalScreen";
import OnboardingScreen from "./src/screens/OnboardingScreen";
import SettingsScreen from "./src/screens/SettingsScreen";
import NotificationSettingsScreen from "./src/screens/NotificationSettingsScreen";
import FeedbackScreen from "./src/screens/FeedbackScreen";

SplashScreen.preventAutoHideAsync().catch(() => {
  /* already prevented */
});

export type RootStackParamList = {
  Home: undefined;
  AddPlant: undefined;
  PlantProfile: { plantId: string };
  PlantJournal: { plantId: string };
  Auth: undefined;
  Onboarding: undefined;
  OnboardingReplay: undefined;
  Settings: undefined;
  NotificationSettings: undefined;
  Feedback: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [recoveringPassword, setRecoveringPassword] = useState(false);
  const [loading, setLoading] = useState(true);
  const [onboardingState, setOnboardingState] = useState<OnboardingState | null>(null);
  const [onboardingLoading, setOnboardingLoading] = useState(false);
  const [onboardingUserId, setOnboardingUserId] = useState<string | null>(null);
  const [onboardingError, setOnboardingError] = useState(false);
  const [onboardingRetry, setOnboardingRetry] = useState(0);
  const [revealDone, setRevealDone] = useState(false);
  const [fontsLoaded, fontError] = useFonts({
    Spectral_400Regular,
    Spectral_500Medium,
    Spectral_600SemiBold,
    Spectral_400Regular_Italic,
    HankenGrotesk_400Regular,
    HankenGrotesk_500Medium,
    HankenGrotesk_600SemiBold,
    HankenGrotesk_700Bold,
    IBMPlexMono_400Regular,
    IBMPlexMono_500Medium,
  });

  useEffect(() => {
    if (fontError) log.error("app", "Font load failed", fontError.message);
  }, [fontError]);

  const fontsReady = fontsLoaded || !!fontError;

  // Hide the native splash as soon as fonts are ready so SplashReveal can take
  // over without a freeze on the native splash image.
  useEffect(() => {
    if (fontsReady) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [fontsReady]);

  useEffect(() => {
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      try {
        if (event === "PASSWORD_RECOVERY" && session) {
          setRecoveringPassword(true);
          await recoveryStateStorage.save(session.user.id);
        } else if (event === "INITIAL_SESSION" && session) {
          setRecoveringPassword((await recoveryStateStorage.read()) === session.user.id);
        } else if (event === "SIGNED_OUT") {
          await recoveryStateStorage.clear();
          setRecoveringPassword(false);
        }
      } catch {
        log.warn("auth", "Could not read or update saved password recovery state");
        if (session) setRecoveringPassword(true);
        else setRecoveringPassword(false);
      }
      setSession(session);
      if (event === "INITIAL_SESSION") setLoading(false);
    });

    return () => subscription.unsubscribe();
  }, []);

  useEffect(() => {
    let active = true;
    if (!session || recoveringPassword) {
      setOnboardingState(null);
      setOnboardingUserId(null);
      setOnboardingError(false);
      setOnboardingLoading(false);
      return;
    }
    setOnboardingLoading(true);
    setOnboardingError(false);
    loadOnboardingState(supabase, session.user.id)
      .then((state) => {
        if (!active) return;
        setOnboardingState(state);
        setOnboardingUserId(session.user.id);
        setOnboardingLoading(false);
      })
      .catch((error) => {
        if (!active) return;
        log.warn("onboarding", "Could not determine onboarding eligibility", error);
        setOnboardingUserId(session.user.id);
        setOnboardingError(true);
        setOnboardingLoading(false);
      });
    return () => {
      active = false;
    };
  }, [session?.user.id, onboardingRetry, recoveringPassword]);

  useEffect(() => {
    async function handleUrl(url: string) {
      try {
        await completeAuthCallback(supabase, url);
      } catch (error) {
        const message = error instanceof Error ? error.message : "The email link could not be opened.";
        log.warn("auth", "Email auth callback failed");
        Alert.alert("Email link problem", message);
      }
    }

    Linking.getInitialURL().then((url) => {
      if (url) handleUrl(url);
    });
    const subscription = Linking.addEventListener("url", ({ url }) => handleUrl(url));
    return () => subscription.remove();
  }, []);

  // Refresh an existing push authorization without prompting after login.
  useEffect(() => {
    if (!session || recoveringPassword) return;

    registerPushDevice(session.user.id, syncPushTokenIfAuthorized).catch(() => {
      log.warn("push", "Could not register this device for reminders");
    });
  }, [session?.user.id, recoveringPassword]);

  // Resume durable photo cleanup after login/restart and on foreground return.
  // Never block navigation on Storage availability.
  useEffect(() => {
    if (!session || recoveringPassword) return;
    const userId = session.user.id;
    let active = true;
    let running = false;
    let rerunRequested = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const resume = async () => {
      if (!active) return;
      if (running) {
        rerunRequested = true;
        return;
      }
      clearTimeout(retry);
      running = true;
      let pending = false;
      try {
        pending = await resumeAllPlantPhotoCleanup(supabase, userId);
      } finally {
        running = false;
        if (active && rerunRequested) {
          rerunRequested = false;
          void resume();
        } else if (active && pending) {
          retry = setTimeout(() => {
            if (AppState.currentState === "active") void resume();
          }, 30000);
        }
      }
    };
    const resumeForOwner = (ownerId: string) => {
      if (ownerId === userId) void resume();
    };
    const unsubscribeInitialDiscard = onInitialPhotoDiscard(resumeForOwner);
    const unsubscribeCheckInDiscard = onPhotoCheckInDiscard(resumeForOwner);
    void resume();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") void resume();
    });
    if (Platform.OS === "web") window.addEventListener("online", resume);
    return () => {
      active = false;
      clearTimeout(retry);
      subscription.remove();
      unsubscribeInitialDiscard();
      unsubscribeCheckInDiscard();
      if (Platform.OS === "web") window.removeEventListener("online", resume);
    };
  }, [session?.user.id, recoveringPassword]);

  // Native splash holds while fonts download.
  if (!fontsReady) return null;

  // SplashReveal: cream frond strokes onto forest, then wordmark settles in.
  if (!revealDone) {
    return <SplashReveal onDone={() => setRevealDone(true)} />;
  }

  if (session && recoveringPassword) {
    return <ResetPasswordScreen key={session.user.id} />;
  }

  // Splash finished before auth resolved — calm holding state.
  if (
    loading ||
    (session && (onboardingLoading || onboardingUserId !== session.user.id))
  ) {
    return (
      <View style={styles.splash}>
        <BreathingMark size={64} color={colors.forest} />
      </View>
    );
  }

  if (session && onboardingError) {
    return (
      <View style={styles.gateError}>
        <Text style={styles.gateErrorTitle}>Couldn't load your account</Text>
        <Text style={styles.gateErrorBody}>Check your connection and try again.</Text>
        <Pressable
          style={styles.gateRetryButton}
          onPress={() => setOnboardingRetry((value) => value + 1)}
        >
          <Text style={styles.gateRetryText}>Retry</Text>
        </Pressable>
      </View>
    );
  }

  const replayState = onboardingState
    ? createOnboardingReplayState(onboardingState)
    : null;

  return (
    <NavigationContainer>
      <StatusBar style="dark" />
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {session ? (
          onboardingState && !onboardingState.completedAt ? (
            <Stack.Screen name="Onboarding">
              {() => (
                <OnboardingScreen
                  session={session}
                  initialState={onboardingState}
                  onFinished={() =>
                    setOnboardingState((current) => ({
                      ...(current ?? onboardingState),
                      step: "done",
                      completedAt: current?.completedAt ?? new Date().toISOString(),
                      updatedAt: new Date().toISOString(),
                    }))
                  }
                />
              )}
            </Stack.Screen>
          ) : (
            <>
              <Stack.Screen name="Home">
                {(props: NativeStackScreenProps<RootStackParamList, "Home">) => (
                  <HomeScreen session={session} navigation={props.navigation} />
                )}
              </Stack.Screen>
              <Stack.Screen name="PlantProfile">
                {(props: NativeStackScreenProps<RootStackParamList, "PlantProfile">) => (
                  <PlantProfileScreen
                    session={session}
                    plantId={props.route.params.plantId}
                    navigation={props.navigation}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="PlantJournal">
                {(props: NativeStackScreenProps<RootStackParamList, "PlantJournal">) => (
                  <PlantJournalScreen
                    session={session}
                    plantId={props.route.params.plantId}
                    navigation={props.navigation}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="AddPlant" options={{ presentation: "modal" }}>
                {(props: NativeStackScreenProps<RootStackParamList, "AddPlant">) => (
                  <AddPlantScreen
                    session={session}
                    onPlantAdded={() => props.navigation.goBack()}
                    onClose={() => props.navigation.goBack()}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="Settings">
                {(props: NativeStackScreenProps<RootStackParamList, "Settings">) => (
                  <SettingsScreen
                    session={session}
                    navigation={props.navigation}
                  />
                )}
              </Stack.Screen>
              {replayState ? (
                <Stack.Screen name="OnboardingReplay">
                  {(
                    props: NativeStackScreenProps<RootStackParamList, "OnboardingReplay">
                  ) => (
                    <OnboardingScreen
                      session={session}
                      initialState={replayState}
                      replay
                      onFinished={() => props.navigation.goBack()}
                    />
                  )}
                </Stack.Screen>
              ) : null}
              <Stack.Screen name="NotificationSettings">
                {(
                  props: NativeStackScreenProps<
                    RootStackParamList,
                    "NotificationSettings"
                  >
                ) => (
                  <NotificationSettingsScreen
                    session={session}
                    navigation={props.navigation}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen name="Feedback">
                {(props: NativeStackScreenProps<RootStackParamList, "Feedback">) => (
                  <FeedbackScreen
                    session={session}
                    navigation={props.navigation}
                  />
                )}
              </Stack.Screen>
            </>
          )
        ) : (
          <Stack.Screen name="Auth" component={AuthScreen} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  splash: {
    flex: 1,
    backgroundColor: colors.paper,
    justifyContent: "center",
    alignItems: "center",
  },
  gateError: {
    flex: 1,
    backgroundColor: colors.paper,
    justifyContent: "center",
    paddingHorizontal: 28,
  },
  gateErrorTitle: {
    fontFamily: "Spectral_600SemiBold",
    fontSize: 26,
    lineHeight: 32,
    color: colors.ink,
    textAlign: "center",
  },
  gateErrorBody: {
    fontFamily: "HankenGrotesk_400Regular",
    fontSize: 15,
    lineHeight: 22,
    color: colors.bark,
    textAlign: "center",
    marginTop: 8,
  },
  gateRetryButton: {
    minHeight: 52,
    borderRadius: 14,
    backgroundColor: colors.forest,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 24,
  },
  gateRetryText: {
    fontFamily: "HankenGrotesk_600SemiBold",
    fontSize: 16,
    color: "#F1EFE4",
  },
});
