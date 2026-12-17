import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { buildThumbnailUrl, getScanStatus } from "../api/client";
import { EventBackdrop } from "../components/EventBackdrop";
import { EventTheme } from "../theme/eventThemes";
import { ScanStatusResponse } from "../types";

interface Props {
  theme: EventTheme;
  backendUrl: string;
  oauthToken?: string;
  job: ScanStatusResponse;
  onUpdate: (next: ScanStatusResponse) => void;
  onOpenLiveGallery: () => void;
  onCancel: () => void;
}

const SCAN_TIPS = [
  "Scanning Haldi, Mehndi, Sangeet & Wedding folders simultaneously...",
  "Tip: Tap any co-star's face in the gallery to see all of their photos!",
  "Tip: You can pick your own Best N shots and export an Instagram-ready .MP4 Reel.",
  "Once indexed, friends get instant matches in under 1 second.",
];

export const ScanProgressScreen: React.FC<Props> = ({
  theme,
  backendUrl,
  oauthToken,
  job,
  onUpdate,
  onOpenLiveGallery,
  onCancel,
}) => {
  const [tipIdx, setTipIdx] = useState(0);
  const pulseAnim = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, { toValue: 1.08, duration: 900, useNativeDriver: true }),
        Animated.timing(pulseAnim, { toValue: 1, duration: 900, useNativeDriver: true }),
      ])
    );
    loop.start();
    const tipTimer = setInterval(() => {
      setTipIdx((prev) => (prev + 1) % SCAN_TIPS.length);
    }, 3400);
    return () => {
      loop.stop();
      clearInterval(tipTimer);
    };
  }, [pulseAnim]);
  useEffect(() => {
    if (job.status === "completed" || job.status === "failed") {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const next = await getScanStatus(backendUrl, job.job_id);
        onUpdate(next);
      } catch {
        // Keep polling gracefully on transient hiccups.
      }
    }, 650);
    return () => clearInterval(timer);
  }, [backendUrl, job.job_id, job.status, onUpdate]);

  const pct =
    job.total_photos > 0 ? Math.min(100, Math.round((job.scanned_photos / job.total_photos) * 100)) : 0;

  return (
    <View style={styles.root}>
      <EventBackdrop theme={theme} compactHeader />
      <View style={styles.container}>
        <View style={styles.card}>
          {job.status === "failed" ? (
            <>
              <Ionicons name="alert-circle" size={56} color="#DC2626" />
              <Text style={styles.title}>Scan Could Not Complete</Text>
              <Text style={styles.errorText}>{job.error || job.message}</Text>
              <Pressable onPress={onCancel} style={[styles.backBtn, { backgroundColor: theme.accent }]}>
                <Text style={styles.backBtnText}>Try Another Link</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Animated.View style={[styles.spinnerRow, { transform: [{ scale: pulseAnim }] }]}>
                <ActivityIndicator size="large" color={theme.accent} />
                <View style={[styles.pctPill, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}>
                  <Text style={[styles.pctText, { color: theme.accent }]}>{pct}%</Text>
                </View>
              </Animated.View>

              <Text style={styles.title}>
                {job.status === "listing" ? "Opening Event Album..." : "Finding Your Moments Live..."}
              </Text>
              <Text style={styles.subtitle}>{job.message}</Text>

              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${Math.max(5, pct)}%`, backgroundColor: theme.accent }]} />
              </View>

              <View style={styles.statsRow}>
                <View style={styles.statBox}>
                  <Text style={styles.statNum}>{job.scanned_photos}</Text>
                  <Text style={styles.statLabel}>Scanned</Text>
                </View>
                <View style={styles.statBox}>
                  <Text style={styles.statNum}>{job.total_photos || "..."}</Text>
                  <Text style={styles.statLabel}>Total Photos</Text>
                </View>
                <View style={[styles.statBox, job.matches.length > 0 && { borderColor: theme.accentBorder, backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.statNum, job.matches.length > 0 && { color: theme.accent }]}>
                    {job.matches.length}
                  </Text>
                  <Text style={styles.statLabel}>Your Matches</Text>
                </View>
              </View>

              {job.matches.length > 0 && (
                <View style={styles.livePreviewWrap}>
                  <Text style={[styles.livePreviewTitle, { color: theme.accent }]}>
                    Streaming Matched Photos Live:
                  </Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.liveStrip}>
                    {job.matches.slice(0, 10).map((m) => (
                      <Pressable key={m.file_id} onPress={onOpenLiveGallery}>
                        <Image
                          source={{ uri: buildThumbnailUrl(m, oauthToken) }}
                          style={[styles.liveThumb, { borderColor: theme.accentBorder }]}
                        />
                      </Pressable>
                    ))}
                  </ScrollView>
                  <Pressable onPress={onOpenLiveGallery} style={[styles.liveBtn, { backgroundColor: theme.accent }]}>
                    <Ionicons name="images" size={18} color="#FFFFFF" />
                    <Text style={styles.liveBtnText}>View {job.matches.length} Photos Live</Text>
                    <Ionicons name="arrow-forward" size={16} color="#FFFFFF" />
                  </Pressable>
                </View>
              )}

              <View style={[styles.tipBox, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}>
                <Ionicons name="bulb-outline" size={15} color={theme.accent} />
                <Text style={[styles.tip, { color: "#3F3F46", marginTop: 0, textAlign: "left", flex: 1 }]}>
                  {SCAN_TIPS[tipIdx]}
                </Text>
              </View>

              <Pressable onPress={onCancel} style={styles.cancelLink}>
                <Text style={styles.cancelText}>Cancel & Go Back</Text>
              </Pressable>
            </>
          )}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  container: {
    flex: 1,
    justifyContent: "center",
    padding: 20,
  },
  card: {
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    backgroundColor: "rgba(255, 255, 255, 0.97)",
    borderRadius: 24,
    padding: 24,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#EFE9E6",
    shadowColor: "#18181B",
    shadowOpacity: 0.1,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 4,
  },
  spinnerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  pctPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  pctText: {
    fontSize: 16,
    fontWeight: "800",
  },
  title: {
    fontSize: 20,
    fontWeight: "800",
    color: "#18181B",
    marginTop: 16,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 13.5,
    color: "#52525B",
    marginTop: 8,
    textAlign: "center",
    lineHeight: 20,
  },
  errorText: {
    fontSize: 14,
    color: "#B91C1C",
    marginTop: 10,
    textAlign: "center",
    lineHeight: 20,
  },
  barTrack: {
    width: "100%",
    height: 11,
    borderRadius: 999,
    backgroundColor: "#F4F4F5",
    marginTop: 20,
    overflow: "hidden",
  },
  barFill: {
    height: "100%",
    borderRadius: 999,
  },
  statsRow: {
    flexDirection: "row",
    width: "100%",
    gap: 10,
    marginTop: 18,
  },
  statBox: {
    flex: 1,
    backgroundColor: "#FAF7F5",
    borderRadius: 12,
    padding: 12,
    alignItems: "center",
    borderWidth: 1,
    borderColor: "#EFE9E6",
  },
  statNum: {
    fontSize: 19,
    fontWeight: "800",
    color: "#18181B",
  },
  statLabel: {
    fontSize: 11.5,
    color: "#71717A",
    marginTop: 2,
  },
  livePreviewWrap: {
    width: "100%",
    marginTop: 18,
    paddingTop: 14,
    borderTopWidth: 1,
    borderTopColor: "#EFE9E6",
  },
  livePreviewTitle: {
    fontSize: 12.5,
    fontWeight: "800",
    marginBottom: 8,
  },
  liveStrip: {
    gap: 8,
    paddingBottom: 12,
  },
  liveThumb: {
    width: 64,
    height: 64,
    borderRadius: 10,
    borderWidth: 1.5,
    backgroundColor: "#EAE4E0",
  },
  liveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 13,
    paddingVertical: 12,
  },
  liveBtnText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "800",
  },
  tipBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginTop: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    width: "100%",
  },
  tip: {
    fontSize: 12,
    color: "#71717A",
    textAlign: "center",
    marginTop: 16,
    lineHeight: 17,
  },
  backBtn: {
    marginTop: 18,
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 12,
  },
  backBtnText: {
    color: "#FFFFFF",
    fontWeight: "700",
  },
  cancelLink: {
    marginTop: 14,
    padding: 6,
  },
  cancelText: {
    color: "#71717A",
    fontSize: 13.5,
    fontWeight: "600",
  },
});
