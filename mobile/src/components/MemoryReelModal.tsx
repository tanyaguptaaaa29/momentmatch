import React, { useEffect, useRef, useState } from "react";
import { Animated, Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { buildThumbnailUrl } from "../api/client";
import { EventTheme } from "../theme/eventThemes";
import { MatchedPhoto } from "../types";

interface Props {
  visible: boolean;
  photos: MatchedPhoto[];
  theme: EventTheme;
  profileLabel: string;
  oauthToken?: string;
  onClose: () => void;
}

export const MemoryReelModal: React.FC<Props> = ({
  visible,
  photos,
  theme,
  profileLabel,
  oauthToken,
  onClose,
}) => {
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(true);
  const fade = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (visible) {
      setIdx(0);
      setPlaying(true);
    }
  }, [visible]);

  useEffect(() => {
    if (!visible || !playing || photos.length <= 1) return;
    const timer = setInterval(() => {
      Animated.timing(fade, { toValue: 0.25, duration: 220, useNativeDriver: true }).start(() => {
        setIdx((prev) => (prev + 1) % photos.length);
        Animated.timing(fade, { toValue: 1, duration: 350, useNativeDriver: true }).start();
      });
    }, 2800);
    return () => clearInterval(timer);
  }, [visible, playing, photos.length, fade]);

  if (!visible || photos.length === 0) return null;
  const current = photos[idx % photos.length];
  const chapter = current.folder_path ? current.folder_path.split("/")[0] : "Event Highlights";

  return (
    <Modal visible animationType="fade" transparent onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: "#0E0912" }]}>
        <View style={[styles.header, { borderBottomColor: "rgba(255,255,255,0.1)" }]}>
          <View style={styles.titleBlock}>
            <View style={[styles.themeChip, { backgroundColor: theme.accent }]}>
              <Ionicons name={theme.icon} size={13} color="#FFFFFF" />
              <Text style={styles.themeChipText}>{profileLabel}'s Memory Reel</Text>
            </View>
            <Text style={[styles.chapterText, { color: theme.gold }]}>
              {chapter} • {idx + 1} / {photos.length}
            </Text>
          </View>
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </Pressable>
        </View>

        <View style={styles.stage}>
          <Animated.View style={[styles.imageWrap, { opacity: fade }]}>
            <Image
              source={{ uri: buildThumbnailUrl(current, oauthToken) }}
              style={styles.image}
              resizeMode="contain"
            />
          </Animated.View>
        </View>

        <View style={styles.controls}>
          <Pressable
            onPress={() => setIdx((prev) => (prev - 1 + photos.length) % photos.length)}
            style={styles.iconBtn}
          >
            <Ionicons name="play-skip-back" size={20} color="#FFFFFF" />
          </Pressable>

          <Pressable
            onPress={() => setPlaying((p) => !p)}
            style={[styles.playBtn, { backgroundColor: theme.accent }]}
          >
            <Ionicons name={playing ? "pause" : "play"} size={22} color="#FFFFFF" />
            <Text style={styles.playText}>{playing ? "Pause Reel" : "Play Reel"}</Text>
          </Pressable>

          <Pressable
            onPress={() => setIdx((prev) => (prev + 1) % photos.length)}
            style={styles.iconBtn}
          >
            <Ionicons name="play-skip-forward" size={20} color="#FFFFFF" />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: "space-between",
    paddingTop: 46,
    paddingBottom: 30,
    paddingHorizontal: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 12,
    borderBottomWidth: 1,
  },
  titleBlock: {
    gap: 4,
  },
  themeChip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  themeChipText: {
    color: "#FFFFFF",
    fontSize: 12.5,
    fontWeight: "800",
  },
  chapterText: {
    fontSize: 13,
    fontWeight: "700",
    marginTop: 2,
  },
  stage: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    marginVertical: 14,
  },
  imageWrap: {
    width: "100%",
    height: "100%",
  },
  image: {
    width: "100%",
    height: "100%",
  },
  controls: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  playBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 24,
    borderRadius: 999,
  },
  playText: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "800",
  },
});
