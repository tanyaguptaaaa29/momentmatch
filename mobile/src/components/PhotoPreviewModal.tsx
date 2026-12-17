import React, { useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { buildThumbnailUrl, fetchPhotoFaces } from "../api/client";
import { DetectedFaceInfo, FocusPersonMode, MatchedPhoto, PhotoFacesResponse } from "../types";

interface Props {
  photos: MatchedPhoto[];
  index: number | null;
  backendUrl: string;
  jobId: string;
  oauthToken?: string;
  selectedIds: Set<string>;
  onChangeIndex: (next: number | null) => void;
  onToggleSelect: (fileId: string) => void;
  onToggleFavorite: (photo: MatchedPhoto) => void;
  onSave: (photo: MatchedPhoto) => Promise<void>;
  onFocusPerson: (faceKey: string, mode: FocusPersonMode, name?: string) => Promise<void>;
}

export const PhotoPreviewModal: React.FC<Props> = ({
  photos,
  index,
  backendUrl,
  jobId,
  oauthToken,
  selectedIds,
  onChangeIndex,
  onToggleSelect,
  onToggleFavorite,
  onSave,
  onFocusPerson,
}) => {
  const [saving, setSaving] = useState(false);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [facesData, setFacesData] = useState<PhotoFacesResponse | null>(null);
  const [loadingFaces, setLoadingFaces] = useState(false);
  const [activeFace, setActiveFace] = useState<DetectedFaceInfo | null>(null);
  const [personNameInput, setPersonNameInput] = useState("");
  const [focusing, setFocusing] = useState(false);

  const photo = index !== null && index >= 0 && index < photos.length ? photos[index] : null;

  useEffect(() => {
    setActiveFace(null);
    setPersonNameInput("");
    if (!photo) {
      setFacesData(null);
      return;
    }
    let cancelled = false;
    setLoadingFaces(true);
    fetchPhotoFaces(backendUrl, jobId, photo.file_id, oauthToken)
      .then((res) => {
        if (!cancelled) setFacesData(res);
      })
      .catch(() => {
        if (!cancelled) setFacesData(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingFaces(false);
      });
    return () => {
      cancelled = true;
    };
  }, [backendUrl, jobId, photo?.file_id, oauthToken]);

  const imageRect = useMemo(() => {
    if (!facesData || stageSize.width <= 0 || stageSize.height <= 0) return null;
    const iw = Math.max(1, facesData.img_width);
    const ih = Math.max(1, facesData.img_height);
    const fitScale = Math.min(stageSize.width / iw, stageSize.height / ih);
    const drawW = iw * fitScale;
    const drawH = ih * fitScale;
    return {
      left: (stageSize.width - drawW) / 2,
      top: (stageSize.height - drawH) / 2,
      width: drawW,
      height: drawH,
    };
  }, [facesData, stageSize]);

  if (!photo || index === null) return null;
  const isSelected = selectedIds.has(photo.file_id);

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(photo);
    } finally {
      setSaving(false);
    }
  };

  const handleTapFace = (face: DetectedFaceInfo) => {
    setActiveFace(face);
    setPersonNameInput(face.matched_profile_name || "");
  };

  const handleRunFocus = async (mode: FocusPersonMode) => {
    if (!activeFace) return;
    setFocusing(true);
    try {
      await onFocusPerson(activeFace.face_key, mode, personNameInput);
      setActiveFace(null);
      onChangeIndex(null);
    } finally {
      setFocusing(false);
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

        <View
          style={styles.imageStage}
          onLayout={(e) => {
            const { width, height } = e.nativeEvent.layout;
            setStageSize({ width, height });
          }}
        >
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

          {imageRect &&
            facesData?.faces.map((face) => {
              const bx = imageRect.left + face.bbox.x * imageRect.width;
              const by = imageRect.top + face.bbox.y * imageRect.height;
              const bw = Math.max(22, face.bbox.w * imageRect.width);
              const bh = Math.max(22, face.bbox.h * imageRect.height);
              const isSelectedFace = activeFace?.face_key === face.face_key;
              const borderColor = face.is_current_user
                ? "#FDE047"
                : isSelectedFace
                ? "#38BDF8"
                : "#FB7185";
              const tagText = face.matched_profile_name
                ? `${face.matched_profile_name} (${face.match_count})`
                : face.is_current_user
                ? `You (${face.match_count})`
                : `Tap (${face.match_count})`;

              return (
                <Pressable
                  key={face.face_key}
                  onPress={() => handleTapFace(face)}
                  style={[
                    styles.faceBox,
                    { left: bx, top: by, width: bw, height: bh, borderColor },
                    isSelectedFace && { borderWidth: 3 },
                  ]}
                >
                  <View style={[styles.faceBoxTag, { backgroundColor: borderColor }]}>
                    <Text style={styles.faceBoxTagText} numberOfLines={1}>
                      {tagText}
                    </Text>
                  </View>
                </Pressable>
              );
            })}

          {index < photos.length - 1 && (
            <Pressable onPress={() => onChangeIndex(index + 1)} style={[styles.navArrow, styles.navRight]}>
              <Ionicons name="chevron-forward" size={26} color="#FFFFFF" />
            </Pressable>
          )}
        </View>

        <View style={styles.facesBar}>
          <View style={styles.facesHeaderRow}>
            <Ionicons name="scan-outline" size={14} color="#FDE047" />
            <Text style={styles.facesBarTitle}>
              {loadingFaces
                ? "Detecting faces in this photo..."
                : facesData && facesData.faces.length > 0
                ? "Tap any face to see all their photos or together:"
                : "No extra faces detected"}
            </Text>
          </View>
          {facesData && facesData.faces.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.facesList}>
              {facesData.faces.map((face) => {
                const active = activeFace?.face_key === face.face_key;
                const label =
                  face.matched_profile_name || (face.is_current_user ? "You" : "Tap Face");
                return (
                  <Pressable
                    key={face.face_key}
                    onPress={() => handleTapFace(face)}
                    style={[
                      styles.faceChip,
                      active && { borderColor: "#38BDF8", backgroundColor: "rgba(56,189,248,0.18)" },
                    ]}
                  >
                    {face.avatar_data_url ? (
                      <Image source={{ uri: face.avatar_data_url }} style={styles.faceAvatar} />
                    ) : (
                      <View style={[styles.faceAvatar, styles.faceAvatarFallback]}>
                        <Ionicons name="person" size={16} color="#FFFFFF" />
                      </View>
                    )}
                    <View>
                      <Text style={styles.faceChipName}>{label}</Text>
                      <Text style={styles.faceChipCount}>{face.match_count} photos</Text>
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          {activeFace && (
            <View style={styles.focusCard}>
              <TextInput
                value={personNameInput}
                onChangeText={setPersonNameInput}
                placeholder="Optional name (e.g. Sister, Mom, Rohan)"
                placeholderTextColor="#A1A1AA"
                style={styles.focusInput}
              />
              <View style={styles.focusActions}>
                <Pressable
                  onPress={() => handleRunFocus("person_all")}
                  disabled={focusing}
                  style={[styles.focusBtn, { backgroundColor: "#E11D48" }]}
                >
                  {focusing ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <>
                      <Ionicons name="images-outline" size={15} color="#FFFFFF" />
                      <Text style={styles.focusBtnText}>
                        All Her/His Photos ({activeFace.match_count})
                      </Text>
                    </>
                  )}
                </Pressable>
                {!activeFace.is_current_user && (
                  <Pressable
                    onPress={() => handleRunFocus("together")}
                    disabled={focusing}
                    style={[styles.focusBtn, { backgroundColor: "#7C3AED" }]}
                  >
                    <Ionicons name="people-outline" size={15} color="#FFFFFF" />
                    <Text style={styles.focusBtnText}>Together With Me</Text>
                  </Pressable>
                )}
              </View>
            </View>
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
    paddingTop: 32,
    paddingBottom: 20,
    paddingHorizontal: 14,
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  meta: { flex: 1 },
  fileName: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
  subText: { color: "#D4D4D8", fontSize: 12, marginTop: 3 },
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
    marginVertical: 10,
    justifyContent: "center",
    alignItems: "center",
    position: "relative",
  },
  image: { width: "100%", height: "100%" },
  faceBox: {
    position: "absolute",
    borderWidth: 2,
    borderRadius: 8,
    backgroundColor: "rgba(255,255,255,0.03)",
    zIndex: 8,
  },
  faceBoxTag: {
    position: "absolute",
    bottom: -18,
    left: 0,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  faceBoxTagText: { color: "#18181B", fontSize: 10, fontWeight: "800" },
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
  navLeft: { left: 4 },
  navRight: { right: 4 },
  facesBar: {
    maxWidth: 640,
    width: "100%",
    alignSelf: "center",
    marginBottom: 10,
    gap: 8,
  },
  facesHeaderRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  facesBarTitle: { color: "#FDE047", fontSize: 12, fontWeight: "700" },
  facesList: { gap: 8 },
  faceChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 12,
    backgroundColor: "rgba(255,255,255,0.1)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
  },
  faceAvatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: "#27272A" },
  faceAvatarFallback: { alignItems: "center", justifyContent: "center" },
  faceChipName: { color: "#FFFFFF", fontSize: 12, fontWeight: "800" },
  faceChipCount: { color: "#D4D4D8", fontSize: 10.5, fontWeight: "600" },
  focusCard: {
    backgroundColor: "rgba(255,255,255,0.1)",
    borderRadius: 12,
    padding: 10,
    gap: 8,
    borderWidth: 1,
    borderColor: "rgba(56,189,248,0.45)",
  },
  focusInput: {
    backgroundColor: "rgba(0,0,0,0.35)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
    borderRadius: 9,
    paddingHorizontal: 10,
    paddingVertical: 7,
    color: "#FFFFFF",
    fontSize: 12.5,
  },
  focusActions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  focusBtn: {
    flex: 1,
    minWidth: 150,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  focusBtnText: { color: "#FFFFFF", fontSize: 12.5, fontWeight: "800" },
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
  },
  selectBtnActive: { backgroundColor: "#E11D48", borderColor: "#E11D48" },
  selectText: { color: "#FFFFFF", fontSize: 14, fontWeight: "700" },
  saveBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 14,
    backgroundColor: "#E11D48",
  },
  saveText: { color: "#FFFFFF", fontSize: 15, fontWeight: "800" },
});
