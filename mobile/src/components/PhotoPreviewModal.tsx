import React, { useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { buildThumbnailUrl } from "../api/client";
import { MatchedPhoto } from "../types";

interface Props {
  photos: MatchedPhoto[];
  index: number | null;
  oauthToken?: string;
  selectedIds: Set<string>;
  onChangeIndex: (next: number | null) => void;
  onToggleSelect: (fileId: string) => void;
  onToggleFavorite: (photo: MatchedPhoto) => void;
  onSave: (photo: MatchedPhoto) => Promise<void>;
}

export const PhotoPreviewModal: React.FC<Props> = ({
  photos,
  index,
  oauthToken,
  selectedIds,
  onChangeIndex,
  onToggleSelect,
  onToggleFavorite,
  onSave,
}) => {
  const [saving, setSaving] = useState(false);

  if (index === null || index < 0 || index >= photos.length) return null;
  const photo = photos[index];
  const isSelected = selectedIds.has(photo.file_id);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(photo);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal visible animationType="fade" transparent onRequestClose={() => onChangeIndex(null)}>
      <View style={styles.backdrop}>
        <View style={styles.topBar}>
          <View style={styles.meta}>
            <Text style={styles.fileName} numberOfLines={1}>
              {photo.name}
            </Text>
            <Text style={styles.subText}>
              {index + 1} / {photos.length} • {photo.confidence_pct}% match •{" "}
              {photo.is_group_photo ? `${photo.face_count} people` : "Solo shot"}
              {photo.folder_path ? ` • ${photo.folder_path}` : ""}
              {photo.is_saved ? " • Saved" : ""}
            </Text>
          </View>
          <Pressable onPress={() => onToggleFavorite(photo)} style={styles.iconCircle}>
            <Ionicons
              name={photo.is_favorite ? "heart" : "heart-outline"}
              size={21}
              color={photo.is_favorite ? "#FB7185" : "#FFFFFF"}
            />
          </Pressable>
          <Pressable onPress={() => onChangeIndex(null)} style={styles.iconCircle}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </Pressable>
        </View>

        <View style={styles.imageStage}>
          {index > 0 && (
            <Pressable onPress={() => onChangeIndex(index - 1)} style={[styles.navArrow, styles.navLeft]}>
              <Ionicons name="chevron-back" size={26} color="#FFFFFF" />
            </Pressable>
          )}

          <Image
            source={{ uri: buildThumbnailUrl(photo, oauthToken) }}
            style={styles.image}
            resizeMode="contain"
          />

          {index < photos.length - 1 && (
            <Pressable onPress={() => onChangeIndex(index + 1)} style={[styles.navArrow, styles.navRight]}>
              <Ionicons name="chevron-forward" size={26} color="#FFFFFF" />
            </Pressable>
          )}
        </View>

        <View style={styles.bottomBar}>
          <Pressable
            onPress={() => onToggleSelect(photo.file_id)}
            style={[styles.selectBtn, isSelected && styles.selectBtnActive]}
          >
            <Ionicons
              name={isSelected ? "checkmark-circle" : "ellipse-outline"}
              size={20}
              color={isSelected ? "#FFF1F5" : "#E2E8F0"}
            />
            <Text style={styles.selectText}>{isSelected ? "Selected" : "Select"}</Text>
          </Pressable>

          <Pressable onPress={handleSave} disabled={saving} style={styles.saveBtn}>
            {saving ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="download-outline" size={20} color="#FFFFFF" />
                <Text style={styles.saveText}>
                  {photo.is_saved ? "Save HD Again" : "Save Original HD"}
                </Text>
              </>
            )}
          </Pressable>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(12, 10, 14, 0.96)",
    justifyContent: "space-between",
    paddingTop: 46,
    paddingBottom: 28,
    paddingHorizontal: 16,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  meta: {
    flex: 1,
  },
  fileName: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
  },
  subText: {
    color: "#D4D4D8",
    fontSize: 12,
    marginTop: 3,
  },
  iconCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  imageStage: {
    flex: 1,
    marginVertical: 14,
    justifyContent: "center",
    alignItems: "center",
    position: "relative",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  navArrow: {
    position: "absolute",
    zIndex: 10,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(24, 24, 27, 0.72)",
    alignItems: "center",
    justifyContent: "center",
  },
  navLeft: {
    left: 4,
  },
  navRight: {
    right: 4,
  },
  bottomBar: {
    flexDirection: "row",
    gap: 10,
    maxWidth: 520,
    width: "100%",
    alignSelf: "center",
  },
  selectBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.25)",
    backgroundColor: "rgba(255,255,255,0.08)",
  },
  selectBtnActive: {
    borderColor: "#FB7185",
    backgroundColor: "rgba(158, 28, 75, 0.55)",
  },
  selectText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
  },
  saveBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    backgroundColor: "#9E1C4B",
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderRadius: 14,
  },
  saveText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "700",
  },
});
