import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { colors, fonts, radius, spacing } from "../lib/theme";

const items = ["Home", "AddPlant", "Settings"] as const;
type Tab = (typeof items)[number];

type Props = {
  activeTab: Tab;
  onChangeTab: (tab: Tab) => void;
  onHeightChange: (height: number) => void;
};

export function FloatingTabs({ activeTab, onChangeTab, onHeightChange }: Props) {
  return (
    <SafeAreaView
      edges={["bottom", "left", "right"]}
      pointerEvents="box-none"
      style={styles.overlay}
      onLayout={({ nativeEvent }) => onHeightChange(nativeEvent.layout.height)}
    >
      <View accessibilityRole="tablist" style={styles.bar}>
        {items.map((tab) => {
          const selected = tab === activeTab;
          const color = selected ? colors.forest : colors.ink;
          return (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              onPress={() => {
                if (!selected) onChangeTab(tab);
              }}
              style={({ pressed }) => [styles.tab, (selected || pressed) && styles.selected]}
            >
              <Svg width={23} height={23} viewBox="0 0 24 24" fill="none">
                {tab === "Home" ? (
                  <Path d="m3 10 9-7 9 7M5 9v11h5v-6h4v6h5V9" stroke={color} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
                ) : tab === "AddPlant" ? (
                  <Path
                    d="M12 19v-5c0-4-3-6-7-6 0 4 3 6 7 6 5 0 8-4 8-10-5 0-8 4-8 10M4 21q8-4 16 0"
                    stroke={color}
                    strokeWidth={1.7}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : (
                  <>
                    <Path d="M4 6h16M4 12h16M4 18h16" stroke={color} strokeWidth={1.7} strokeLinecap="round" />
                    <Circle cx={8} cy={6} r={2} fill={colors.mist} stroke={color} strokeWidth={1.7} />
                    <Circle cx={16} cy={12} r={2} fill={colors.mist} stroke={color} strokeWidth={1.7} />
                    <Circle cx={10} cy={18} r={2} fill={colors.mist} stroke={color} strokeWidth={1.7} />
                  </>
                )}
              </Svg>
              <Text style={[styles.label, { color }]}>{tab === "AddPlant" ? "Add plant" : tab}</Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", bottom: 0, left: 0, right: 0, zIndex: 1, alignItems: "center" },
  bar: {
    width: "72%",
    maxWidth: 280,
    marginBottom: spacing.sm,
    padding: spacing.xs,
    flexDirection: "row",
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.mist,
    elevation: 3,
    shadowColor: colors.ink,
    shadowOpacity: 0.1,
    shadowOffset: { width: 0, height: 3 },
    shadowRadius: 8,
  },
  tab: {
    flex: 1,
    minHeight: 52,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: spacing.xs,
    gap: 2,
    borderRadius: radius.full,
  },
  selected: { backgroundColor: colors.wash },
  label: { fontFamily: fonts.hankenSemiBold, fontSize: 13, textAlign: "center" },
});
