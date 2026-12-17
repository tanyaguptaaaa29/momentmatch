import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import * as Clipboard from "expo-clipboard";
import * as ImagePicker from "expo-image-picker";
import { Ionicons } from "@expo/vector-icons";
import { deleteProfile, fetchProfiles, fetchRecentScans, saveNamedProfile } from "../api/client";
import { showAlert } from "../utils/alerts";
import { requestGoogleDriveAccessToken } from "../utils/googleAuth";
import { EventBackdrop } from "../components/EventBackdrop";
import { SensitivitySelector } from "../components/SensitivitySelector";
import { DISPLAY_SERIF_FONT, EVENT_THEME_LIST, EventTheme, EventThemeId } from "../theme/eventThemes";
import { AuthUser, ProfileSummary, RecentScanSummary, SelfieAsset, SensitivityMode } from "../types";

const HERO_PREVIEW_TABS = [
  {
    id: 0,
    pill: "1. Drive Link",
    badge: "Haldi • Sangeet • Baraat",
    headline: "7,800+ Wedding Photos Indexed Fast",
    caption: "No 100-photo paywall. Scans every subfolder automatically.",
    statA: "All Functions",
    statB: "7d Cache",
  },
  {
    id: 1,
    pill: "2. Tap Faces",
    badge: "Auto Face Discovery",
    headline: "Tap Sister, Mom, or Bestie's Face",
    caption: "Click any face in a group shot to instantly pull all their solo & duo photos.",
    statA: "You • 99%",
    statB: "Sister • 184",
  },
  {
    id: 2,
    pill: "3. Drive + MP4",
    badge: "Zero Device Storage",
    headline: "Save to My Drive Link + 9:16 Reel",
    caption: "Copy all your selected photos straight to your Google Drive & export trending MP4s.",
    statA: "Drive Folder",
    statB: "MP4 Reel",
  },
];

interface Props {
  theme: EventTheme;
  onSelectTheme: (id: EventThemeId) => void;
  backendUrl: string;
  onChangeBackendUrl: (url: string) => void;
  oauthToken: string;
  onChangeOauthToken: (tok: string) => void;
  googleClientId: string;
  onChangeGoogleClientId: (id: string) => void;
  authUser: AuthUser | null;
  onOpenAuth: () => void;
  onLogout: () => void;
  onSubmitScan: (payload: {
    driveUrl: string;
    sensitivity: SensitivityMode;
    useSavedSelfie: boolean;
    profileId?: string;
    profileName?: string;
    selfies: SelfieAsset[];
  }) => Promise<void>;
  onOpenRecentJob: (jobId: string) => Promise<void>;
}

export const HomeScreen: React.FC<Props> = ({
  theme,
  onSelectTheme,
  backendUrl,
  onChangeBackendUrl,
  oauthToken,
  onChangeOauthToken,
  googleClientId,
  onChangeGoogleClientId,
  authUser,
  onOpenAuth,
  onLogout,
  onSubmitScan,
  onOpenRecentJob,
}) => {
  const { width } = useWindowDimensions();
  const isWide = width >= 780;

  const [driveUrl, setDriveUrl] = useState("");
  const [sensitivity, setSensitivity] = useState<SensitivityMode>("balanced");
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string | null>(null);
  const [addingNewPerson, setAddingNewPerson] = useState(false);
  const [personName, setPersonName] = useState("");
  const [selfies, setSelfies] = useState<SelfieAsset[]>([]);
  const [savingProfile, setSavingProfile] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [recentScans, setRecentScans] = useState<RecentScanSummary[]>([]);
  const [openingJobId, setOpeningJobId] = useState<string | null>(null);
  const [heroTab, setHeroTab] = useState(1);

  useEffect(() => {
    let cancelled = false;
    setSelectedProfileId(null);
    fetchRecentScans(backendUrl)
      .then((rows) => {
        if (!cancelled) setRecentScans(rows);
      })
      .catch(() => {
        if (!cancelled) setRecentScans([]);
      });
    fetchProfiles(backendUrl)
      .then((list) => {
        if (!cancelled) {
          setProfiles(list);
          if (list.length > 0) {
            setSelectedProfileId(list[0].profile_id);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setProfiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [backendUrl, authUser?.user_id]);

  const activeProfile = profiles.find((p) => p.profile_id === selectedProfileId) || null;
  const usingSaved = selfies.length === 0 && !addingNewPerson && activeProfile !== null;
  const hasLink = driveUrl.trim().length > 6;
  const hasFace = selfies.length > 0 || usingSaved;

  const handlePasteLink = async () => {
    const text = await Clipboard.getStringAsync();
    if (text) {
      setDriveUrl(text.trim());
      setFormError(null);
    } else {
      showAlert("Clipboard Empty", "Copy a Google Drive folder link first, then tap Paste.");
    }
  };

  const pickFromGallery = async () => {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      showAlert("Permission Required", "Allow photo library access to pick a selfie.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsMultipleSelection: true,
      selectionLimit: 3 - selfies.length,
      quality: 0.85,
    });
    if (!result.canceled && result.assets.length > 0) {
      const added = result.assets.map((a) => ({
        uri: a.uri,
        fileName: a.fileName,
        mimeType: a.mimeType,
      }));
      setSelfies((prev) => [...prev, ...added].slice(0, 3));
      setFormError(null);
    }
  };

  const takeSelfie = async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      showAlert("Camera Permission", "Allow camera access to snap a quick selfie.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      cameraType: ImagePicker.CameraType.front,
      quality: 0.85,
    });
    if (!result.canceled && result.assets.length > 0) {
      const a = result.assets[0];
      setSelfies((prev) => [...prev, { uri: a.uri, fileName: a.fileName, mimeType: a.mimeType }].slice(0, 3));
      setFormError(null);
    }
  };

  const removeSelfie = (idx: number) => {
    setSelfies((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSavePersonOnly = async () => {
    if (selfies.length === 0) {
      showAlert("Selfie Needed", "Pick or snap 1–3 clear photos of this person first.");
      return;
    }
    setSavingProfile(true);
    setFormError(null);
    try {
      const created = await saveNamedProfile({
        backendUrl,
        name: personName.trim() || (profiles.length === 0 ? "Me" : `Person ${profiles.length + 1}`),
        selfies,
      });
      const updated = await fetchProfiles(backendUrl);
      setProfiles(updated);
      setSelectedProfileId(created.profile_id);
      setSelfies([]);
      setPersonName("");
      setAddingNewPerson(false);
    } catch (err: any) {
      const msg = err?.message || "No clear face found in that photo.";
      setFormError(msg);
      showAlert("Could Not Save Person", msg);
    } finally {
      setSavingProfile(false);
    }
  };

  const handleDeleteProfile = async (profileId: string) => {
    try {
      await deleteProfile(backendUrl, profileId);
      const next = profiles.filter((p) => p.profile_id !== profileId);
      setProfiles(next);
      if (selectedProfileId === profileId) {
        setSelectedProfileId(next.length > 0 ? next[0].profile_id : null);
      }
    } catch {
      // Ignore transient delete errors
    }
  };

  const handleStart = async () => {
    setFormError(null);
    if (!driveUrl.trim()) {
      const msg = "Paste the wedding or event Google Drive folder link.";
      setFormError(msg);
      showAlert("Drive Link Needed", msg);
      return;
    }
    if (selfies.length === 0 && !activeProfile) {
      const msg = "Upload or take at least 1 clear photo of your face.";
      setFormError(msg);
      showAlert("Selfie Needed", msg);
      return;
    }
    setSubmitting(true);
    try {
      await onSubmitScan({
        driveUrl,
        sensitivity,
        useSavedSelfie: selfies.length === 0 && activeProfile !== null,
        profileId: selfies.length === 0 && activeProfile ? activeProfile.profile_id : undefined,
        profileName: selfies.length > 0 ? personName.trim() || "Me" : undefined,
        selfies,
      });
    } catch (err: any) {
      const msg = err?.message || "Please verify your link and backend server.";
      setFormError(msg);
      showAlert("Could Not Start Scan", msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReopen = async (jobId: string) => {
    setOpeningJobId(jobId);
    try {
      await onOpenRecentJob(jobId);
    } catch (err: any) {
      const msg = err?.message || "Scan may have expired.";
      setFormError(msg);
      showAlert("Could Not Open Scan", msg);
    } finally {
      setOpeningJobId(null);
    }
  };

  const activePreview = HERO_PREVIEW_TABS[heroTab];

  return (
    <View style={styles.root}>
      <EventBackdrop theme={theme} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.pageMax}>
          {/* Top Brand Nav Bar (Shaadi / Jeevansathi inspired) */}
          <View style={styles.topNav}>
            <View style={styles.brandRow}>
              <View style={[styles.brandIcon, { backgroundColor: theme.accent, borderColor: theme.gold }]}>
                <Ionicons name={theme.icon} size={18} color="#FFFFFF" />
              </View>
              <View>
                <Text style={styles.brandTitle}>MomentMatch</Text>
                <Text style={[styles.brandTag, { color: theme.gold }]}>{theme.tagline}</Text>
              </View>
            </View>

            <View style={styles.navRight}>
              <View style={styles.themeBar}>
                {EVENT_THEME_LIST.map((item) => {
                  const active = item.id === theme.id;
                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => onSelectTheme(item.id)}
                      style={({ pressed }) => [
                        styles.themePill,
                        active && { backgroundColor: "#FFFFFF", borderColor: theme.gold },
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Ionicons name={item.icon} size={13} color={active ? item.accent : "#FCE7F3"} />
                      <Text style={[styles.themePillText, active && { color: "#18181B" }]}>{item.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {authUser ? (
                <View style={styles.accountPill}>
                  {authUser.avatar_url ? (
                    <Image source={{ uri: authUser.avatar_url }} style={styles.accountAvatar} />
                  ) : (
                    <View style={[styles.accountAvatarFallback, { backgroundColor: theme.gold }]}>
                      <Text style={styles.accountInitial}>
                        {(authUser.name || authUser.email || "U").charAt(0).toUpperCase()}
                      </Text>
                    </View>
                  )}
                  <Text style={styles.accountName} numberOfLines={1}>
                    {authUser.name.split(" ")[0]}
                  </Text>
                  <Pressable onPress={onLogout} hitSlop={8} style={styles.logoutBtn}>
                    <Ionicons name="log-out-outline" size={14} color="#FDE68A" />
                    <Text style={styles.logoutText}>Sign Out</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable onPress={onOpenAuth} style={[styles.themePill, { borderColor: theme.gold }]}>
                  <Ionicons name="person-circle-outline" size={15} color={theme.gold} />
                  <Text style={[styles.themePillText, { color: theme.gold }]}>Sign In</Text>
                </Pressable>
              )}
            </View>
          </View>

          {/* Editorial Hero Showcase */}
          <View style={[styles.heroGrid, isWide && styles.heroGridWide]}>
            <View style={[styles.heroLeft, isWide && { flex: 1.15 }]}>
              <View style={[styles.editionBadge, { borderColor: "rgba(252,211,77,0.5)" }]}>
                <Ionicons name="sparkles" size={12} color={theme.gold} />
                <Text style={[styles.editionBadgeText, { color: theme.gold }]}>
                  INDIA'S SMARTEST WEDDING ALBUM FINDER
                </Text>
              </View>

              <Text style={styles.heroHeadline}>
                Every Shaadi Moment of You &amp; Your Family, Found in Seconds.
              </Text>

              <Text style={styles.heroSubtitle}>
                Skip scrolling through 5,000+ Drive photos. Upload one selfie to unlock solo portraits,
                sister/family group shots, your own Drive link, and trending 9:16 MP4 Reels.
              </Text>

              <View style={styles.trustBar}>
                <View style={styles.trustItem}>
                  <Text style={[styles.trustValue, { color: theme.gold }]}>99%</Text>
                  <Text style={styles.trustLabel}>Face Match</Text>
                </View>
                <View style={styles.trustDivider} />
                <View style={styles.trustItem}>
                  <Text style={[styles.trustValue, { color: theme.gold }]}>Unlimited</Text>
                  <Text style={styles.trustLabel}>Drive Photos</Text>
                </View>
                <View style={styles.trustDivider} />
                <View style={styles.trustItem}>
                  <Text style={[styles.trustValue, { color: theme.gold }]}>1-Click</Text>
                  <Text style={styles.trustLabel}>MP4 &amp; Drive</Text>
                </View>
              </View>
            </View>

            {/* Interactive Flip Preview Showcase */}
            <View style={[styles.heroCard, isWide && { flex: 0.95 }]}>
              <View style={styles.heroTabRow}>
                {HERO_PREVIEW_TABS.map((t) => {
                  const active = t.id === heroTab;
                  return (
                    <Pressable
                      key={t.id}
                      onPress={() => setHeroTab(t.id)}
                      style={[
                        styles.heroTabPill,
                        active && { backgroundColor: theme.gold, borderColor: theme.gold },
                      ]}
                    >
                      <Text style={[styles.heroTabText, active && { color: "#18181B" }]}>{t.pill}</Text>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.showcaseBody}>
                <View style={[styles.showcaseMiniTag, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.showcaseMiniTagText, { color: theme.accent }]}>{activePreview.badge}</Text>
                </View>
                <Text style={styles.showcaseTitle}>{activePreview.headline}</Text>
                <Text style={styles.showcaseDesc}>{activePreview.caption}</Text>

                <View style={styles.showcaseAvatarRow}>
                  <View style={[styles.demoAvatarRing, { borderColor: theme.gold }]}>
                    <Ionicons name="person" size={18} color={theme.accent} />
                  </View>
                  <View style={[styles.demoAvatarRing, styles.demoAvatarOverlap, { borderColor: "#FB7185" }]}>
                    <Ionicons name="people" size={18} color="#7C3AED" />
                  </View>
                  <View style={styles.demoStatChip}>
                    <Text style={styles.demoStatText}>{activePreview.statA}</Text>
                  </View>
                  <View style={[styles.demoStatChip, { backgroundColor: theme.accentSoft }]}>
                    <Text style={[styles.demoStatText, { color: theme.accent }]}>{activePreview.statB}</Text>
                  </View>
                </View>
              </View>
            </View>
          </View>

          {/* Main Elevated Finder Card (Shaadi Search Card Style) */}
          <View style={styles.mainFormShell}>
            {/* Live Step Progress Indicator */}
            <View style={[styles.progressStrip, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}>
              <View style={styles.progressItem}>
                <Ionicons
                  name={hasLink ? "checkmark-circle" : "ellipse-outline"}
                  size={16}
                  color={hasLink ? "#15803D" : theme.accent}
                />
                <Text style={[styles.progressLabel, hasLink && { color: "#15803D" }]}>1. Event Link</Text>
              </View>
              <Ionicons name="chevron-forward" size={14} color="#A1A1AA" />
              <View style={styles.progressItem}>
                <Ionicons
                  name={hasFace ? "checkmark-circle" : "ellipse-outline"}
                  size={16}
                  color={hasFace ? "#15803D" : theme.accent}
                />
                <Text style={[styles.progressLabel, hasFace && { color: "#15803D" }]}>2. Selfie Ready</Text>
              </View>
              <Ionicons name="chevron-forward" size={14} color="#A1A1AA" />
              <View style={styles.progressItem}>
                <Ionicons name="sparkles" size={15} color={theme.accent} />
                <Text style={styles.progressLabel}>3. Match &amp; Reel</Text>
              </View>
            </View>

            {recentScans.length > 0 && (
              <View style={[styles.recentCard, { borderColor: theme.accentBorder }]}>
                <View style={styles.recentHeader}>
                  <Ionicons name="flash" size={16} color={theme.accent} />
                  <Text style={[styles.recentTitle, { color: theme.accent }]}>
                    Recent Event Albums (Instant Re-Open)
                  </Text>
                </View>
                {recentScans.slice(0, 3).map((item) => (
                  <Pressable
                    key={item.job_id}
                    onPress={() => handleReopen(item.job_id)}
                    disabled={openingJobId === item.job_id}
                    style={({ pressed }) => [styles.recentRow, pressed && { opacity: 0.85 }]}
                  >
                    <View style={[styles.recentIconBox, { backgroundColor: theme.accentSoft }]}>
                      <Ionicons name="images" size={16} color={theme.accent} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.recentFolder} numberOfLines={1}>
                        {item.total_photos} Event Photos • {item.indexed_faces} Faces Indexed
                      </Text>
                      <Text style={styles.recentMeta} numberOfLines={1}>
                        Folder ID: {item.folder_id}
                      </Text>
                    </View>
                    {openingJobId === item.job_id ? (
                      <ActivityIndicator size="small" color={theme.accent} />
                    ) : (
                      <View
                        style={[
                          styles.openPill,
                          { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
                        ]}
                      >
                        <Text style={[styles.openPillText, { color: theme.accent }]}>Open</Text>
                        <Ionicons name="arrow-forward" size={13} color={theme.accent} />
                      </View>
                    )}
                  </Pressable>
                ))}
              </View>
            )}

            {/* Step 1: Drive Link */}
            <View style={styles.sectionBlock}>
              <View style={styles.cardHeader}>
                <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>1</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>Paste Wedding Google Drive Link</Text>
                  <Text style={styles.cardSub}>Works across Haldi, Mehndi, Sangeet &amp; Wedding subfolders</Text>
                </View>
              </View>

              <View style={styles.inputRow}>
                <View style={styles.inputWrap}>
                  <Ionicons name="link-outline" size={17} color="#71717A" style={{ marginLeft: 12 }} />
                  <TextInput
                    value={driveUrl}
                    onChangeText={setDriveUrl}
                    placeholder="https://drive.google.com/drive/folders/..."
                    placeholderTextColor="#A1A1AA"
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={styles.input}
                  />
                  {driveUrl.length > 0 && (
                    <Pressable onPress={() => setDriveUrl("")} hitSlop={8} style={styles.clearIcon}>
                      <Ionicons name="close-circle" size={18} color="#A1A1AA" />
                    </Pressable>
                  )}
                </View>
                <Pressable
                  onPress={handlePasteLink}
                  style={({ pressed }) => [
                    styles.pasteBtn,
                    { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
                    pressed && { opacity: 0.85 },
                  ]}
                >
                  <Ionicons name="clipboard-outline" size={16} color={theme.accent} />
                  <Text style={[styles.pasteText, { color: theme.accent }]}>Paste</Text>
                </Pressable>
              </View>
            </View>

            <View style={styles.sectionDivider} />

            {/* Step 2: Story-Ring Profiles + Selfie */}
            <View style={styles.sectionBlock}>
              <View style={styles.cardHeader}>
                <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>2</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>Who Are We Finding?</Text>
                  <Text style={styles.cardSub}>
                    Tap a saved gold-ring profile or add a fresh selfie for Me, Sister, Mom, or Friends
                  </Text>
                </View>
                {usingSaved && (
                  <View style={styles.readyBadge}>
                    <Ionicons name="checkmark-circle" size={14} color="#15803D" />
                    <Text style={styles.readyText}>Selected</Text>
                  </View>
                )}
              </View>

              {profiles.length > 0 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.storyRingStrip}>
                  {profiles.map((p) => {
                    const selected = !addingNewPerson && selectedProfileId === p.profile_id && selfies.length === 0;
                    return (
                      <View key={p.profile_id} style={styles.storyItem}>
                        <Pressable
                          onPress={() => {
                            setAddingNewPerson(false);
                            setSelfies([]);
                            setSelectedProfileId(p.profile_id);
                          }}
                          style={[
                            styles.storyRingOuter,
                            { borderColor: selected ? theme.accent : theme.gold },
                            selected && { backgroundColor: theme.accentSoft, transform: [{ scale: 1.04 }] },
                          ]}
                        >
                          {p.preview_url ? (
                            <Image
                              source={{ uri: `${p.preview_url}?t=${encodeURIComponent(p.updated_at)}` }}
                              style={styles.storyAvatarImg}
                            />
                          ) : (
                            <View style={[styles.storyAvatarImg, styles.chipAvatarFallback]}>
                              <Ionicons name="person" size={22} color={theme.accent} />
                            </View>
                          )}
                          <Pressable
                            onPress={() => handleDeleteProfile(p.profile_id)}
                            hitSlop={6}
                            style={styles.storyDeleteBtn}
                          >
                            <Ionicons name="close" size={11} color="#FFFFFF" />
                          </Pressable>
                        </Pressable>
                        <Text
                          style={[styles.storyName, selected && { color: theme.accent, fontWeight: "800" }]}
                          numberOfLines={1}
                        >
                          {p.name}
                        </Text>
                      </View>
                    );
                  })}

                  <View style={styles.storyItem}>
                    <Pressable
                      onPress={() => {
                        setAddingNewPerson(true);
                        setSelfies([]);
                      }}
                      style={[
                        styles.storyRingOuter,
                        styles.addStoryRing,
                        { borderColor: addingNewPerson ? theme.accent : "#D4D4D8" },
                        addingNewPerson && { backgroundColor: theme.accentSoft },
                      ]}
                    >
                      <Ionicons name="add" size={24} color={theme.accent} />
                    </Pressable>
                    <Text style={[styles.storyName, { color: theme.accent, fontWeight: "700" }]}>Add Face</Text>
                  </View>
                </ScrollView>
              )}

              {(profiles.length === 0 || addingNewPerson || selfies.length > 0) && (
                <View style={styles.newPersonBox}>
                  <TextInput
                    value={personName}
                    onChangeText={setPersonName}
                    placeholder={profiles.length === 0 ? "Your Name (e.g. Tanya)" : "Person's Name (e.g. Sister, Mom)"}
                    placeholderTextColor="#A1A1AA"
                    style={styles.nameInput}
                  />
                  <View style={styles.actionRow}>
                    <Pressable
                      onPress={takeSelfie}
                      style={({ pressed }) => [
                        styles.pickBtn,
                        { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Ionicons name="camera-outline" size={18} color={theme.accent} />
                      <Text style={[styles.pickBtnText, { color: theme.accent }]}>Take Selfie</Text>
                    </Pressable>
                    <Pressable
                      onPress={pickFromGallery}
                      style={({ pressed }) => [
                        styles.pickBtn,
                        { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder },
                        pressed && { opacity: 0.85 },
                      ]}
                    >
                      <Ionicons name="images-outline" size={18} color={theme.accent} />
                      <Text style={[styles.pickBtnText, { color: theme.accent }]}>Upload Selfie</Text>
                    </Pressable>
                  </View>

                  <View style={styles.selfieTipRow}>
                    <Ionicons name="sunny-outline" size={14} color="#B45309" />
                    <Text style={styles.selfieTipText}>
                      Pro tip: Clear lighting &amp; no sunglasses = 99% accurate matching across crowds.
                    </Text>
                  </View>

                  {selfies.length > 0 && (
                    <>
                      <View style={styles.selfieGrid}>
                        {selfies.map((s, idx) => (
                          <View key={`${s.uri}_${idx}`} style={[styles.selfieTile, { borderColor: theme.accent }]}>
                            <Image source={{ uri: s.uri }} style={styles.selfieImg} />
                            <View style={styles.selfieTag}>
                              <Text style={styles.selfieTagText}>{idx === 0 ? "Main" : `Angle ${idx + 1}`}</Text>
                            </View>
                            <Pressable onPress={() => removeSelfie(idx)} style={styles.removeBadge}>
                              <Ionicons name="close" size={13} color="#FFFFFF" />
                            </Pressable>
                          </View>
                        ))}
                      </View>

                      {profiles.length > 0 && (
                        <Pressable
                          onPress={handleSavePersonOnly}
                          disabled={savingProfile}
                          style={[styles.saveProfileBtn, { borderColor: theme.accent }]}
                        >
                          {savingProfile ? (
                            <ActivityIndicator size="small" color={theme.accent} />
                          ) : (
                            <>
                              <Ionicons name="bookmark-outline" size={16} color={theme.accent} />
                              <Text style={[styles.saveProfileText, { color: theme.accent }]}>
                                Save "{personName.trim() || "Person"}" to Quick Switcher
                              </Text>
                            </>
                          )}
                        </Pressable>
                      )}
                    </>
                  )}
                </View>
              )}
            </View>

            <View style={styles.sectionDivider} />

            {/* Step 3: Sensitivity */}
            <View style={styles.sectionBlock}>
              <View style={styles.cardHeader}>
                <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>3</Text>
                <View style={{ flex: 1 }}>
                  <Text style={styles.cardTitle}>Match Strictness</Text>
                  <Text style={styles.cardSub}>Switch anytime in the gallery with zero re-scan wait</Text>
                </View>
              </View>
              <SensitivitySelector value={sensitivity} onChange={setSensitivity} />
            </View>

            <Pressable onPress={() => setShowAdvanced((v) => !v)} style={styles.advToggle}>
              <Ionicons name="settings-outline" size={15} color="#71717A" />
              <Text style={styles.advToggleText}>
                {showAdvanced ? "Hide Server & Google Drive Account Settings" : "Server & Google Drive Account Settings"}
              </Text>
              <Ionicons name={showAdvanced ? "chevron-up" : "chevron-down"} size={15} color="#71717A" />
            </Pressable>

            {showAdvanced && (
              <View style={styles.advBox}>
                <Text style={styles.advLabel}>Backend API URL</Text>
                <TextInput
                  value={backendUrl}
                  onChangeText={onChangeBackendUrl}
                  placeholder="http://localhost:8000"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.advInput}
                />
                <Text style={[styles.advLabel, { marginTop: 12 }]}>Google OAuth Client ID (for 1-click Save to Drive)</Text>
                <TextInput
                  value={googleClientId}
                  onChangeText={onChangeGoogleClientId}
                  placeholder="Paste xxxxx.apps.googleusercontent.com"
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={styles.advInput}
                />
                <Pressable
                  onPress={async () => {
                    try {
                      const tok = await requestGoogleDriveAccessToken(googleClientId);
                      onChangeOauthToken(tok);
                      showAlert("Google Connected", "Signed in! You can now save matched photos directly to a Google Drive folder.");
                    } catch (err: any) {
                      showAlert("Google Sign-In", err?.message || "Could not sign in with Google.");
                    }
                  }}
                  style={[styles.saveProfileBtn, { borderColor: theme.accentBorder, backgroundColor: theme.accentSoft, marginTop: 10 }]}
                >
                  <Ionicons name="logo-google" size={16} color={theme.accent} />
                  <Text style={[styles.saveProfileText, { color: theme.accent }]}>
                    {oauthToken ? "Google Drive Connected (Reconnect)" : "Sign in with Google Drive"}
                  </Text>
                </Pressable>
                <Text style={[styles.advLabel, { marginTop: 12 }]}>Google OAuth Token (Optional manual fallback)</Text>
                <TextInput
                  value={oauthToken}
                  onChangeText={onChangeOauthToken}
                  placeholder="Auto-filled after Google Sign-In, or paste Bearer token"
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry
                  style={styles.advInput}
                />
              </View>
            )}

            {formError && (
              <View style={styles.errorBanner}>
                <Ionicons name="alert-circle" size={18} color="#B91C1C" />
                <Text style={styles.errorBannerText}>{formError}</Text>
              </View>
            )}

            <Pressable
              onPress={handleStart}
              disabled={submitting}
              style={({ pressed }) => [
                styles.cta,
                { backgroundColor: theme.accent, shadowColor: theme.accent },
                submitting && styles.ctaDisabled,
                pressed && !submitting && { opacity: 0.92, transform: [{ scale: 0.99 }] },
              ]}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" />
              ) : (
                <>
                  <Ionicons name="sparkles" size={20} color="#FFFFFF" />
                  <Text style={styles.ctaText}>
                    {usingSaved ? `Find ${activeProfile?.name}'s Wedding Photos` : "Find My Photos Now"}
                  </Text>
                  <Ionicons name="arrow-forward" size={18} color="#FFFFFF" />
                </>
              )}
            </Pressable>
          </View>

          {/* Bottom Shaadi-Style Highlight Benefit Cards */}
          <View style={[styles.benefitsRow, !isWide && { flexDirection: "column" }]}>
            {[
              {
                icon: "scan-circle-outline" as const,
                title: "Tap Anyone's Face",
                desc: "Spot your sister, mom, or bestie in a group shot — tap their face to pull all their album photos.",
              },
              {
                icon: "logo-google" as const,
                title: "Your Own Drive Link",
                desc: "Instead of downloading gigabytes, copy your best picks straight into your own shareable Google Drive folder.",
              },
              {
                icon: "film-outline" as const,
                title: "Trending 9:16 Reels",
                desc: "Pick any count (5, 10, 20+) of top moments, add your trending song, and download a ready-to-post MP4.",
              },
            ].map((b) => (
              <View key={b.title} style={[styles.benefitCard, { borderColor: theme.accentBorder }]}>
                <View style={[styles.benefitIcon, { backgroundColor: theme.accentSoft }]}>
                  <Ionicons name={b.icon} size={22} color={theme.accent} />
                </View>
                <Text style={styles.benefitTitle}>{b.title}</Text>
                <Text style={styles.benefitDesc}>{b.desc}</Text>
              </View>
            ))}
          </View>

          <Text style={styles.privacyNote}>
            Built with love for wedding guests • Face embeddings stay private and auto-expire after 7 days.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 22, paddingBottom: 48 },
  pageMax: { width: "100%", maxWidth: 960, alignSelf: "center" },
  topNav: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginBottom: 22,
  },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  brandIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  brandTitle: { fontFamily: DISPLAY_SERIF_FONT, fontSize: 23, fontWeight: "800", color: "#FFFFFF" },
  brandTag: { fontSize: 11, fontWeight: "700", letterSpacing: 0.3 },
  navRight: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  themeBar: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  accountPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingVertical: 4,
    paddingLeft: 5,
    paddingRight: 10,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(252,211,77,0.45)",
    backgroundColor: "rgba(255,255,255,0.14)",
  },
  accountAvatar: { width: 22, height: 22, borderRadius: 11 },
  accountAvatarFallback: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  accountInitial: { fontSize: 11, fontWeight: "800", color: "#18181B" },
  accountName: { fontSize: 12, fontWeight: "700", color: "#FFFFFF", maxWidth: 90 },
  logoutBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingLeft: 6,
    borderLeftWidth: 1,
    borderLeftColor: "rgba(255,255,255,0.25)",
  },
  logoutText: { fontSize: 11, fontWeight: "700", color: "#FDE68A" },
  themePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.28)",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  themePillText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF" },
  heroGrid: { gap: 18, marginBottom: 22 },
  heroGridWide: { flexDirection: "row", alignItems: "center", gap: 26 },
  heroLeft: { gap: 10, minWidth: 0, flexShrink: 1 },
  editionBadge: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.08)",
  },
  editionBadgeText: { fontSize: 10.5, fontWeight: "800", letterSpacing: 0.7 },
  heroHeadline: {
    fontFamily: DISPLAY_SERIF_FONT,
    fontSize: 31,
    lineHeight: 38,
    fontWeight: "800",
    color: "#FFFFFF",
  },
  heroSubtitle: {
    fontSize: 14,
    lineHeight: 21,
    color: "rgba(255,255,255,0.88)",
  },
  trustBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 16,
    marginTop: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: "rgba(0,0,0,0.22)",
    alignSelf: "flex-start",
  },
  trustItem: { alignItems: "center" },
  trustValue: { fontSize: 16, fontWeight: "900" },
  trustLabel: { fontSize: 11, color: "rgba(255,255,255,0.8)", fontWeight: "600" },
  trustDivider: { width: 1, height: 24, backgroundColor: "rgba(255,255,255,0.22)" },
  heroCard: {
    backgroundColor: "rgba(255,255,255,0.98)",
    borderRadius: 22,
    padding: 16,
    borderWidth: 1.5,
    borderColor: "#FDE68A",
    shadowColor: "#000",
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
    minWidth: 0,
    flexShrink: 1,
  },
  heroTabRow: { flexDirection: "row", gap: 6, marginBottom: 12 },
  heroTabPill: {
    flex: 1,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#E4E4E7",
    backgroundColor: "#FAF7F5",
    alignItems: "center",
  },
  heroTabText: { fontSize: 11.5, fontWeight: "800", color: "#52525B" },
  showcaseBody: { gap: 6 },
  showcaseMiniTag: { alignSelf: "flex-start", paddingHorizontal: 9, paddingVertical: 3, borderRadius: 999 },
  showcaseMiniTagText: { fontSize: 11, fontWeight: "800" },
  showcaseTitle: { fontFamily: DISPLAY_SERIF_FONT, fontSize: 19, fontWeight: "800", color: "#18181B" },
  showcaseDesc: { fontSize: 13, color: "#52525B", lineHeight: 19 },
  showcaseAvatarRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, flexWrap: "wrap" },
  demoAvatarRing: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    backgroundColor: "#FFF1F5",
    alignItems: "center",
    justifyContent: "center",
  },
  demoAvatarOverlap: { marginLeft: -16, backgroundColor: "#F3E8FF" },
  demoStatChip: {
    backgroundColor: "#FEF3C7",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  demoStatText: { fontSize: 11.5, fontWeight: "800", color: "#92400E" },
  mainFormShell: {
    backgroundColor: "#FFFFFF",
    borderRadius: 24,
    padding: 20,
    borderWidth: 1,
    borderColor: "#F3E8E5",
    shadowColor: "#7A102E",
    shadowOpacity: 0.1,
    shadowRadius: 22,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
  },
  progressStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    flexWrap: "wrap",
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginBottom: 16,
  },
  progressItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  progressLabel: { fontSize: 12, fontWeight: "700", color: "#3F3F46" },
  recentCard: {
    backgroundColor: "#FFFBF9",
    borderRadius: 16,
    padding: 13,
    marginBottom: 16,
    borderWidth: 1,
  },
  recentHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 6 },
  recentTitle: { fontSize: 13, fontWeight: "800" },
  recentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#F4ECE8",
    marginTop: 6,
  },
  recentIconBox: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  recentFolder: { fontSize: 13.5, fontWeight: "700", color: "#18181B" },
  recentMeta: { fontSize: 11.5, color: "#71717A", marginTop: 1 },
  openPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 6, paddingHorizontal: 11, borderRadius: 999, borderWidth: 1 },
  openPillText: { fontSize: 12, fontWeight: "800" },
  sectionBlock: { paddingVertical: 4 },
  sectionDivider: { height: 1, backgroundColor: "#F4ECE8", marginVertical: 16 },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 11, marginBottom: 12 },
  stepNum: {
    width: 28,
    height: 28,
    borderRadius: 14,
    color: "#FFFFFF",
    textAlign: "center",
    lineHeight: 28,
    fontWeight: "800",
    fontSize: 13.5,
    overflow: "hidden",
  },
  cardTitle: { fontSize: 16.5, fontWeight: "800", color: "#18181B" },
  cardSub: { fontSize: 12.5, color: "#71717A", marginTop: 1 },
  readyBadge: { flexDirection: "row", alignItems: "center", gap: 4, backgroundColor: "#DCFCE7", paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999 },
  readyText: { fontSize: 11.5, fontWeight: "700", color: "#15803D" },
  storyRingStrip: { gap: 14, paddingVertical: 4, paddingHorizontal: 2, marginBottom: 10 },
  storyItem: { alignItems: "center", width: 72 },
  storyRingOuter: {
    width: 66,
    height: 66,
    borderRadius: 33,
    borderWidth: 2.5,
    padding: 3,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    backgroundColor: "#FFFFFF",
  },
  addStoryRing: { borderStyle: "dashed" },
  storyAvatarImg: { width: "100%", height: "100%", borderRadius: 30 },
  chipAvatarFallback: { backgroundColor: "#FAF7F5", alignItems: "center", justifyContent: "center" },
  storyDeleteBtn: {
    position: "absolute",
    top: -2,
    right: -2,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "#3F3F46",
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
    borderColor: "#FFFFFF",
  },
  storyName: { fontSize: 12, color: "#27272A", fontWeight: "600", marginTop: 5, textAlign: "center" },
  newPersonBox: { marginTop: 4 },
  nameInput: { borderWidth: 1.2, borderColor: "#E4E4E7", borderRadius: 12, paddingHorizontal: 13, paddingVertical: 11, fontSize: 14, color: "#18181B", backgroundColor: "#FFFBF9", marginBottom: 10 },
  inputRow: { flexDirection: "row", gap: 8, alignItems: "center" },
  inputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1.2,
    borderColor: "#E4E4E7",
    borderRadius: 13,
    backgroundColor: "#FFFBF9",
    paddingRight: 8,
  },
  input: { flex: 1, paddingHorizontal: 10, paddingVertical: 12, fontSize: 14, color: "#18181B" },
  clearIcon: { padding: 2 },
  pasteBtn: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1.2, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 13 },
  pasteText: { fontSize: 13, fontWeight: "800" },
  actionRow: { flexDirection: "row", gap: 10 },
  pickBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, borderWidth: 1.2, borderRadius: 13, paddingVertical: 12.5 },
  pickBtnText: { fontSize: 13.5, fontWeight: "800" },
  selfieTipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 10,
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  selfieTipText: { flex: 1, fontSize: 11.5, color: "#92400E", fontWeight: "600", lineHeight: 16 },
  selfieGrid: { flexDirection: "row", gap: 10, marginTop: 12 },
  selfieTile: { width: 84, height: 84, borderRadius: 16, overflow: "hidden", position: "relative", borderWidth: 2 },
  selfieImg: { width: "100%", height: "100%" },
  selfieTag: { position: "absolute", bottom: 4, left: 4, backgroundColor: "rgba(24,24,27,0.75)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  selfieTagText: { color: "#FFFFFF", fontSize: 10, fontWeight: "700" },
  removeBadge: { position: "absolute", top: 4, right: 4, width: 22, height: 22, borderRadius: 11, backgroundColor: "rgba(24,24,27,0.78)", alignItems: "center", justifyContent: "center" },
  saveProfileBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    marginTop: 12,
    borderWidth: 1.2,
    borderRadius: 12,
    paddingVertical: 10,
  },
  saveProfileText: { fontSize: 13.5, fontWeight: "700" },
  advToggle: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 10, marginTop: 6 },
  advToggleText: { fontSize: 12.5, color: "#71717A", fontWeight: "600" },
  advBox: { backgroundColor: "#FFFBF9", borderWidth: 1, borderColor: "#EFE9E6", borderRadius: 14, padding: 14, marginBottom: 12 },
  advLabel: { fontSize: 12.5, fontWeight: "700", color: "#3F3F46", marginBottom: 6 },
  advInput: { borderWidth: 1.2, borderColor: "#E4E4E7", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: "#18181B", backgroundColor: "#FFFFFF" },
  errorBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderColor: "#FCA5A5",
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 10,
  },
  errorBannerText: { flex: 1, color: "#991B1B", fontSize: 13, fontWeight: "600", lineHeight: 18 },
  cta: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, borderRadius: 16, paddingVertical: 16, marginTop: 6, shadowOpacity: 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 4 },
  ctaDisabled: { opacity: 0.65 },
  ctaText: { color: "#FFFFFF", fontSize: 16.5, fontWeight: "800" },
  benefitsRow: { flexDirection: "row", gap: 12, marginTop: 20 },
  benefitCard: {
    flex: 1,
    backgroundColor: "rgba(255,255,255,0.92)",
    borderRadius: 18,
    padding: 16,
    borderWidth: 1,
    gap: 6,
  },
  benefitIcon: { width: 40, height: 40, borderRadius: 12, alignItems: "center", justifyContent: "center", marginBottom: 2 },
  benefitTitle: { fontFamily: DISPLAY_SERIF_FONT, fontSize: 16, fontWeight: "800", color: "#18181B" },
  benefitDesc: { fontSize: 12.5, color: "#52525B", lineHeight: 18 },
  privacyNote: { textAlign: "center", fontSize: 12, color: "#71717A", marginTop: 18, lineHeight: 17 },
});
