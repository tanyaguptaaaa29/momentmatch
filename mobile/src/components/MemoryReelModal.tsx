import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import {
  buildThumbnailUrl,
  downloadReelMp4,
  getReelStatus,
  startReelRender,
} from "../api/client";
import { EventTheme } from "../theme/eventThemes";
import { MatchedPhoto, ReelAudioAsset, ReelTemplateId } from "../types";
import { showAlert } from "../utils/alerts";

interface TemplateMeta {
  id: ReelTemplateId;
  label: string;
  vibe: string;
  intervalMs: number;
}

const REEL_TEMPLATES: TemplateMeta[] = [
  { id: "beat_drop", label: "Beat Drop", vibe: "128 BPM Flash Cuts", intervalMs: 900 },
  { id: "cinematic", label: "Main Character", vibe: "Warm Golden Glow", intervalMs: 1650 },
  { id: "speed_ramp", label: "Speed-Ramp", vibe: "Hero + Fast Burst", intervalMs: 750 },
  { id: "polaroid", label: "Retro Story", vibe: "Polaroid Frames", intervalMs: 1400 },
];

interface Props {
  visible: boolean;
  backendUrl: string;
  jobId: string;
  photos: MatchedPhoto[];
  theme: EventTheme;
  profileLabel: string;
  oauthToken?: string;
  onClose: () => void;
}

export const MemoryReelModal: React.FC<Props> = ({
  visible,
  backendUrl,
  jobId,
  photos,
  theme,
  profileLabel,
  oauthToken,
  onClose,
}) => {
  const reelPhotos = useMemo(() => photos.slice(0, 20), [photos]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [template, setTemplate] = useState<ReelTemplateId>("beat_drop");
  const [reelTitle, setReelTitle] = useState(`${profileLabel}'s Highlights`);
  const [includeMusic, setIncludeMusic] = useState(true);
  const [customAudio, setCustomAudio] = useState<ReelAudioAsset | null>(null);
  const [rendering, setRendering] = useState(false);
  const [renderMsg, setRenderMsg] = useState("");
  const [renderPct, setRenderPct] = useState(0);

  const fade = useRef(new Animated.Value(1)).current;
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (visible) {
      setIdx(0);
      setPlaying(true);
      setReelTitle(`${profileLabel}'s Highlights`);
      setRendering(false);
      setRenderMsg("");
      setRenderPct(0);
    } else if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
  }, [visible, profileLabel]);

  // Play custom selected song in browser preview if present
  useEffect(() => {
    if (Platform.OS !== "web") return;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    if (visible && playing && customAudio?.file && typeof Audio !== "undefined") {
      const url = URL.createObjectURL(customAudio.file);
      audioUrlRef.current = url;
      const el = new Audio(url);
      el.loop = true;
      el.play().catch(() => {});
      audioRef.current = el;
    }
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, [visible, playing, customAudio]);

  const activeMeta = REEL_TEMPLATES.find((t) => t.id === template) || REEL_TEMPLATES[0];

  useEffect(() => {
    if (!visible || !playing || reelPhotos.length <= 1) return;
    const isHero = template === "speed_ramp" && (idx === 0 || idx === reelPhotos.length - 1);
    const delay = isHero ? 1600 : activeMeta.intervalMs;

    const timer = setTimeout(() => {
      Animated.timing(fade, {
        toValue: template === "beat_drop" ? 0.1 : 0.35,
        duration: template === "beat_drop" ? 110 : 220,
        useNativeDriver: true,
      }).start(() => {
        setIdx((prev) => (prev + 1) % reelPhotos.length);
        scaleAnim.setValue(1);
        Animated.parallel([
          Animated.timing(fade, {
            toValue: 1,
            duration: template === "beat_drop" ? 140 : 320,
            useNativeDriver: true,
          }),
          Animated.timing(scaleAnim, {
            toValue: template === "beat_drop" ? 1.09 : 1.05,
            duration: delay,
            useNativeDriver: true,
          }),
        ]).start();
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [visible, playing, reelPhotos.length, template, idx, activeMeta.intervalMs, fade, scaleAnim]);

  const handlePickTrendingSong = () => {
    if (Platform.OS !== "web" || typeof document === "undefined") {
      showAlert("Web Feature", "Custom MP3 upload works in the browser; built-in beat groove is included on mobile too!");
      return;
    }
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "audio/*,.mp3,.m4a,.wav";
    input.onchange = () => {
      const f = input.files?.[0];
      if (f) {
        setCustomAudio({ name: f.name, file: f });
        setIncludeMusic(true);
      }
    };
    input.click();
  };

  const handleDownloadMp4 = async () => {
    if (reelPhotos.length === 0) return;
    setRendering(true);
    setRenderPct(8);
    setRenderMsg("Creating 9:16 Trending MP4 Reel...");
    try {
      const started = await startReelRender({
        backendUrl,
        jobId,
        fileIds: reelPhotos.map((p) => p.file_id),
        template,
        title: reelTitle,
        includeMusic,
        oauthToken,
        audio: customAudio,
      });

      let current = started;
      while (current.status === "running") {
        setRenderPct(current.progress_pct);
        setRenderMsg(current.message || "Rendering MP4 frames...");
        await new Promise((r) => setTimeout(r, 650));
        current = await getReelStatus(backendUrl, current.reel_id);
      }

      if (current.status === "failed" || !current.download_url) {
        throw new Error(current.error || current.message || "Could not render MP4 reel.");
      }

      setRenderPct(100);
      setRenderMsg("Downloading MP4...");
      await downloadReelMp4(current.download_url, template);
      showAlert(
        "Reel MP4 Ready!",
        Platform.OS === "web"
          ? `Downloaded ${reelPhotos.length}-photo vertical 9:16 MP4 (${activeMeta.label}) — ready for Instagram Reels!`
          : "Saved 9:16 MP4 Reel straight to your phone gallery!"
      );
    } catch (err: any) {
      showAlert("Reel Export Failed", err?.message || "Could not create MP4 reel.");
    } finally {
      setRendering(false);
      setRenderMsg("");
      setRenderPct(0);
    }
  };

  if (!visible || reelPhotos.length === 0) return null;
  const current = reelPhotos[idx % reelPhotos.length];
  const chapter = current.folder_path ? current.folder_path.split("/")[0] : "Highlights";

  return (
    <Modal visible animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.header}>
          <View style={styles.titleBlock}>
            <View style={[styles.themeChip, { backgroundColor: theme.accent }]}>
              <Ionicons name="film-outline" size={13} color="#FFFFFF" />
              <Text style={styles.themeChipText}>Trending Reel Studio ({reelPhotos.length} Picks)</Text>
            </View>
            <Text style={[styles.chapterText, { color: theme.gold }]}>
              {chapter} • {idx + 1} / {reelPhotos.length} • {activeMeta.vibe}
            </Text>
          </View>
          <Pressable onPress={onClose} style={styles.iconBtn}>
            <Ionicons name="close" size={22} color="#FFFFFF" />
          </Pressable>
        </View>

        <View style={styles.stageWrap}>
          <View
            style={[
              styles.phoneFrame916,
              template === "polaroid" && { backgroundColor: "#FAF4EE", padding: 14, paddingBottom: 38 },
            ]}
          >
            <Animated.View
              style={[
                styles.imageWrap,
                { opacity: fade, transform: [{ scale: scaleAnim }] },
              ]}
            >
              <Image
                source={{ uri: buildThumbnailUrl(current, oauthToken) }}
                style={styles.image}
                resizeMode={template === "polaroid" ? "cover" : "contain"}
              />
            </Animated.View>

            {template === "cinematic" && (
              <>
                <View style={styles.cineBarTop} />
                <View style={styles.cineBarBottom} />
              </>
            )}

            <View style={styles.overlayTop}>
              <View style={styles.storyBars}>
                {reelPhotos.map((p, i) => (
                  <View
                    key={p.file_id}
                    style={[
                      styles.storyBar,
                      { backgroundColor: i <= idx ? "#FFFFFF" : "rgba(255,255,255,0.32)" },
                    ]}
                  />
                ))}
              </View>
              <View style={styles.chapterPill}>
                <Text style={styles.chapterPillText}>{chapter.toUpperCase()} • MOMENTMATCH</Text>
              </View>
            </View>

            <View style={styles.overlayBottom}>
              <Text style={styles.reelTitleOverlay} numberOfLines={1}>
                {reelTitle || "My Wedding Highlights"}
              </Text>
            </View>
          </View>
        </View>

        <View style={styles.studioPanel}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tplRow}>
            {REEL_TEMPLATES.map((tpl) => {
              const active = tpl.id === template;
              return (
                <Pressable
                  key={tpl.id}
                  onPress={() => {
                    setTemplate(tpl.id);
                    setIdx(0);
                  }}
                  style={[styles.tplPill, active && { backgroundColor: theme.gold, borderColor: theme.gold }]}
                >
                  <Text style={[styles.tplText, active && { color: "#18181B" }]}>{tpl.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={styles.audioTitleRow}>
            <TextInput
              value={reelTitle}
              onChangeText={setReelTitle}
              placeholder="Reel Title (e.g. Tanya's Sangeet)"
              placeholderTextColor="#A1A1AA"
              style={styles.titleInput}
            />
            <Pressable
              onPress={() => setIncludeMusic((m) => !m)}
              style={[
                styles.musicToggle,
                includeMusic && { backgroundColor: "rgba(34,197,94,0.22)", borderColor: "#4ADE80" },
              ]}
            >
              <Ionicons name={includeMusic ? "musical-notes" : "volume-mute"} size={15} color="#FFFFFF" />
              <Text style={styles.musicToggleText}>{includeMusic ? "Beat On" : "Muted"}</Text>
            </Pressable>
            <Pressable onPress={handlePickTrendingSong} style={styles.songBtn}>
              <Ionicons name="cloud-upload-outline" size={14} color="#FDE047" />
              <Text style={styles.songBtnText} numberOfLines={1}>
                {customAudio ? customAudio.name.slice(0, 12) : "Add Song"}
              </Text>
            </Pressable>
          </View>

          <View style={styles.controls}>
            <Pressable
              onPress={() => setIdx((prev) => (prev - 1 + reelPhotos.length) % reelPhotos.length)}
              style={styles.iconBtn}
            >
              <Ionicons name="play-skip-back" size={19} color="#FFFFFF" />
            </Pressable>

            <Pressable
              onPress={() => setPlaying((p) => !p)}
              style={styles.playToggleBtn}
            >
              <Ionicons name={playing ? "pause" : "play"} size={18} color="#FFFFFF" />
              <Text style={styles.playToggleText}>{playing ? "Pause" : "Play"}</Text>
            </Pressable>

            <Pressable
              onPress={() => setIdx((prev) => (prev + 1) % reelPhotos.length)}
              style={styles.iconBtn}
            >
              <Ionicons name="play-skip-forward" size={19} color="#FFFFFF" />
            </Pressable>

            <Pressable
              onPress={handleDownloadMp4}
              disabled={rendering}
              style={[styles.exportMp4Btn, { backgroundColor: theme.accent }]}
            >
              {rendering ? (
                <>
                  <ActivityIndicator size="small" color="#FFFFFF" />
                  <Text style={styles.exportMp4Text}>{renderPct}%</Text>
                </>
              ) : (
                <>
                  <Ionicons name="download-outline" size={18} color="#FFFFFF" />
                  <Text style={styles.exportMp4Text}>Download .MP4</Text>
                </>
              )}
            </Pressable>
          </View>
          {renderMsg ? <Text style={styles.renderStatus}>{renderMsg}</Text> : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "#0D0711",
    justifyContent: "space-between",
    paddingTop: 28,
    paddingBottom: 18,
    paddingHorizontal: 14,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
  },
  titleBlock: { gap: 3 },
  themeChip: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  themeChipText: { color: "#FFFFFF", fontSize: 12, fontWeight: "800" },
  chapterText: { fontSize: 12, fontWeight: "700" },
  stageWrap: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: 8,
  },
  phoneFrame916: {
    aspectRatio: 9 / 16,
    height: "100%",
    maxHeight: 540,
    maxWidth: "100%",
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#160F1D",
    borderWidth: 1.5,
    borderColor: "rgba(255,255,255,0.16)",
    position: "relative",
  },
  imageWrap: { width: "100%", height: "100%" },
  image: { width: "100%", height: "100%" },
  cineBarTop: { position: "absolute", top: 0, left: 0, right: 0, height: 42, backgroundColor: "rgba(0,0,0,0.65)" },
  cineBarBottom: { position: "absolute", bottom: 0, left: 0, right: 0, height: 52, backgroundColor: "rgba(0,0,0,0.72)" },
  overlayTop: { position: "absolute", top: 10, left: 10, right: 10, gap: 8 },
  storyBars: { flexDirection: "row", gap: 3 },
  storyBar: { flex: 1, height: 3, borderRadius: 2 },
  chapterPill: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(18,12,24,0.74)",
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  chapterPillText: { color: "#FDE047", fontSize: 10, fontWeight: "800", letterSpacing: 0.4 },
  overlayBottom: {
    position: "absolute",
    bottom: 12,
    left: 12,
    right: 12,
    backgroundColor: "rgba(15,10,20,0.66)",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  reelTitleOverlay: { color: "#FFFFFF", fontSize: 13, fontWeight: "800", textAlign: "center" },
  studioPanel: { width: "100%", maxWidth: 560, alignSelf: "center", gap: 10 },
  tplRow: { gap: 8, paddingVertical: 2 },
  tplPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.12)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  tplText: { color: "#FFFFFF", fontSize: 12.5, fontWeight: "700" },
  audioTitleRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  titleInput: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.1)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.2)",
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    color: "#FFFFFF",
    fontSize: 12.5,
  },
  musicToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  musicToggleText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  songBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: "rgba(253,224,71,0.45)",
    backgroundColor: "rgba(253,224,71,0.12)",
    maxWidth: 118,
  },
  songBtnText: { color: "#FDE047", fontSize: 12, fontWeight: "700" },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  playToggleBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.16)",
  },
  playToggleText: { color: "#FFFFFF", fontSize: 13.5, fontWeight: "700" },
  exportMp4Btn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 999,
  },
  exportMp4Text: { color: "#FFFFFF", fontSize: 14, fontWeight: "800" },
  renderStatus: { textAlign: "center", color: "#FDE047", fontSize: 12, fontWeight: "700" },
});
