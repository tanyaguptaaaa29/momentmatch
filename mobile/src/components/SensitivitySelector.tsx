import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { SensitivityMode } from "../types";

interface Props {
  value: SensitivityMode;
  onChange: (mode: SensitivityMode) => void;
  compact?: boolean;
}

const OPTIONS: { mode: SensitivityMode; label: string; hint: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { mode: "strict", label: "Strict", hint: "No lookalikes", icon: "shield-checkmark-outline" },
  { mode: "balanced", label: "Balanced", hint: "Best accuracy", icon: "sparkles-outline" },
  { mode: "broad", label: "Broad", hint: "Side & crowd", icon: "scan-outline" },
];

export const SensitivitySelector: React.FC<Props> = ({ value, onChange, compact = false }) => {
  return (
    <View style={styles.row}>
      {OPTIONS.map((opt) => {
        const active = value === opt.mode;
        return (
          <Pressable
            key={opt.mode}
            onPress={() => onChange(opt.mode)}
            style={[styles.pill, active && styles.pillActive, compact && styles.pillCompact]}
          >
            <View style={styles.titleRow}>
              <Ionicons name={opt.icon} size={compact ? 13 : 15} color={active ? "#9E1C4B" : "#64748B"} />
              <Text style={[styles.label, active && styles.labelActive]}>{opt.label}</Text>
            </View>
            {!compact && <Text style={[styles.hint, active && styles.hintActive]}>{opt.hint}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: 8,
  },
  pill: {
    flex: 1,
    borderWidth: 1.2,
    borderColor: "#E7E2DE",
    backgroundColor: "#FAF7F5",
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: "center",
  },
  pillCompact: {
    paddingVertical: 8,
    borderRadius: 11,
  },
  pillActive: {
    borderColor: "#9E1C4B",
    backgroundColor: "#FFF1F5",
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  label: {
    fontSize: 13,
    fontWeight: "700",
    color: "#3F3F46",
  },
  labelActive: {
    color: "#9E1C4B",
  },
  hint: {
    fontSize: 11,
    color: "#71717A",
    marginTop: 3,
    textAlign: "center",
  },
  hintActive: {
    color: "#BE185D",
  },
});
