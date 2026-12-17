import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import { Ionicons } from "@expo/vector-icons";
import { showAlert } from "../utils/alerts";
import { requestGoogleDriveAccessToken } from "../utils/googleAuth";
import {
  buildThumbnailUrl,
  downloadSelectedAsZip,
  fetchCoStars,
  fetchProfiles,
  fetchTopPicks,
  focusOnPerson,
  getDriveExportStatus,
  getScanStatus,
  requeryScan,
  savePhotoToGallery,
  startDriveExport,
  updatePhotoMarks,
} from "../api/client";
import { ConfettiBurst } from "../components/ConfettiBurst";
import { EventBackdrop } from "../components/EventBackdrop";
import { MemoryReelModal } from "../components/MemoryReelModal";
import { PhotoPreviewModal } from "../components/PhotoPreviewModal";
import { SensitivitySelector } from "../components/SensitivitySelector";
import { DISPLAY_SERIF_FONT, EventTheme } from "../theme/eventThemes";
import {
  CoStarSummary,
  DriveExportStatus,
  FocusPersonMode,
  MatchedPhoto,
  ProfileSummary,
  ScanStatusResponse,
  SensitivityMode,
  TopPickMode,
} from "../types";

type FilterTab = "all" | "solo" | "group" | "favorites";

interface TileProps {
  item: MatchedPhoto;
  size: number;
  selected: boolean;
  accent: string;
  oauthToken?: string;
  onPress: () => void;
  onToggleSelect: () => void;
  onToggleFavorite: () => void;
}

const PhotoTile: React.FC<TileProps> = React.memo(
  ({ item, size, selected, accent, oauthToken, onPress, onToggleSelect, onToggleFavorite }) => {
    const [loading, setLoading] = useState(true);
    const [failed, setFailed] = useState(false);
    const [retrySeed, setRetrySeed] = useState(0);

    const uri = useMemo(() => {
      const base = buildThumbnailUrl(item, oauthToken);
      if (retrySeed === 0) return base;
      const sep = base.includes("?") ? "&" : "?";
      return `${base}${sep}r=${retrySeed}`;
    }, [item, oauthToken, retrySeed]);

    return (
      <Pressable
        onPress={
          failed
            ? () => {
                setFailed(false);
                setLoading(true);
                setRetrySeed((s) => s + 1);
              }
            : onPress
        }
        onLongPress={onToggleSelect}
        style={({ pressed }) => [
          styles.tile,
          { width: size, height: size },
          selected && { borderColor: accent },
          pressed && { opacity: 0.9, transform: [{ scale: 0.98 }] },
        ]}
      >
        {!failed ? (
          <Image
            source={{ uri }}
            style={styles.tileImg}
            onLoadStart={() => setLoading(true)}
            onLoadEnd={() => setLoading(false)}
            onError={() => {
              setLoading(false);
              setFailed(true);
            }}
          />
        ) : (
          <View style={styles.tileError}>
            <Ionicons name="refresh-outline" size={22} color="#71717A" />
            <Text style={styles.tileErrorText}>Tap to retry</Text>
          </View>
        )}

        {loading && !failed && (
          <View style={styles.tileSpinner}>
            <ActivityIndicator size="small" color={accent} />
          </View>
        )}

        {selected && <View style={[styles.selectedTint, { backgroundColor: `${accent}26` }]} pointerEvents="none" />}

        <View style={styles.bottomLeftRow}>
          <View style={styles.confBadge}>
            <Text style={styles.confText}>{item.confidence_pct}%</Text>
          </View>
          {item.is_group_photo && (
            <View style={styles.groupMini}>
              <Ionicons name="people" size={10} color="#FFFFFF" />
              <Text style={styles.groupMiniText}>{item.face_count}</Text>
            </View>
          )}
          {item.is_saved && (
            <View style={styles.savedMini}>
              <Ionicons name="checkmark" size={11} color="#FFFFFF" />
            </View>
          )}
        </View>

        <Pressable onPress={onToggleFavorite} hitSlop={8} style={styles.heartWrap}>
          <Ionicons
            name={item.is_favorite ? "heart" : "heart-outline"}
            size={18}
            color={item.is_favorite ? "#FB7185" : "#FFFFFF"}
          />
        </Pressable>

        <Pressable onPress={onToggleSelect} hitSlop={8} style={styles.checkWrap}>
          <Ionicons
            name={selected ? "checkmark-circle" : "ellipse-outline"}
            size={23}
            color={selected ? accent : "#FFFFFF"}
          />
        </Pressable>
      </Pressable>
    );
  }
);

function getChapterName(folderPath: string): string {
  if (!folderPath.trim()) return "Main Album";
  return folderPath.split("/")[0] || "Main Album";
}

function daysRemainingText(expiresAt?: string | null): string | null {
  if (!expiresAt) return null;
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  if (Number.isNaN(diffMs) || diffMs <= 0) return "Expires soon";
  const days = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  return `${days}d index cache`;
}

interface Props {
  theme: EventTheme;
  backendUrl: string;
  oauthToken: string;
  onChangeOauthToken: (tok: string) => void;
  googleClientId: string;
  job: ScanStatusResponse;
  onUpdateJob: (next: ScanStatusResponse) => void;
  onNewScan: () => void;
}

export const GalleryScreen: React.FC<Props> = ({
  theme,
  backendUrl,
  oauthToken,
  onChangeOauthToken,
  googleClientId,
  job,
  onUpdateJob,
  onNewScan,
}) => {
  const { width } = useWindowDimensions();
  const containerW = Math.min(width, 980);
  const numCols = containerW >= 780 ? 5 : containerW >= 540 ? 4 : 3;
  const gap = 8;
  const tileSize = Math.floor((containerW - 24 - (numCols - 1) * gap) / numCols);

  const [tab, setTab] = useState<FilterTab>("all");
  const [chapter, setChapter] = useState<string>("ALL");
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);
  const [reelVisible, setReelVisible] = useState(false);
  const [showConfetti, setShowConfetti] = useState(false);
  const [requerying, setRequerying] = useState(false);
  const [savingBatch, setSavingBatch] = useState(false);
  const [saveProgress, setSaveProgress] = useState("");
  const [driveExport, setDriveExport] = useState<DriveExportStatus | null>(null);
  const [topPickMode, setTopPickMode] = useState<TopPickMode | null>(null);
  const [topPickPhotos, setTopPickPhotos] = useState<MatchedPhoto[] | null>(null);
  const [pickCountText, setPickCountText] = useState("10");
  const [loadingTopPicks, setLoadingTopPicks] = useState(false);
  const [coStars, setCoStars] = useState<CoStarSummary[]>([]);
  const [activeCoStar, setActiveCoStar] = useState<CoStarSummary | null>(null);
  const [coStarNameInput, setCoStarNameInput] = useState("");
  const confettiShownRef = useRef(false);

  useEffect(() => {
    fetchProfiles(backendUrl).then(setProfiles).catch(() => setProfiles([]));
  }, [backendUrl]);

  useEffect(() => {
    if (job.status !== "completed" || job.matches.length === 0) return;
    let cancelled = false;
    fetchCoStars(backendUrl, job.job_id, oauthToken)
      .then((list) => {
        if (!cancelled) setCoStars(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [backendUrl, job.job_id, job.status, job.profile_id, oauthToken]);

  useEffect(() => {
    if (job.status === "completed" && job.matches.length > 0 && !confettiShownRef.current) {
      confettiShownRef.current = true;
      setShowConfetti(true);
    }
  }, [job.status, job.matches.length]);

  useEffect(() => {
    if (job.status === "completed" || job.status === "failed") {
      return;
    }
    const timer = setInterval(async () => {
      try {
        const next = await getScanStatus(backendUrl, job.job_id);
        onUpdateJob(next);
      } catch {
        // Ignore transient network hiccups during live polling.
      }
    }, 900);
    return () => clearInterval(timer);
  }, [backendUrl, job.job_id, job.status, onUpdateJob]);

  // Function Chapters derived from folder_path
  const chapters = useMemo(() => {
    const counts = new Map<string, number>();
    for (const m of job.matches) {
      const ch = getChapterName(m.folder_path);
      counts.set(ch, (counts.get(ch) || 0) + 1);
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [job.matches]);

  const filtered = useMemo(() => {
    if (topPickPhotos !== null) {
      return topPickPhotos;
    }
    let list = job.matches;
    if (chapter !== "ALL") {
      list = list.filter((m) => getChapterName(m.folder_path) === chapter);
    }
    if (tab === "solo") return list.filter((m) => !m.is_group_photo);
    if (tab === "group") return list.filter((m) => m.is_group_photo);
    if (tab === "favorites") return list.filter((m) => m.is_favorite);
    return list;
  }, [job.matches, tab, chapter, topPickPhotos]);

  const parsedPickCount = Math.max(1, Math.min(100, parseInt(pickCountText, 10) || 10));

  const reelTargets = useMemo(() => {
    if (selectedIds.size > 0) {
      const picked = filtered.filter((m) => selectedIds.has(m.file_id));
      if (picked.length > 0) return picked;
    }
    if (topPickPhotos && topPickPhotos.length > 0) {
      return topPickPhotos;
    }
    return filtered.slice(0, Math.min(20, parsedPickCount));
  }, [filtered, selectedIds, topPickPhotos, parsedPickCount]);

  const handleSelectTopPicks = async (mode: TopPickMode, overrideCount?: number, forceApply = false) => {
    const count = overrideCount ?? parsedPickCount;
    if (!forceApply && topPickMode === mode && overrideCount === undefined) {
      setTopPickMode(null);
      setTopPickPhotos(null);
      setSelectedIds(new Set());
      return;
    }
    setLoadingTopPicks(true);
    try {
      const picks = await fetchTopPicks(backendUrl, job.job_id, mode, count);
      if (picks.length === 0) {
        showAlert("No Picks Yet", "No matching photos found for that selection filter.");
        return;
      }
      setTopPickMode(mode);
      setTopPickPhotos(picks);
      setSelectedIds(new Set(picks.map((p) => p.file_id)));
    } catch (err: any) {
      showAlert("Best Picks Failed", err?.message || "Could not curate best photos.");
    } finally {
      setLoadingTopPicks(false);
    }
  };

  const handleFocusPerson = async (faceKey: string, mode: FocusPersonMode, name?: string) => {
    setRequerying(true);
    try {
      const res = await focusOnPerson({
        backendUrl,
        jobId: job.job_id,
        faceKey,
        mode,
        name,
      });
      onUpdateJob(res.job);
      const updatedProfiles = await fetchProfiles(backendUrl);
      setProfiles(updatedProfiles);
      setSelectedIds(new Set());
      setPreviewIdx(null);
      setChapter("ALL");
      setTopPickMode(null);
      setTopPickPhotos(null);
      setActiveCoStar(null);
      setCoStarNameInput("");
    } catch (err: any) {
      showAlert("Could Not Switch Face", err?.message || "Failed filtering photos for that face.");
    } finally {
      setRequerying(false);
    }
  };

  const activeProfile = profiles.find((p) => p.profile_id === job.profile_id) || profiles[0] || null;
  const otherProfiles = profiles.filter((p) => p.profile_id !== activeProfile?.profile_id);

  const toggleSelect = (fileId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const handleSelectAll = () => {
    if (selectedIds.size === filtered.length && filtered.length > 0) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filtered.map((m) => m.file_id)));
    }
  };

  const runRequery = async (opts: {
    sensitivity?: SensitivityMode;
    profileId?: string;
    partnerProfileId?: string;
    clearPartner?: boolean;
  }) => {
    setRequerying(true);
    try {
      const next = await requeryScan(backendUrl, job.job_id, opts);
      onUpdateJob(next);
      setSelectedIds(new Set());
      setPreviewIdx(null);
      setChapter("ALL");
      setTopPickMode(null);
      setTopPickPhotos(null);
    } catch (err: any) {
      showAlert("Update Failed", err?.message || "Could not refresh matches.");
    } finally {
      setRequerying(false);
    }
  };

  const handleToggleFavorite = async (photo: MatchedPhoto) => {
    const nextFav = !photo.is_favorite;
    const delta = nextFav ? 1 : -1;
    onUpdateJob({
      ...job,
      favorite_count: Math.max(0, job.favorite_count + delta),
      matches: job.matches.map((m) => (m.file_id === photo.file_id ? { ...m, is_favorite: nextFav } : m)),
    });
    try {
      await updatePhotoMarks(backendUrl, job.folder_id, [photo.file_id], { is_favorite: nextFav });
    } catch {
      // Revert silently if offline
    }
  };

  const markPhotosSaved = (fileIds: string[]) => {
    const idSet = new Set(fileIds);
    const updatedMatches = job.matches.map((m) => (idSet.has(m.file_id) ? { ...m, is_saved: true } : m));
    onUpdateJob({
      ...job,
      saved_count: updatedMatches.filter((m) => m.is_saved).length,
      matches: updatedMatches,
    });
  };

  const handleSaveOne = async (photo: MatchedPhoto) => {
    try {
      await savePhotoToGallery(photo, oauthToken);
      markPhotosSaved([photo.file_id]);
      if (Platform.OS !== "web") {
        showAlert("Saved", `${photo.name} saved to your device.`);
      }
    } catch (err: any) {
      showAlert("Download Failed", err?.message || "Could not save this photo.");
    }
  };

  const handleSaveSelected = async () => {
    const targets = filtered.filter((m) => selectedIds.has(m.file_id));
    if (targets.length === 0) return;

    setSavingBatch(true);
    try {
      if (Platform.OS === "web") {
        setSaveProgress(`Preparing ZIP of ${targets.length} HD photos...`);
        const ids = targets.map((t) => t.file_id);
        const res = await downloadSelectedAsZip(backendUrl, job.folder_id, ids, oauthToken);
        markPhotosSaved(ids);
        if (res.copied < res.total) {
          showAlert("ZIP Ready (Partial)", `Downloaded ${res.copied} of ${res.total} photos.`);
        }
        return;
      }

      const savedOk: string[] = [];
      let failed = 0;
      for (let i = 0; i < targets.length; i += 1) {
        setSaveProgress(`Saving ${i + 1} / ${targets.length}...`);
        try {
          await savePhotoToGallery(targets[i], oauthToken);
          savedOk.push(targets[i].file_id);
        } catch {
          failed += 1;
        }
      }
      if (savedOk.length > 0) {
        markPhotosSaved(savedOk);
      }
      showAlert(
        "Download Complete",
        failed === 0
          ? `Saved all ${savedOk.length} HD photos to your phone gallery.`
          : `Saved ${savedOk.length} photos (${failed} failed).`
      );
    } catch (err: any) {
      showAlert("Download Failed", err?.message || "Could not download selected photos.");
    } finally {
      setSavingBatch(false);
      setSaveProgress("");
    }
  };

  const handleSaveToDrive = async () => {
    const targets = filtered.filter((m) => selectedIds.has(m.file_id));
    if (targets.length === 0) return;

    setSavingBatch(true);
    setSaveProgress("Connecting Google Drive...");
    try {
      let token = oauthToken.trim();
      if (!token) {
        token = await requestGoogleDriveAccessToken(googleClientId);
        onChangeOauthToken(token);
      }

      const personLabel = activeProfile?.name || "My";
      const folderName = `MomentMatch - ${personLabel} (${targets.length} Photos)`;
      const ids = targets.map((t) => t.file_id);

      let started: DriveExportStatus;
      try {
        started = await startDriveExport({
          backendUrl,
          folderId: job.folder_id,
          fileIds: ids,
          oauthToken: token,
          folderName,
          makePublic: true,
        });
      } catch (err: any) {
        if (String(err?.message || "").toLowerCase().includes("expired") || String(err?.message || "").toLowerCase().includes("sign in")) {
          token = await requestGoogleDriveAccessToken(googleClientId);
          onChangeOauthToken(token);
          started = await startDriveExport({
            backendUrl,
            folderId: job.folder_id,
            fileIds: ids,
            oauthToken: token,
            folderName,
            makePublic: true,
          });
        } else {
          throw err;
        }
      }

      setDriveExport(started);
      let current = started;
      while (current.status === "running") {
        setSaveProgress(`Saving to Drive: ${current.copied} / ${current.total}...`);
        await new Promise((r) => setTimeout(r, 700));
        current = await getDriveExportStatus(backendUrl, current.export_id);
        setDriveExport(current);
      }

      if (current.status === "failed") {
        throw new Error(current.error || current.message || "Google Drive export failed.");
      }

      markPhotosSaved(ids);
      setShowConfetti(true);
    } catch (err: any) {
      showAlert("Google Drive Save Failed", err?.message || "Could not save photos to Google Drive.");
    } finally {
      setSavingBatch(false);
      setSaveProgress("");
    }
  };

  const handleShareAlbum = async () => {
    const linkLine = job.share_url ? `\nAlbum Link: ${job.share_url}` : "";
    const text =
      `I scanned all ${job.total_photos} event photos on MomentMatch and found ${job.matches.length} of my photos in seconds! ` +
      `The album is already cached — open MomentMatch, paste the link and upload 1 selfie to get yours before it expires.${linkLine}`;
    if (Platform.OS === "web") {
      await Clipboard.setStringAsync(text);
      showAlert("Invite Copied!", "Paste this message straight into your Family / Friends WhatsApp group.");
      return;
    }
    try {
      await Share.share({ message: text });
    } catch {
      await Clipboard.setStringAsync(text);
    }
  };

  const expiryTag = daysRemainingText(job.expires_at);

  return (
    <View style={styles.container}>
      <EventBackdrop theme={theme} compactHeader />
      <View style={[styles.headerOuter, { backgroundColor: theme.canopyBg }]}>
        <View style={styles.header}>
          <View style={styles.headerTop}>
            <Pressable onPress={onNewScan} style={styles.backIconBtn}>
              <Ionicons name="arrow-back" size={20} color="#FFFFFF" />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>{job.matches.length} Photos Found</Text>
              <Text style={styles.subtitle}>
                {job.status === "scanning"
                  ? `Live scanning ${job.scanned_photos}/${job.total_photos}...`
                  : `${job.total_photos} photos • Saved ${job.saved_count}/${job.matches.length}${expiryTag ? ` • ${expiryTag}` : ""}`}
              </Text>
            </View>
            {filtered.length > 0 && (
              <Pressable
                onPress={() => setReelVisible(true)}
                style={[styles.iconActionBtn, { backgroundColor: theme.gold }]}
              >
                <Ionicons name="play" size={14} color="#18181B" />
                <Text style={styles.reelBtnText}>Reel</Text>
              </Pressable>
            )}
            <Pressable onPress={handleShareAlbum} style={styles.shareIconBtn}>
              <Ionicons name="share-social-outline" size={18} color="#FFFFFF" />
            </Pressable>
            <Pressable
              onPress={handleSelectAll}
              style={[styles.selectAllBtn, { backgroundColor: "rgba(255,255,255,0.14)", borderColor: theme.gold }]}
            >
              <Text style={styles.selectAllText}>
                {selectedIds.size === filtered.length && filtered.length > 0 ? "Clear" : "Select All"}
              </Text>
            </Pressable>
          </View>

          {profiles.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.switcherRow}>
              <Text style={styles.switcherLabel}>Who:</Text>
              {profiles.map((p) => {
                const isActive = activeProfile?.profile_id === p.profile_id;
                return (
                  <Pressable
                    key={p.profile_id}
                    onPress={() => runRequery({ profileId: p.profile_id, clearPartner: true })}
                    style={[styles.miniChip, isActive && { backgroundColor: theme.gold, borderColor: theme.gold }]}
                  >
                    <Text style={[styles.miniChipText, isActive && { color: "#18181B" }]}>{p.name}</Text>
                  </Pressable>
                );
              })}
              {otherProfiles.length > 0 && (
                <>
                  <Text style={[styles.switcherLabel, { marginLeft: 6 }]}>Together with:</Text>
                  {otherProfiles.map((p) => {
                    const isDuo = job.partner_profile_id === p.profile_id;
                    return (
                      <Pressable
                        key={`duo_${p.profile_id}`}
                        onPress={() =>
                          isDuo
                            ? runRequery({ clearPartner: true })
                            : runRequery({ partnerProfileId: p.profile_id })
                        }
                        style={[styles.miniChip, isDuo && { backgroundColor: "#FB7185", borderColor: "#FB7185" }]}
                      >
                        <Ionicons name="people" size={12} color={isDuo ? "#FFFFFF" : "#FBCFE8"} />
                        <Text style={[styles.miniChipText, isDuo && { color: "#FFFFFF" }]}>{p.name}</Text>
                      </Pressable>
                    );
                  })}
                </>
              )}
            </ScrollView>
          )}

          <View style={styles.sensRow}>
            <SensitivitySelector
              value={job.sensitivity}
              onChange={(mode) => runRequery({ sensitivity: mode })}
              compact
            />
          </View>

          <View style={styles.tabs}>
            {(
              [
                ["all", `All (${job.matches.length})`],
                ["solo", `Solo (${job.solo_count})`],
                ["group", `Group (${job.group_count})`],
                ["favorites", `Favs (${job.favorite_count})`],
              ] as [FilterTab, string][]
            ).map(([key, label]) => {
              const active = topPickPhotos === null && tab === key;
              return (
                <Pressable
                  key={key}
                  onPress={() => {
                    setTopPickMode(null);
                    setTopPickPhotos(null);
                    setTab(key);
                  }}
                  style={[styles.tab, active && { backgroundColor: theme.gold }]}
                >
                  <Text style={[styles.tabText, active && { color: "#18181B" }]}>{label}</Text>
                </Pressable>
              );
            })}
          </View>

          {coStars.length > 0 && (
            <View style={{ marginTop: 12 }}>
              <Text style={styles.coStarHeading}>Faces Found With You (Tap Any Face):</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.coStarRow}>
                {coStars.map((cs) => {
                  const isOpen = activeCoStar?.face_key === cs.face_key;
                  const label = cs.name || `${cs.together_count} with you`;
                  return (
                    <Pressable
                      key={cs.face_key}
                      onPress={() => {
                        if (isOpen) {
                          setActiveCoStar(null);
                        } else {
                          setActiveCoStar(cs);
                          setCoStarNameInput(cs.name || "");
                        }
                      }}
                      style={styles.coStarStoryItem}
                    >
                      <View
                        style={[
                          styles.coStarRing,
                          { borderColor: isOpen ? "#38BDF8" : theme.gold },
                          isOpen && { transform: [{ scale: 1.07 }] },
                        ]}
                      >
                        {cs.avatar_data_url ? (
                          <Image source={{ uri: cs.avatar_data_url }} style={styles.coStarAvatar} />
                        ) : (
                          <Ionicons name="person-circle" size={34} color="#FDE047" />
                        )}
                        <View style={[styles.coStarCountBadge, { backgroundColor: theme.accent }]}>
                          <Text style={styles.coStarCountBadgeText}>{cs.total_count}</Text>
                        </View>
                      </View>
                      <Text style={styles.coStarText} numberOfLines={1}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              {activeCoStar && (
                <View style={styles.coStarDrawer}>
                  <TextInput
                    value={coStarNameInput}
                    onChangeText={setCoStarNameInput}
                    placeholder="Name this person (e.g. Sister)"
                    placeholderTextColor="rgba(255,255,255,0.55)"
                    style={styles.coStarInput}
                  />
                  <Pressable
                    onPress={() => handleFocusPerson(activeCoStar.face_key, "person_all", coStarNameInput)}
                    style={[styles.coStarActionBtn, { backgroundColor: "#E11D48" }]}
                  >
                    <Text style={styles.coStarActionText}>All Her/His ({activeCoStar.total_count})</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => handleFocusPerson(activeCoStar.face_key, "together", coStarNameInput)}
                    style={[styles.coStarActionBtn, { backgroundColor: "#7C3AED" }]}
                  >
                    <Text style={styles.coStarActionText}>Together ({activeCoStar.together_count})</Text>
                  </Pressable>
                </View>
              )}
            </View>
          )}

          {job.matches.length > 0 && (
            <View style={{ marginTop: 10, gap: 6 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.topPickRow}>
                <Text style={styles.switcherLabel}>Pick Count:</Text>
                {[5, 10, 15, 20].map((n) => {
                  const active = parsedPickCount === n;
                  return (
                    <Pressable
                      key={n}
                      onPress={() => {
                        setPickCountText(String(n));
                        if (topPickMode) {
                          handleSelectTopPicks(topPickMode, n, true);
                        }
                      }}
                      style={[styles.countChip, active && { backgroundColor: "#FFFFFF", borderColor: "#FFFFFF" }]}
                    >
                      <Text style={[styles.countChipText, active && { color: "#18181B" }]}>{n}</Text>
                    </Pressable>
                  );
                })}
                <TextInput
                  value={pickCountText}
                  onChangeText={(txt) => setPickCountText(txt.replace(/[^0-9]/g, ""))}
                  keyboardType="numeric"
                  placeholder="N"
                  placeholderTextColor="rgba(255,255,255,0.5)"
                  style={styles.customCountInput}
                />

                {(
                  [
                    ["all", `Best ${parsedPickCount} Mix`],
                    ["solo", `Best ${parsedPickCount} Solo`],
                    ["group", job.partner_profile_id ? `Best ${parsedPickCount} Together` : `Best ${parsedPickCount} Group`],
                  ] as [TopPickMode, string][]
                ).map(([mode, label]) => {
                  const active = topPickMode === mode;
                  return (
                    <Pressable
                      key={mode}
                      onPress={() => handleSelectTopPicks(mode)}
                      disabled={loadingTopPicks}
                      style={[
                        styles.topPickPill,
                        active && { backgroundColor: "#FDE047", borderColor: "#FDE047" },
                      ]}
                    >
                      <Ionicons name="sparkles" size={12} color={active ? "#18181B" : "#FDE047"} />
                      <Text style={[styles.topPickPillText, active && { color: "#18181B" }]}>{label}</Text>
                    </Pressable>
                  );
                })}
                {topPickPhotos !== null && (
                  <Pressable
                    onPress={() => setReelVisible(true)}
                    style={[styles.topPickReelBtn, { backgroundColor: theme.accent }]}
                  >
                    <Ionicons name="film-outline" size={13} color="#FFFFFF" />
                    <Text style={styles.topPickReelText}>Make MP4 Reel</Text>
                  </Pressable>
                )}
              </ScrollView>
            </View>
          )}

          {chapters.length > 1 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chapterRow}>
              <Pressable
                onPress={() => setChapter("ALL")}
                style={[styles.chapterPill, chapter === "ALL" && styles.chapterPillActive]}
              >
                <Text style={[styles.chapterText, chapter === "ALL" && styles.chapterTextActive]}>
                  All Functions
                </Text>
              </Pressable>
              {chapters.map((ch) => {
                const active = chapter === ch.name;
                return (
                  <Pressable
                    key={ch.name}
                    onPress={() => setChapter(ch.name)}
                    style={[styles.chapterPill, active && styles.chapterPillActive]}
                  >
                    <Text style={[styles.chapterText, active && styles.chapterTextActive]}>
                      {ch.name} ({ch.count})
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}
        </View>
      </View>

      {(requerying || job.status === "scanning") && (
        <View style={[styles.loadingBanner, { backgroundColor: theme.accentSoft }]}>
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={[styles.loadingBannerText, { color: theme.accent }]}>
            {requerying
              ? "Updating instant matches..."
              : `Scanning remaining photos (${job.scanned_photos}/${job.total_photos}) — new matches pop in live`}
          </Text>
        </View>
      )}

      {driveExport && (
        <View style={[styles.driveBanner, driveExport.status === "failed" && styles.driveBannerError]}>
          <View style={{ flex: 1 }}>
            <Text style={styles.driveBannerTitle}>
              {driveExport.status === "running"
                ? `Saving to Google Drive (${driveExport.copied}/${driveExport.total})...`
                : driveExport.status === "completed"
                ? `Drive Folder Ready (${driveExport.copied}/${driveExport.total} photos)`
                : "Google Drive Export Issue"}
            </Text>
            <Text style={styles.driveBannerSub} numberOfLines={1}>
              {driveExport.folder_url || driveExport.message}
            </Text>
          </View>
          {driveExport.folder_url ? (
            <View style={styles.driveBannerActions}>
              <Pressable
                onPress={async () => {
                  await Clipboard.setStringAsync(driveExport.folder_url);
                  showAlert("Link Copied", driveExport.folder_url);
                }}
                style={styles.driveBannerBtn}
              >
                <Ionicons name="copy-outline" size={14} color="#166534" />
                <Text style={styles.driveBannerBtnText}>Copy</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  if (Platform.OS === "web" && typeof window !== "undefined") {
                    window.open(driveExport.folder_url, "_blank", "noopener,noreferrer");
                  } else {
                    Linking.openURL(driveExport.folder_url);
                  }
                }}
                style={[styles.driveBannerBtn, { backgroundColor: "#166534" }]}
              >
                <Ionicons name="open-outline" size={14} color="#FFFFFF" />
                <Text style={[styles.driveBannerBtnText, { color: "#FFFFFF" }]}>Open</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      )}

      {filtered.length === 0 ? (
        <View style={styles.empty}>
          <Ionicons name="images-outline" size={50} color="#A1A1AA" />
          <Text style={styles.emptyTitle}>
            {tab === "favorites" ? "No favorite photos yet" : "No photos at this filter"}
          </Text>
          <Text style={styles.emptySub}>
            {tab === "favorites"
              ? "Tap the heart icon on any photo you love to shortlist it before saving."
              : "Try switching strictness to Broad or clearing the Together filter."}
          </Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          key={numCols}
          numColumns={numCols}
          keyExtractor={(item) => item.file_id}
          initialNumToRender={15}
          maxToRenderPerBatch={15}
          windowSize={5}
          contentContainerStyle={[styles.grid, { width: containerW, alignSelf: "center" }]}
          columnWrapperStyle={{ gap, marginBottom: gap }}
          renderItem={({ item, index }) => (
            <PhotoTile
              item={item}
              size={tileSize}
              selected={selectedIds.has(item.file_id)}
              accent={theme.accent}
              oauthToken={oauthToken}
              onPress={() => setPreviewIdx(index)}
              onToggleSelect={() => toggleSelect(item.file_id)}
              onToggleFavorite={() => handleToggleFavorite(item)}
            />
          )}
        />
      )}

      {selectedIds.size > 0 && (
        <View style={styles.footerBar}>
          <View style={styles.footerRow}>
            <Pressable
              onPress={handleSaveToDrive}
              disabled={savingBatch}
              style={[styles.driveCta, { backgroundColor: "#15803D" }]}
            >
              {savingBatch ? (
                <>
                  <ActivityIndicator color="#FFFFFF" />
                  <Text style={styles.downloadText}>{saveProgress || "Saving to Drive..."}</Text>
                </>
              ) : (
                <>
                  <Ionicons name="logo-google" size={18} color="#FFFFFF" />
                  <Text style={styles.downloadText}>
                    Save {selectedIds.size} to My Drive Link
                  </Text>
                </>
              )}
            </Pressable>

            {selectedIds.size <= 25 && (
              <Pressable
                onPress={() => setReelVisible(true)}
                disabled={savingBatch}
                style={[styles.reelFooterBtn, { backgroundColor: theme.gold }]}
              >
                <Ionicons name="film-outline" size={18} color="#18181B" />
                <Text style={styles.reelFooterText}>Reel</Text>
              </Pressable>
            )}

            <Pressable
              onPress={handleSaveSelected}
              disabled={savingBatch}
              style={[styles.zipBtn, { backgroundColor: theme.accent }]}
            >
              <Ionicons name="cloud-download-outline" size={18} color="#FFFFFF" />
              <Text style={styles.zipBtnText}>
                {Platform.OS === "web" ? "ZIP" : "Phone"}
              </Text>
            </Pressable>
          </View>
        </View>
      )}

      <PhotoPreviewModal
        photos={filtered}
        index={previewIdx}
        backendUrl={backendUrl}
        jobId={job.job_id}
        oauthToken={oauthToken}
        selectedIds={selectedIds}
        onChangeIndex={setPreviewIdx}
        onToggleSelect={toggleSelect}
        onToggleFavorite={handleToggleFavorite}
        onSave={handleSaveOne}
        onFocusPerson={handleFocusPerson}
      />

      <MemoryReelModal
        visible={reelVisible}
        backendUrl={backendUrl}
        jobId={job.job_id}
        photos={reelTargets}
        theme={theme}
        profileLabel={activeProfile?.name || "Your"}
        oauthToken={oauthToken}
        onClose={() => setReelVisible(false)}
      />

      <ConfettiBurst
        visible={showConfetti}
        colors={theme.bulbColors}
        onDone={() => setShowConfetti(false)}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerOuter: { borderBottomLeftRadius: 22, borderBottomRightRadius: 22 },
  header: { width: "100%", maxWidth: 980, alignSelf: "center", paddingHorizontal: 14, paddingTop: 12, paddingBottom: 14 },
  headerTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  backIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontFamily: DISPLAY_SERIF_FONT, fontSize: 20, fontWeight: "800", color: "#FFFFFF" },
  subtitle: { fontSize: 11.5, color: "rgba(255,255,255,0.82)", marginTop: 1 },
  iconActionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
  },
  reelBtnText: { fontSize: 12, fontWeight: "800", color: "#18181B" },
  shareIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  selectAllBtn: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7, borderWidth: 1 },
  selectAllText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  switcherRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  switcherLabel: { color: "rgba(255,255,255,0.75)", fontSize: 11.5, fontWeight: "700" },
  miniChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    backgroundColor: "rgba(255,255,255,0.12)",
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  miniChipText: { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },
  sensRow: { marginTop: 10 },
  tabs: { flexDirection: "row", gap: 6, marginTop: 10 },
  tab: { flex: 1, paddingVertical: 7, borderRadius: 10, backgroundColor: "rgba(255,255,255,0.12)", alignItems: "center" },
  tabText: { fontSize: 11.5, fontWeight: "700", color: "#F4F4F5" },
  topPickRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  countChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  countChipText: { fontSize: 11.5, fontWeight: "700", color: "#FFFFFF" },
  customCountInput: {
    width: 42,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.3)",
    backgroundColor: "rgba(255,255,255,0.12)",
    color: "#FFFFFF",
    textAlign: "center",
    fontSize: 12,
    fontWeight: "700",
    paddingHorizontal: 4,
  },
  coStarHeading: { color: "rgba(255,255,255,0.82)", fontSize: 11, fontWeight: "700", marginBottom: 7 },
  coStarRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingRight: 8 },
  coStarStoryItem: { alignItems: "center", width: 64 },
  coStarRing: {
    width: 54,
    height: 54,
    borderRadius: 27,
    borderWidth: 2.2,
    padding: 2,
    backgroundColor: "#18181B",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
  },
  coStarAvatar: { width: "100%", height: "100%", borderRadius: 24, backgroundColor: "#27272A" },
  coStarCountBadge: {
    position: "absolute",
    bottom: -3,
    right: -4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: "#FFFFFF",
  },
  coStarCountBadgeText: { color: "#FFFFFF", fontSize: 9.5, fontWeight: "800" },
  coStarText: { color: "#FFFFFF", fontSize: 10.5, fontWeight: "700", marginTop: 5, textAlign: "center" },
  coStarDrawer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    marginTop: 7,
    flexWrap: "wrap",
  },
  coStarInput: {
    flex: 1,
    minWidth: 150,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    backgroundColor: "rgba(0,0,0,0.25)",
    color: "#FFFFFF",
    paddingHorizontal: 10,
    fontSize: 12,
  },
  coStarActionBtn: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 9,
  },
  coStarActionText: { color: "#FFFFFF", fontSize: 11.5, fontWeight: "800" },
  topPickPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(253,224,71,0.45)",
    backgroundColor: "rgba(253,224,71,0.12)",
  },
  topPickPillText: { fontSize: 11.5, fontWeight: "700", color: "#FEF08A" },
  topPickReelBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  topPickReelText: { fontSize: 11.5, fontWeight: "800", color: "#FFFFFF" },
  chapterRow: { gap: 8, marginTop: 10 },
  chapterPill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.12)",
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.22)",
  },
  chapterPillActive: { backgroundColor: "#FFFFFF", borderColor: "#FFFFFF" },
  chapterText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF" },
  chapterTextActive: { color: "#18181B" },
  loadingBanner: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 8, paddingHorizontal: 12 },
  loadingBannerText: { fontSize: 12.5, fontWeight: "600" },
  grid: { padding: 12, paddingBottom: 96 },
  tile: { borderRadius: 12, overflow: "hidden", backgroundColor: "#EAE4E0", position: "relative", borderWidth: 2, borderColor: "transparent" },
  tileImg: { width: "100%", height: "100%" },
  tileSpinner: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(250,247,245,0.55)" },
  tileError: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 6 },
  tileErrorText: { fontSize: 10.5, color: "#71717A", marginTop: 4, fontWeight: "600" },
  selectedTint: { ...StyleSheet.absoluteFill },
  bottomLeftRow: { position: "absolute", left: 6, bottom: 6, flexDirection: "row", alignItems: "center", gap: 4 },
  confBadge: { backgroundColor: "rgba(24,24,27,0.74)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  confText: { color: "#FFFFFF", fontSize: 10.5, fontWeight: "700" },
  groupMini: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    backgroundColor: "rgba(124,58,237,0.82)",
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  groupMiniText: { color: "#FFFFFF", fontSize: 10, fontWeight: "700" },
  savedMini: { width: 18, height: 18, borderRadius: 9, backgroundColor: "#15803D", alignItems: "center", justifyContent: "center" },
  heartWrap: {
    position: "absolute",
    top: 5,
    left: 5,
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: "rgba(24,24,27,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  checkWrap: { position: "absolute", top: 5, right: 5, backgroundColor: "rgba(255,255,255,0.84)", borderRadius: 14 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  emptyTitle: { fontSize: 17, fontWeight: "700", color: "#18181B", marginTop: 12 },
  emptySub: { fontSize: 13.5, color: "#71717A", textAlign: "center", marginTop: 6, lineHeight: 19 },
  footerBar: { position: "absolute", left: 0, right: 0, bottom: 0, padding: 14, backgroundColor: "rgba(255,255,255,0.96)", borderTopWidth: 1, borderTopColor: "#EFE9E6" },
  footerRow: { width: "100%", maxWidth: 640, alignSelf: "center", flexDirection: "row", gap: 10 },
  driveCta: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15, paddingHorizontal: 14, borderRadius: 14 },
  reelFooterBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5, paddingVertical: 15, paddingHorizontal: 14, borderRadius: 14 },
  reelFooterText: { color: "#18181B", fontSize: 14.5, fontWeight: "800" },
  zipBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 15, paddingHorizontal: 18, borderRadius: 14 },
  zipBtnText: { color: "#FFFFFF", fontSize: 14.5, fontWeight: "800" },
  driveBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: "#DCFCE7",
    borderBottomWidth: 1,
    borderBottomColor: "#86EFAC",
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  driveBannerError: { backgroundColor: "#FEE2E2", borderBottomColor: "#FCA5A5" },
  driveBannerTitle: { fontSize: 13, fontWeight: "800", color: "#14532D" },
  driveBannerSub: { fontSize: 11.5, color: "#166534", marginTop: 1 },
  driveBannerActions: { flexDirection: "row", gap: 6 },
  driveBannerBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#FFFFFF",
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#86EFAC",
  },
  driveBannerBtnText: { fontSize: 12, fontWeight: "700", color: "#166534" },
  downloadCta: { width: "100%", maxWidth: 540, alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, paddingVertical: 15, borderRadius: 14 },
  downloadText: { color: "#FFFFFF", fontSize: 15, fontWeight: "800" },
});
