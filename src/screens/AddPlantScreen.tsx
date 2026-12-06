import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Session } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";
import {
  colors,
  fonts,
  radius,
  spacing,
  typography,
} from "../lib/theme";
import { ConfidenceBar } from "../components/ConfidenceBar";
import { EyebrowLabel } from "../components/EyebrowLabel";
import { LastWateredField } from "../components/LastWateredField";
import { BreathingMark } from "../components/BreathingMark";
import { EventIcon } from "../components/EventIcon";
import { pendingPlantName, savePlantCreation } from "../lib/plantCreation";
import {
  discardInitialPhoto,
  prepareInitialPhoto,
  readInitialPhoto,
  readPhotoIdentification,
  savePhotoIdentification,
  uploadInitialPhoto,
} from "../lib/initialPlantPhoto";
import type { Plant, AIIdentificationResult } from "../types";

type Props = {
  session: Session;
  onPlantAdded: (plant: Plant) => void | Promise<void>;
  onClose: (savedPlant?: Plant) => void;
  mode?: "default" | "onboarding";
  tabBarHeight?: number;
};

type Step = "identifying" | "details" | "saving";
type PhotoDraft = Awaited<ReturnType<typeof prepareInitialPhoto>>;

const CONFIDENCE_FILL: Record<AIIdentificationResult["confidence"], number> = {
  low: 28,
  medium: 62,
  high: 92,
};

export default function AddPlantScreen({
  session,
  onPlantAdded,
  onClose,
  mode = "default",
  tabBarHeight,
}: Props) {
  const [step, setStep] = useState<Step>("details");
  const [photoDraft, setPhotoDraft] = useState<PhotoDraft | null>(null);
  const imageUri = photoDraft?.uri;
  const choosingPhoto = useRef(false);
  const uploadingPhoto = useRef(false);
  const restoredPhotoAccount = useRef<string | null>(null);
  const latestSession = useRef(session);
  const [photoPath, setPhotoPath] = useState<string | null>(null);
  const [aiResult, setAiResult] = useState<AIIdentificationResult | null>(null);
  const [nickname, setNickname] = useState("");
  const [species, setSpecies] = useState("");
  const [speciesEdited, setSpeciesEdited] = useState(false);
  const [pendingName, setPendingName] = useState<string | null>(null);
  const [checkingPending, setCheckingPending] = useState(true);
  const [pendingReadFailed, setPendingReadFailed] = useState(false);
  const [pendingCheck, setPendingCheck] = useState(0);
  const [confirmedPlant, setConfirmedPlant] = useState<Plant | null>(null);
  const activeAccount = useRef<string | null>(null);
  const saving = useRef(false);
  const [lastWateredAt, setLastWateredAt] = useState<string | null>(null);
  const [location, setLocation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [nameFocused, setNameFocused] = useState(false);
  const insets = useSafeAreaInsets();

  const careSuggestion = speciesEdited ? null : aiResult;
  const isOnboarding = mode === "onboarding";
  const tabBarClearance = tabBarHeight === undefined ? undefined : {
    paddingBottom: spacing.xxl + tabBarHeight,
  };

  useEffect(() => {
    latestSession.current = session;
  }, [session]);

  const uploadAndIdentify = useCallback(async (draft: PhotoDraft, retry: boolean) => {
    if (uploadingPhoto.current) return;
    uploadingPhoto.current = true;
    const currentSession = latestSession.current;
    const userId = currentSession.user.id;
    setStep("identifying");
    setError(null);
    let uploaded = false;
    try {
      await uploadInitialPhoto(supabase, currentSession, draft, retry);
      if (activeAccount.current !== userId) return;
      uploaded = true;
      setPhotoPath(draft.path);

      let result = await readPhotoIdentification(draft);
      if (!result) {
        const response = await fetch(
          `${process.env.EXPO_PUBLIC_SUPABASE_URL}/functions/v1/identify-plant`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${currentSession.access_token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ photo_path: draft.path }),
          }
        );
        result = { analysis: response.ok ? await response.json() as AIIdentificationResult : null };
        await savePhotoIdentification(draft, result).catch(() => undefined);
      }

      if (activeAccount.current !== userId) return;
      if (result.analysis) {
        setAiResult(result.analysis);
        setSpecies(`${result.analysis.common_name} (${result.analysis.species})`);
        setSpeciesEdited(false);
      } else {
        setError("Your photo is attached. You can save without identification.");
      }
    } catch {
      if (activeAccount.current !== userId) return;
      setError(uploaded
        ? "Your photo is attached. You can save without identification."
        : "Photo upload could not be confirmed. Retry the upload or save without the photo.");
    } finally {
      uploadingPhoto.current = false;
      if (activeAccount.current === userId) setStep("details");
    }
  }, []);

  useEffect(() => {
    let current = true;
    const userId = session.user.id;
    activeAccount.current = userId;
    setCheckingPending(true);

    async function restoreDraft() {
      try {
        const pending = await pendingPlantName(userId);
        if (!current) return;
        setPendingName(pending);
        setPendingReadFailed(false);
        if (!pending && restoredPhotoAccount.current !== userId) {
          const draft = await readInitialPhoto(userId);
          if (!current) return;
          restoredPhotoAccount.current = userId;
          if (!draft) return;
          setPhotoDraft(draft);
          setCheckingPending(false);
          await uploadAndIdentify(draft, true);
        }
      } catch {
        if (current) setPendingReadFailed(true);
      } finally {
        if (current) setCheckingPending(false);
      }
    }

    void restoreDraft();
    return () => {
      current = false;
      activeAccount.current = null;
    };
  }, [session.user.id, pendingCheck, uploadAndIdentify]);

  function editSpecies(value: string) {
    setSpecies(value);
    setSpeciesEdited(true);
  }

  async function removeSelectedPhoto(userId: string) {
    if (!photoDraft) return;
    await discardInitialPhoto(userId, photoDraft.path);
    if (activeAccount.current === userId) {
      setPhotoPath(null);
      setAiResult(null);
      setPhotoDraft(null);
      if (aiResult && !speciesEdited) setSpecies("");
      setError(null);
    }
  }

  async function handleRemovePhoto() {
    if (choosingPhoto.current || uploadingPhoto.current || saving.current) return;
    choosingPhoto.current = true;
    try {
      await removeSelectedPhoto(session.user.id);
    } catch {
      setError("Could not remove the photo. Try again.");
    } finally {
      choosingPhoto.current = false;
    }
  }

  async function pickImage(useCamera: boolean) {
    if (choosingPhoto.current || uploadingPhoto.current || saving.current) return;
    choosingPhoto.current = true;
    const userId = session.user.id;
    try {
      if (useCamera) {
        const { status } = await ImagePicker.requestCameraPermissionsAsync();
        if (status !== "granted") {
          Alert.alert(
            "Camera permission required",
            "Please enable camera access in your device settings to take photos."
          );
          return;
        }
      }

      const pickerFn = useCamera
        ? ImagePicker.launchCameraAsync
        : ImagePicker.launchImageLibraryAsync;

      const result = await pickerFn({
        mediaTypes: ["images"],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
      });

      const asset = result.assets?.[0];
      if (!result.canceled && asset && activeAccount.current === userId) {
        await removeSelectedPhoto(userId);
        if (activeAccount.current !== userId) return;
        const draft = await prepareInitialPhoto(userId, asset.uri, asset.file);
        if (activeAccount.current !== userId) return;
        setPhotoPath(null);
        setAiResult(null);
        setPhotoDraft(draft);
        await uploadAndIdentify(draft, false);
      }
    } catch {
      if (activeAccount.current === userId) {
        setError("Could not prepare the photo. You can still add the plant.");
      }
    } finally {
      choosingPhoto.current = false;
    }
  }

  function choosePhotoSource() {
    Alert.alert("Add photo", "Choose where your first photo comes from.", [
      { text: "Take photo", onPress: () => pickImage(true) },
      { text: "Choose from gallery", onPress: () => pickImage(false) },
      { text: "Cancel", style: "cancel" },
    ]);
  }

  async function savePlant() {
    if (saving.current || choosingPhoto.current || uploadingPhoto.current) return;
    if (!pendingName && !confirmedPlant && !nickname.trim()) {
      Alert.alert("Name required", "Give your plant a nickname.");
      return;
    }

    saving.current = true;
    const userId = session.user.id;
    setStep("saving");
    setError(null);

    try {
      if (!pendingName && !confirmedPlant && photoDraft && !photoPath) {
        await removeSelectedPhoto(userId);
      }
      const plant = confirmedPlant ?? await savePlantCreation(supabase, userId, pendingName ? undefined : {
        name: nickname,
        species,
        location,
        photo_url: photoPath,
        last_watered_at: lastWateredAt,
        watering_frequency_days: careSuggestion?.watering_frequency_days ?? null,
        aiAnalysis: aiResult ? JSON.stringify(aiResult) : null,
      });
      if (activeAccount.current !== userId) return;
      setConfirmedPlant(plant);
      try {
        await onPlantAdded(plant);
      } catch {
        if (activeAccount.current === userId) setError("Your plant is saved. Try continuing again.");
      }
    } catch {
      if (activeAccount.current !== userId) return;
      setError("Plant save could not be confirmed. Try again to finish the same save.");
      setPendingCheck((check) => check + 1);
    } finally {
      saving.current = false;
      if (activeAccount.current === userId) setStep("details");
    }
  }

  if (checkingPending || step === "identifying" || step === "saving") {
    return (
      <View style={[styles.centered, tabBarClearance]}>
        <BreathingMark size={64} color={colors.forest} />
        <Text style={styles.loadingText}>
          {checkingPending ? "Checking for a pending plant…" : step === "identifying"
            ? "Identifying your plant…"
            : "Saving…"}
        </Text>
        {imageUri && (
          <Image source={{ uri: imageUri }} style={styles.previewSmall} />
        )}
      </View>
    );
  }

  if (pendingReadFailed || pendingName || confirmedPlant) {
    return (
      <View style={[styles.centered, tabBarClearance]}>
        <Text style={styles.title}>
          {confirmedPlant?.name ?? pendingName ?? "Add a plant"}
        </Text>
        <Text style={styles.subtitle}>
          {pendingReadFailed
            ? "Couldn't check for a pending plant. Try again."
            : confirmedPlant ? "Your plant is saved." : "Finish adding your plant."}
        </Text>
        {error && <Text style={styles.errorText}>{error}</Text>}
        <Pressable
          accessibilityRole="button"
          style={styles.primaryButton}
          onPress={pendingReadFailed ? () => setPendingCheck((check) => check + 1) : savePlant}
        >
          <Text style={styles.primaryButtonText}>
            {pendingReadFailed ? "Try again" : confirmedPlant ? "Continue" : "Finish saving"}
          </Text>
        </Pressable>
        <Pressable style={styles.cancelButton} onPress={() => onClose(confirmedPlant ?? undefined)}>
          <Text style={styles.cancelButtonText}>Later</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" && tabBarHeight === undefined ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          tabBarClearance,
          isOnboarding && styles.onboardingScrollContent,
          isOnboarding && {
            paddingTop: insets.top + spacing.sm,
            paddingBottom: Math.max(insets.bottom, spacing.xxl),
          },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {isOnboarding && (
          <View style={styles.onboardingHeader}>
            <Pressable
              accessibilityRole="button"
              style={styles.headerAction}
              onPress={() => onClose()}
            >
              <Text style={styles.headerActionText}>Later</Text>
            </Pressable>
          </View>
        )}
        <Text style={styles.title}>
          {isOnboarding ? "Add your first plant" : "Add a plant"}
        </Text>
        <Text style={styles.subtitle}>
          {isOnboarding
            ? "Only the name is required. Everything else can wait, or come from a photo later."
            : "Only the name is required. Add a photo if you'd like help identifying your plant."}
        </Text>
        {isOnboarding && (
          <View style={styles.photoRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Add an optional plant photo"
              style={styles.photoSlot}
              onPress={choosePhotoSource}
            >
              {imageUri ? (
                <Image source={{ uri: imageUri }} style={styles.photoSlotImage} />
              ) : (
                <>
                  <EventIcon type="photo" size={38} />
                  <Text style={styles.photoSlotLabel}>ADD PHOTO</Text>
                </>
              )}
            </Pressable>
            <Text style={styles.photoHelp}>
              A first photo starts the growth timeline. Optional.
            </Text>
          </View>
        )}
        <EyebrowLabel>Name</EyebrowLabel>
        <TextInput
          accessibilityLabel="Plant name"
          style={[
            styles.input,
            isOnboarding && styles.onboardingNameInput,
            isOnboarding && nameFocused && styles.onboardingNameInputFocused,
          ]}
          placeholder="e.g. Giorgio"
          placeholderTextColor={colors.muted}
          value={nickname}
          onChangeText={setNickname}
          autoFocus={isOnboarding}
          onFocus={() => setNameFocused(true)}
          onBlur={() => setNameFocused(false)}
        />
        <EyebrowLabel>Species · optional</EyebrowLabel>
        <TextInput
          accessibilityLabel="Species, optional"
          style={styles.input}
          placeholder="e.g. Pothos"
          placeholderTextColor={colors.muted}
          value={species}
          onChangeText={editSpecies}
        />
        {!isOnboarding && (
          <>
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => pickImage(true)}
            >
              <Text style={styles.secondaryButtonText}>Take photo · optional</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => pickImage(false)}
            >
              <Text style={styles.secondaryButtonText}>Choose from gallery</Text>
            </Pressable>
          </>
        )}

        {!isOnboarding && imageUri && (
          <Image source={{ uri: imageUri }} style={styles.previewLarge} />
        )}

        {!isOnboarding && careSuggestion && (
          <View style={styles.resultCard}>
            <Text style={styles.speciesName}>{careSuggestion.common_name}</Text>
            <Text style={styles.scientificName}>{careSuggestion.species}</Text>

            <View style={styles.confidenceWrap}>
              <ConfidenceBar
                confidence={careSuggestion.confidence}
                fillPercent={CONFIDENCE_FILL[careSuggestion.confidence]}
              />
            </View>

            <View style={styles.careRow}>
              <CareCell label="Water" value={`${careSuggestion.watering_frequency_days}d`} />
              <CareCell label="Light" value={careSuggestion.light} />
              <CareCell label="Humidity" value={careSuggestion.humidity} />
            </View>

            <Text style={styles.careNotes}>{careSuggestion.care_notes}</Text>
          </View>
        )}

        {!isOnboarding && (
          <>
            <EyebrowLabel>Location · optional</EyebrowLabel>
            <TextInput
              style={styles.input}
              placeholder='e.g. "Living room window"'
              placeholderTextColor={colors.muted}
              accessibilityLabel="Location, optional"
              value={location}
              onChangeText={setLocation}
            />
          </>
        )}

        <LastWateredField
          value={lastWateredAt}
          onChange={setLastWateredAt}
        />

        {error && <Text style={styles.errorText}>{error}</Text>}
        {photoDraft && !photoPath && (
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryButton}
            onPress={() => uploadAndIdentify(photoDraft, true)}
          >
            <Text style={styles.secondaryButtonText}>Retry photo upload</Text>
          </Pressable>
        )}
        {photoDraft && (
          <Pressable accessibilityRole="button" style={styles.cancelButton} onPress={handleRemovePhoto}>
            <Text style={styles.cancelButtonText}>Remove photo</Text>
          </Pressable>
        )}

        <Pressable
          accessibilityRole="button"
          disabled={!nickname.trim()}
          style={[
            styles.primaryButton,
            isOnboarding && styles.onboardingPrimaryButton,
            !nickname.trim() && styles.disabledButton,
          ]}
          onPress={savePlant}
        >
          <Text style={styles.primaryButtonText}>
            {photoDraft && !photoPath ? "Save without photo" : nickname.trim() ? `Add ${nickname.trim()}` : "Add plant"}
          </Text>
        </Pressable>

        {!isOnboarding && (
          <Pressable
            style={styles.cancelButton}
            onPress={() => onClose()}
          >
            <Text style={styles.cancelButtonText}>
              Cancel
            </Text>
          </Pressable>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function CareCell({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.careItem}>
      <Text style={styles.careLabel}>{label}</Text>
      <Text style={styles.careValue}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.paper,
  },
  centered: {
    flex: 1,
    backgroundColor: colors.paper,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: spacing.gutter,
  },
  scrollContent: {
    paddingHorizontal: spacing.gutter,
    paddingTop: 72,
    paddingBottom: spacing.xxl,
  },
  onboardingScrollContent: {
    flexGrow: 1,
    paddingHorizontal: 28,
  },
  onboardingHeader: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    marginBottom: spacing.lg,
  },
  headerAction: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  headerActionText: {
    fontFamily: fonts.hankenMedium,
    fontSize: 15,
    color: colors.muted,
  },
  title: {
    ...typography.display,
    color: colors.ink,
    marginBottom: spacing.sm,
  },
  subtitle: {
    fontFamily: fonts.hankenRegular,
    fontSize: 15,
    lineHeight: 22,
    color: colors.bark,
    marginBottom: spacing.gutter,
  },
  loadingText: {
    fontFamily: fonts.hankenRegular,
    fontSize: 15,
    color: colors.bark,
    marginTop: spacing.base,
  },
  previewSmall: {
    width: 120,
    height: 120,
    borderRadius: radius.md,
    marginTop: spacing.gutter,
    borderWidth: 1,
    borderColor: colors.line,
  },
  previewLarge: {
    width: "100%",
    aspectRatio: 1,
    borderRadius: radius.lg,
    marginBottom: spacing.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  photoRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.base,
    marginBottom: spacing.gutter,
  },
  photoSlot: {
    width: 88,
    height: 88,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.sageBorder,
    backgroundColor: colors.wash,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
    gap: spacing.xs,
  },
  photoSlotImage: { width: "100%", height: "100%" },
  photoSlotLabel: {
    fontFamily: fonts.monoMedium,
    fontSize: 8,
    letterSpacing: 1,
    color: colors.fern,
  },
  photoHelp: {
    flex: 1,
    fontFamily: fonts.hankenRegular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.bark,
  },

  resultCard: {
    backgroundColor: colors.mist,
    borderRadius: radius.lg,
    padding: spacing.lg,
    marginBottom: spacing.gutter,
    borderWidth: 1,
    borderColor: colors.line,
  },
  speciesName: {
    fontFamily: fonts.spectralSemiBold,
    fontSize: 22,
    color: colors.ink,
  },
  scientificName: {
    fontFamily: fonts.spectralItalic,
    fontSize: 14,
    color: colors.bark,
    marginTop: 2,
  },
  confidenceWrap: {
    marginTop: spacing.md,
    marginBottom: spacing.base,
  },
  careRow: {
    flexDirection: "row",
    gap: spacing.sm,
    marginBottom: spacing.base,
  },
  careItem: {
    flex: 1,
    backgroundColor: colors.wash,
    borderRadius: radius.md,
    padding: spacing.sm + 2,
    alignItems: "center",
    gap: 2,
  },
  careLabel: {
    ...typography.label,
    color: colors.fern,
    fontSize: 10,
    letterSpacing: 1.2,
  },
  careValue: {
    fontFamily: fonts.hankenSemiBold,
    fontSize: 13,
    color: colors.ink,
    textAlign: "center",
  },
  careNotes: {
    fontFamily: fonts.hankenRegular,
    fontSize: 14,
    lineHeight: 20,
    color: colors.bark,
  },

  input: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: radius.md,
    paddingHorizontal: spacing.base,
    paddingVertical: 14,
    fontFamily: fonts.hankenRegular,
    fontSize: 15,
    color: colors.ink,
    marginTop: spacing.sm,
    marginBottom: spacing.base,
  },
  onboardingNameInput: {
    minHeight: 52,
    borderRadius: 14,
    fontFamily: fonts.spectralMedium,
    fontSize: 19,
  },
  onboardingNameInputFocused: {
    borderColor: colors.forest,
  },
  errorText: {
    fontFamily: fonts.hankenRegular,
    fontSize: 13,
    color: colors.waterTodayText,
    marginBottom: spacing.base,
    textAlign: "center",
  },

  primaryButton: {
    backgroundColor: colors.forest,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: "center",
    marginBottom: spacing.md,
  },
  onboardingPrimaryButton: {
    minHeight: 52,
    borderRadius: 14,
  },
  disabledButton: {
    opacity: 0.5,
  },
  primaryButtonText: {
    color: "#fff",
    fontFamily: fonts.hankenSemiBold,
    fontSize: 15,
  },
  secondaryButton: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.sageBorder,
    borderRadius: radius.md,
    paddingVertical: 14,
    alignItems: "center",
    marginBottom: spacing.md,
  },
  secondaryButtonText: {
    color: colors.forest,
    fontFamily: fonts.hankenSemiBold,
    fontSize: 15,
  },
  cancelButton: {
    paddingVertical: spacing.base,
    alignItems: "center",
  },
  cancelButtonText: {
    color: colors.muted,
    fontFamily: fonts.hankenRegular,
    fontSize: 14,
  },
});
