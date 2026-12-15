import React, { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
import { EVENT_THEME_LIST, EventTheme, EventThemeId } from "../theme/eventThemes";
import { ProfileSummary, RecentScanSummary, SelfieAsset, SensitivityMode } from "../types";

interface Props {
  theme: EventTheme;
  onSelectTheme: (id: EventThemeId) => void;
  backendUrl: string;
  onChangeBackendUrl: (url: string) => void;
  oauthToken: string;
  onChangeOauthToken: (tok: string) => void;
  googleClientId: string;
  onChangeGoogleClientId: (id: string) => void;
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
  onSubmitScan,
  onOpenRecentJob,
}) => {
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

  useEffect(() => {
    let cancelled = false;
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
            setSelectedProfileId((prev) => prev || list[0].profile_id);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setProfiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [backendUrl]);

  const activeProfile = profiles.find((p) => p.profile_id === selectedProfileId) || null;
  const usingSaved = selfies.length === 0 && !addingNewPerson && activeProfile !== null;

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

  return (
    <View style={styles.root}>
      <EventBackdrop theme={theme} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.inner}>
          <View style={styles.heroWrap}>
            <View style={styles.themeBar}>
              {EVENT_THEME_LIST.map((item) => {
                const active = item.id === theme.id;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => onSelectTheme(item.id)}
                    style={[
                      styles.themePill,
                      active && { backgroundColor: "rgba(255,255,255,0.95)", borderColor: theme.gold },
                    ]}
                  >
                    <Ionicons name={item.icon} size={13} color={active ? item.accent : "#FCE7F3"} />
                    <Text style={[styles.themePillText, active && { color: "#18181B" }]}>{item.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.brandRow}>
              <View style={[styles.brandIcon, { backgroundColor: theme.accent, borderColor: theme.gold }]}>
                <Ionicons name={theme.icon} size={20} color="#FFFFFF" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>MomentMatch</Text>
                <Text style={[styles.tagline, { color: theme.gold }]}>{theme.tagline}</Text>
              </View>
            </View>

            <Text style={styles.subtitle}>
              Find your photos & family moments from any wedding Drive link in seconds — save them before the link expires!
            </Text>
          </View>

          {recentScans.length > 0 && (
            <View style={styles.recentCard}>
              <View style={styles.recentHeader}>
                <Ionicons name="flash" size={16} color={theme.accent} />
                <Text style={[styles.recentTitle, { color: theme.accent }]}>
                  Recent Event Albums (Instant Open)
                </Text>
              </View>
              {recentScans.slice(0, 3).map((item) => (
                <Pressable
                  key={item.job_id}
                  onPress={() => handleReopen(item.job_id)}
                  disabled={openingJobId === item.job_id}
                  style={styles.recentRow}
                >
                  <View style={[styles.recentIconBox, { backgroundColor: theme.accentSoft }]}>
                    <Ionicons name="images" size={16} color={theme.accent} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.recentFolder} numberOfLines={1}>
                      {item.total_photos} Event Photos • {item.indexed_faces} Faces Indexed
                    </Text>
                    <Text style={styles.recentMeta} numberOfLines={1}>
                      ID: {item.folder_id}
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

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>1</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>Paste Event Google Drive Link</Text>
                <Text style={styles.cardSub}>Scans Haldi, Mehndi, Sangeet & Wedding subfolders too</Text>
              </View>
            </View>

            <View style={styles.inputRow}>
              <View style={styles.inputWrap}>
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
                style={[styles.pasteBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}
              >
                <Ionicons name="clipboard-outline" size={16} color={theme.accent} />
                <Text style={[styles.pasteText, { color: theme.accent }]}>Paste</Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>2</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>Who Are We Finding?</Text>
                <Text style={styles.cardSub}>
                  Save selfies for Me, Mom, Partner, or Friends — switch instantly!
                </Text>
              </View>
              {usingSaved && (
                <View style={styles.readyBadge}>
                  <Ionicons name="checkmark-circle" size={14} color="#15803D" />
                  <Text style={styles.readyText}>Saved</Text>
                </View>
              )}
            </View>

            {profiles.length > 0 && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.profileStrip}>
                {profiles.map((p) => {
                  const selected = !addingNewPerson && selectedProfileId === p.profile_id && selfies.length === 0;
                  return (
                    <Pressable
                      key={p.profile_id}
                      onPress={() => {
                        setAddingNewPerson(false);
                        setSelfies([]);
                        setSelectedProfileId(p.profile_id);
                      }}
                      style={[
                        styles.profileChip,
                        selected && { borderColor: theme.accent, backgroundColor: theme.accentSoft },
                      ]}
                    >
                      {p.preview_url ? (
                        <Image
                          source={{ uri: `${p.preview_url}?t=${encodeURIComponent(p.updated_at)}` }}
                          style={styles.chipAvatar}
                        />
                      ) : (
                        <View style={[styles.chipAvatar, styles.chipAvatarFallback]}>
                          <Ionicons name="person" size={15} color={theme.accent} />
                        </View>
                      )}
                      <Text style={[styles.chipName, selected && { color: theme.accent }]} numberOfLines={1}>
                        {p.name}
                      </Text>
                      <Pressable onPress={() => handleDeleteProfile(p.profile_id)} hitSlop={6}>
                        <Ionicons name="close-circle" size={15} color="#A1A1AA" />
                      </Pressable>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => {
                    setAddingNewPerson(true);
                    setSelfies([]);
                  }}
                  style={[
                    styles.addPersonChip,
                    addingNewPerson && { borderColor: theme.accent, backgroundColor: theme.accentSoft },
                  ]}
                >
                  <Ionicons name="person-add-outline" size={15} color={theme.accent} />
                  <Text style={[styles.addPersonText, { color: theme.accent }]}>Add Person</Text>
                </Pressable>
              </ScrollView>
            )}

            {(profiles.length === 0 || addingNewPerson || selfies.length > 0) && (
              <View style={styles.newPersonBox}>
                <TextInput
                  value={personName}
                  onChangeText={setPersonName}
                  placeholder={profiles.length === 0 ? "Name (e.g. Me, Tanya)" : "Person's Name (e.g. Mom, Bestie)"}
                  placeholderTextColor="#A1A1AA"
                  style={styles.nameInput}
                />
                <View style={styles.actionRow}>
                  <Pressable
                    onPress={takeSelfie}
                    style={[styles.pickBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}
                  >
                    <Ionicons name="camera-outline" size={18} color={theme.accent} />
                    <Text style={[styles.pickBtnText, { color: theme.accent }]}>Take Selfie</Text>
                  </Pressable>
                  <Pressable
                    onPress={pickFromGallery}
                    style={[styles.pickBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accentBorder }]}
                  >
                    <Ionicons name="images-outline" size={18} color={theme.accent} />
                    <Text style={[styles.pickBtnText, { color: theme.accent }]}>Choose Photo</Text>
                  </Pressable>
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
                              Save "{personName.trim() || "Person"}" Profile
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

          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <Text style={[styles.stepNum, { backgroundColor: theme.accent }]}>3</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.cardTitle}>Match Strictness</Text>
                <Text style={styles.cardSub}>Adjust anytime in the gallery with zero re-scan delay</Text>
              </View>
            </View>
            <SensitivitySelector value={sensitivity} onChange={setSensitivity} />
          </View>

          <Pressable onPress={() => setShowAdvanced((v) => !v)} style={styles.advToggle}>
            <Ionicons name="settings-outline" size={15} color="#71717A" />
            <Text style={styles.advToggleText}>
              {showAdvanced ? "Hide Server & Private Drive Settings" : "Server & Private Drive Settings"}
            </Text>
            <Ionicons name={showAdvanced ? "chevron-up" : "chevron-down"} size={15} color="#71717A" />
          </Pressable>

          {showAdvanced && (
            <View style={styles.card}>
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
            style={[styles.cta, { backgroundColor: theme.accent, shadowColor: theme.accent }, submitting && styles.ctaDisabled]}
          >
            {submitting ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <>
                <Ionicons name="sparkles" size={20} color="#FFFFFF" />
                <Text style={styles.ctaText}>
                  {usingSaved ? `Find ${activeProfile?.name}'s Photos` : "Find My Photos Now"}
                </Text>
              </>
            )}
          </Pressable>

          <Text style={styles.privacyNote}>
            Face profiles stay locally on your server; event photos stay safely on Google Drive.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  container: { flex: 1 },
  content: { paddingHorizontal: 16, paddingTop: 34, paddingBottom: 42 },
  inner: { width: "100%", maxWidth: 660, alignSelf: "center" },
  heroWrap: { paddingHorizontal: 4, marginBottom: 18 },
  themeBar: { flexDirection: "row", gap: 8, marginBottom: 16 },
  themePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.25)",
    backgroundColor: "rgba(255,255,255,0.12)",
  },
  themePillText: { fontSize: 12, fontWeight: "700", color: "#FFFFFF" },
  brandRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  brandIcon: {
    width: 44,
    height: 44,
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { fontSize: 30, fontWeight: "800", color: "#FFFFFF", letterSpacing: -0.5 },
  tagline: { fontSize: 12.5, fontWeight: "700", marginTop: 2 },
  subtitle: { fontSize: 13.5, lineHeight: 20, color: "rgba(255,255,255,0.88)", marginTop: 10 },
  recentCard: {
    backgroundColor: "rgba(255,255,255,0.96)",
    borderRadius: 18,
    padding: 14,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#EFE9E6",
  },
  recentHeader: { flexDirection: "row", alignItems: "center", gap: 6, marginBottom: 8 },
  recentTitle: { fontSize: 13, fontWeight: "800" },
  recentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: "#FAF7F5",
    marginTop: 6,
  },
  recentIconBox: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  recentFolder: { fontSize: 13.5, fontWeight: "700", color: "#18181B" },
  recentMeta: { fontSize: 11.5, color: "#71717A", marginTop: 2 },
  openPill: { flexDirection: "row", alignItems: "center", gap: 4, paddingVertical: 6, paddingHorizontal: 11, borderRadius: 999, borderWidth: 1 },
  openPillText: { fontSize: 12, fontWeight: "700" },
  card: {
    backgroundColor: "rgba(255,255,255,0.96)",
    borderRadius: 18,
    padding: 16,
    marginBottom: 14,
    borderWidth: 1,
    borderColor: "#EFE9E6",
  },
  cardHeader: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  stepNum: {
    width: 28,
    height: 28,
    borderRadius: 14,
    color: "#FFFFFF",
    textAlign: "center",
    lineHeight: 28,
    fontSize: 13.5,
    fontWeight: "800",
    overflow: "hidden",
  },
  cardTitle: { fontSize: 15.5, fontWeight: "700", color: "#18181B" },
  cardSub: { fontSize: 12, color: "#71717A", marginTop: 2 },
  readyBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: "#DCFCE7",
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
  },
  readyText: { fontSize: 11.5, fontWeight: "700", color: "#15803D" },
  profileStrip: { gap: 8, paddingBottom: 4 },
  profileChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    borderWidth: 1.4,
    borderColor: "#E4E4E7",
    backgroundColor: "#FAF7F5",
    borderRadius: 999,
    paddingVertical: 5,
    paddingLeft: 5,
    paddingRight: 10,
  },
  chipAvatar: { width: 28, height: 28, borderRadius: 14 },
  chipAvatarFallback: { backgroundColor: "#FFF1F5", alignItems: "center", justifyContent: "center" },
  chipName: { fontSize: 13, fontWeight: "700", color: "#18181B", maxWidth: 90 },
  addPersonChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    borderWidth: 1.2,
    borderStyle: "dashed",
    borderColor: "#CBD5E1",
    borderRadius: 999,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  addPersonText: { fontSize: 12.5, fontWeight: "700" },
  newPersonBox: { marginTop: 12 },
  nameInput: {
    borderWidth: 1.2,
    borderColor: "#E4E4E7",
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: "#18181B",
    backgroundColor: "#FAF7F5",
    marginBottom: 10,
  },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  inputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1.2,
    borderColor: "#E4E4E7",
    borderRadius: 12,
    backgroundColor: "#FAF7F5",
    paddingRight: 8,
  },
  input: { flex: 1, paddingHorizontal: 12, paddingVertical: 11, fontSize: 14, color: "#18181B" },
  clearIcon: { padding: 2 },
  pasteBtn: { flexDirection: "row", alignItems: "center", gap: 5, borderWidth: 1, paddingVertical: 11, paddingHorizontal: 13, borderRadius: 12 },
  pasteText: { fontSize: 13, fontWeight: "700" },
  actionRow: { flexDirection: "row", gap: 10 },
  pickBtn: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, borderWidth: 1, borderRadius: 12, paddingVertical: 12 },
  pickBtnText: { fontSize: 13.5, fontWeight: "700" },
  selfieGrid: { flexDirection: "row", gap: 10, marginTop: 12 },
  selfieTile: { width: 82, height: 82, borderRadius: 14, overflow: "hidden", position: "relative", borderWidth: 2 },
  selfieImg: { width: "100%", height: "100%" },
  selfieTag: { position: "absolute", bottom: 4, left: 4, backgroundColor: "rgba(24,24,27,0.72)", paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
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
  advToggle: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 8, marginBottom: 8 },
  advToggleText: { fontSize: 12.5, color: "#71717A", fontWeight: "600" },
  advLabel: { fontSize: 12.5, fontWeight: "700", color: "#3F3F46", marginBottom: 6 },
  advInput: { borderWidth: 1.2, borderColor: "#E4E4E7", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: "#18181B", backgroundColor: "#FAF7F5" },
  cta: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: 16, paddingVertical: 16, marginTop: 4, shadowOpacity: 0.28, shadowRadius: 12, shadowOffset: { width: 0, height: 5 }, elevation: 4 },
  ctaDisabled: { opacity: 0.65 },
  ctaText: { color: "#FFFFFF", fontSize: 16, fontWeight: "800" },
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
  privacyNote: { textAlign: "center", fontSize: 12, color: "#71717A", marginTop: 12, lineHeight: 17 },
});
