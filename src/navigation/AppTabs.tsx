import { useRef, useState } from "react";
import { Easing, Keyboard, KeyboardAvoidingView, Platform, StyleSheet } from "react-native";
import { createBottomTabNavigator, type BottomTabNavigationOptions } from "@react-navigation/bottom-tabs";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { Session } from "@supabase/supabase-js";
import { useReducedMotion } from "react-native-reanimated";
import type { RootStackParamList } from "../../App";
import { FloatingTabs } from "../components/FloatingTabs";
import { colors } from "../lib/theme";
import type { Plant } from "../types";
import AddPlantScreen from "../screens/AddPlantScreen";
import HomeScreen from "../screens/HomeScreen";
import SettingsScreen from "../screens/SettingsScreen";

export type MainTabParamList = {
  Home: undefined;
  AddPlant: undefined;
  Settings: undefined;
};

const Tabs = createBottomTabNavigator<MainTabParamList>();
const dissolve: BottomTabNavigationOptions["transitionSpec"] = {
  animation: "timing",
  config: { duration: 240, easing: Easing.inOut(Easing.ease) },
};

type Props = {
  session: Session;
  navigation: NativeStackNavigationProp<RootStackParamList, "MainTabs">;
};

export function AppTabs({ session, navigation }: Props) {
  const reduceMotion = useReducedMotion();
  const [barHeight, setBarHeight] = useState(0);
  const [addPlantFormKey, setAddPlantFormKey] = useState(0);
  const [backgroundPlantSaveCount, setBackgroundPlantSaveCount] = useState(0);
  const resetFormAfterTransition = useRef(false);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <Tabs.Navigator
        backBehavior="history"
        screenOptions={{
          headerShown: false,
          sceneStyle: { backgroundColor: colors.paper },
          animation: reduceMotion ? "none" : "fade",
          transitionSpec: reduceMotion ? undefined : dissolve,
        }}
        screenListeners={({ route }) => ({
          transitionEnd: () => {
            if (route.name === "AddPlant" || !resetFormAfterTransition.current) return;
            resetFormAfterTransition.current = false;
            setAddPlantFormKey((key) => key + 1);
          },
        })}
        tabBar={({ state, navigation: tabs }) => (
          <FloatingTabs
            activeTab={state.routes[state.index].name as keyof MainTabParamList}
            onChangeTab={(tab) => {
              Keyboard.dismiss();
              tabs.jumpTo(tab);
            }}
            onHeightChange={setBarHeight}
          />
        )}
      >
        <Tabs.Screen name="Home">
          {({ navigation: tabNavigation }) => (
            <HomeScreen
              session={session}
              navigation={navigation}
              tabNavigation={tabNavigation}
              tabBarHeight={barHeight}
              backgroundPlantSaveCount={backgroundPlantSaveCount}
            />
          )}
        </Tabs.Screen>
        <Tabs.Screen name="AddPlant">
          {({ navigation: tabNavigation }) => {
            function finish(savedPlant?: Plant) {
              if (tabNavigation.isFocused()) {
                resetFormAfterTransition.current = true;
                Keyboard.dismiss();
                tabNavigation.goBack();
                return;
              }
              setAddPlantFormKey((key) => key + 1);
              if (savedPlant) setBackgroundPlantSaveCount((count) => count + 1);
            }

            return (
              <AddPlantScreen
                key={addPlantFormKey}
                session={session}
                tabBarHeight={barHeight}
                onPlantAdded={finish}
                onClose={finish}
              />
            );
          }}
        </Tabs.Screen>
        <Tabs.Screen name="Settings">
          {() => (
            <SettingsScreen
              session={session}
              navigation={navigation}
              tabBarHeight={barHeight}
            />
          )}
        </Tabs.Screen>
      </Tabs.Navigator>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.paper },
});
