import React, { useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { loginUser, loginWithGoogleToken, registerUser } from "../api/client";
import { EventBackdrop } from "../components/EventBackdrop";
import { DISPLAY_SERIF_FONT, EventTheme } from "../theme/eventThemes";
import { AuthUser } from "../types";
import { requestGoogleDriveAccessToken } from "../utils/googleAuth";

interface Props {
  theme: EventTheme;
  backendUrl: string;
  onChangeBackendUrl: (url: string) => void;
  googleClientId: string;
  onAuthSuccess: (payload: { token: string; user: AuthUser; googleAccessToken?: string }) => void;
  onContinueAsGuest: () => void;
}

export const AuthScreen: React.FC<Props> = ({
  theme,
  backendUrl,
  onChangeBackendUrl,
  googleClientId,
  onAuthSuccess,
  onContinueAsGuest,
}) => {
  const { width } = useWindowDimensions();
  const isWide = width >= 860;

  const [mode, setMode] = useState<"login" | "register">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loadingEmail, setLoadingEmail] = useState(false);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showServerBox, setShowServerBox] = useState(false);

  const handleEmailSubmit = async () => {
    setErrorMsg(null);
    if (mode === "register" && !name.trim()) {
      setErrorMsg("Please enter your full name.");
      return;
    }
    if (!email.trim() || !email.includes("@")) {
      setErrorMsg("Please enter a valid email address.");
      return;
    }
    if (password.length < (mode === "register" ? 6 : 1)) {
      setErrorMsg(mode === "register" ? "Password must be at least 6 characters." : "Please enter your password.");
      return;
    }

    setLoadingEmail(true);
    try {
      const resp =
        mode === "register"
          ? await registerUser({ backendUrl, name, email, password })
          : await loginUser({ backendUrl, email, password });
      onAuthSuccess({ token: resp.token, user: resp.user });
    } catch (err: any) {
      setErrorMsg(err?.message || "Could not sign in. Check server connection.");
    } finally {
      setLoadingEmail(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg(null);
    setLoadingGoogle(true);
    try {
      const googleAccessToken = await requestGoogleDriveAccessToken(googleClientId);
      const resp = await loginWithGoogleToken(backendUrl, googleAccessToken);
      onAuthSuccess({ token: resp.token, user: resp.user, googleAccessToken });
    } catch (err: any) {
      setErrorMsg(err?.message || "Google Sign-In failed.");
    } finally {
      setLoadingGoogle(false);
    }
  };

  const busy = loadingEmail || loadingGoogle;

  return (
    <View style={styles.root}>
      <EventBackdrop theme={theme} fullCanopy />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.content, { paddingHorizontal: isWide ? 28 : 16 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.pageMax}>
          {/* Top Brand Bar */}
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

            <Pressable
              onPress={onContinueAsGuest}
              style={({ pressed }) => [styles.guestTopBtn, pressed && { opacity: 0.85 }]}
            >
              <Text style={styles.guestTopText}>Explore as Guest</Text>
              <Ionicons name="arrow-forward" size={14} color="#FDE68A" />
            </Pressable>
          </View>

          {/* Main Split */}
          <View style={[styles.splitRow, isWide && styles.splitRowWide]}>
            <View style={[styles.heroCol, isWide && styles.heroColWide]}>
              <View style={[styles.badge, { borderColor: "rgba(252,211,77,0.5)" }]}>
                <Ionicons name="shield-checkmark" size={13} color={theme.gold} />
                <Text style={[styles.badgeText, { color: theme.gold }]}>
                  PRIVATE FACE VAULT &amp; DRIVE SYNC
                </Text>
              </View>

              <Text style={[styles.heroTitle, { fontSize: isWide ? 36 : 26, lineHeight: isWide ? 43 : 33 }]}>
                Every Shaadi Moment, Privately Saved for You.
              </Text>

              <Text style={styles.heroSub}>
                Sign in once to keep your saved selfies, family face profiles (Me, Sister, Mom), and scanned
                wedding albums synced every time you open MomentMatch.
              </Text>

              <View style={styles.perksBox}>
                {[
                  {
                    icon: "people-circle" as const,
                    title: "Private Face Profiles",
                    desc: "Saved selfies & family faces stay isolated to your account.",
                  },
                  {
                    icon: "logo-google" as const,
                    title: "1-Click Google + Drive Connect",
                    desc: "Sign in with Google & enable Save-to-Drive in one tap.",
                  },
                  {
                    icon: "film-outline" as const,
                    title: "Instant Reels & Recent Albums",
                    desc: "Reopen cached Sangeet & Wedding events with zero wait.",
                  },
                ].map((item) => (
                  <View key={item.title} style={styles.perkCard}>
                    <View style={[styles.perkIcon, { borderColor: "rgba(252,211,77,0.45)" }]}>
                      <Ionicons name={item.icon} size={18} color={theme.gold} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={styles.perkTitle}>{item.title}</Text>
                      <Text style={styles.perkDesc}>{item.desc}</Text>
                    </View>
                  </View>
                ))}
              </View>
            </View>

            {/* Elevated Ivory Auth Card */}
            <View style={[styles.authCard, isWide && styles.authCardWide]}>
              <View style={[styles.cardTopAccent, { backgroundColor: theme.gold }]} />

              <View style={styles.tabBar}>
                <Pressable
                  onPress={() => {
                    setMode("login");
                    setErrorMsg(null);
                  }}
                  style={[styles.tabBtn, mode === "login" && { backgroundColor: theme.accent }]}
                >
                  <Text style={[styles.tabText, mode === "login" && styles.tabTextActive]}>
                    Sign In
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    setMode("register");
                    setErrorMsg(null);
                  }}
                  style={[styles.tabBtn, mode === "register" && { backgroundColor: theme.accent }]}
                >
                  <Text style={[styles.tabText, mode === "register" && styles.tabTextActive]}>
                    Create Account
                  </Text>
                </Pressable>
              </View>

              <Text style={styles.cardHeading}>
                {mode === "login" ? "Welcome Back" : "Create Free Account"}
              </Text>
              <Text style={styles.cardSub}>
                {mode === "login"
                  ? "Sign in to access your saved selfies and wedding albums."
                  : "Join in seconds — keep your family face profiles synced."}
              </Text>

              {/* 1-click Google Sign-In */}
              <Pressable
                onPress={handleGoogleSignIn}
                disabled={busy}
                style={({ pressed }) => [
                  styles.googleBtn,
                  pressed && { opacity: 0.88 },
                  busy && { opacity: 0.65 },
                ]}
              >
                {loadingGoogle ? (
                  <ActivityIndicator color="#18181B" />
                ) : (
                  <>
                    <Ionicons name="logo-google" size={18} color="#DB4437" />
                    <Text style={styles.googleBtnText}>Continue with Google</Text>
                  </>
                )}
              </Pressable>

              {Platform.OS === "web" && !googleClientId && (
                <Text style={styles.googleHint}>
                  Add GOOGLE_OAUTH_CLIENT_ID in backend/.env to enable Google popup login.
                </Text>
              )}

              <View style={styles.dividerRow}>
                <View style={styles.dividerLine} />
                <Text style={styles.dividerText}>OR WITH EMAIL</Text>
                <View style={styles.dividerLine} />
              </View>

              {mode === "register" && (
                <View style={styles.fieldGroup}>
                  <Text style={styles.fieldLabel}>Full Name</Text>
                  <TextInput
                    style={styles.input}
                    placeholder="e.g. Tanya Gupta"
                    placeholderTextColor="#9CA3AF"
                    value={name}
                    onChangeText={setName}
                    autoCapitalize="words"
                  />
                </View>
              )}

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Email Address</Text>
                <TextInput
                  style={styles.input}
                  placeholder="you@example.com"
                  placeholderTextColor="#9CA3AF"
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.fieldLabel}>Password</Text>
                <View style={styles.pwWrap}>
                  <TextInput
                    style={styles.pwInput}
                    placeholder={mode === "register" ? "Minimum 6 characters" : "Enter your password"}
                    placeholderTextColor="#9CA3AF"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry={!showPassword}
                    onSubmitEditing={handleEmailSubmit}
                  />
                  <Pressable onPress={() => setShowPassword((v) => !v)} hitSlop={8}>
                    <Ionicons name={showPassword ? "eye-off" : "eye"} size={18} color="#6B7280" />
                  </Pressable>
                </View>
              </View>

              {errorMsg && (
                <View style={styles.errBox}>
                  <Ionicons name="alert-circle" size={16} color="#B91C1C" />
                  <Text style={styles.errText}>{errorMsg}</Text>
                </View>
              )}

              <Pressable
                onPress={handleEmailSubmit}
                disabled={busy}
                style={({ pressed }) => [
                  styles.submitBtn,
                  { backgroundColor: theme.accent },
                  pressed && { opacity: 0.9 },
                  busy && { opacity: 0.7 },
                ]}
              >
                {loadingEmail ? (
                  <ActivityIndicator color="#FFFFFF" />
                ) : (
                  <Text style={styles.submitBtnText}>
                    {mode === "login" ? "Sign In to MomentMatch" : "Create Account & Continue"}
                  </Text>
                )}
              </Pressable>

              <View style={styles.footerActions}>
                <Pressable onPress={onContinueAsGuest}>
                  <Text style={[styles.guestLink, { color: theme.accent }]}>
                    Continue as Guest →
                  </Text>
                </Pressable>
                <Pressable onPress={() => setShowServerBox((v) => !v)}>
                  <Text style={styles.serverToggle}>
                    {showServerBox ? "Hide Server URL" : "Server Settings"}
                  </Text>
                </Pressable>
              </View>

              {showServerBox && (
                <View style={styles.serverBox}>
                  <Text style={styles.fieldLabel}>Backend API URL</Text>
                  <TextInput
                    style={styles.input}
                    value={backendUrl}
                    onChangeText={onChangeBackendUrl}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder="http://localhost:8000"
                    placeholderTextColor="#9CA3AF"
                  />
                </View>
              )}
            </View>
          </View>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  content: { flexGrow: 1, paddingTop: 18, paddingBottom: 48, justifyContent: "center" },
  pageMax: { width: "100%", maxWidth: 1020, alignSelf: "center" },
  topNav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 28,
    gap: 12,
    flexWrap: "wrap",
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
  brandTitle: {
    fontSize: 22,
    fontWeight: "800",
    color: "#FFFFFF",
    fontFamily: DISPLAY_SERIF_FONT,
  },
  brandTag: { fontSize: 10, fontWeight: "800", letterSpacing: 1.1 },
  guestTopBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.14)",
    borderWidth: 1,
    borderColor: "rgba(252,211,77,0.45)",
  },
  guestTopText: { fontSize: 12, fontWeight: "700", color: "#FDE68A" },
  splitRow: { gap: 24, width: "100%" },
  splitRowWide: { flexDirection: "row", alignItems: "center", gap: 36 },
  heroCol: { gap: 14, minWidth: 0, flexShrink: 1 },
  heroColWide: { flex: 1.05 },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.1)",
  },
  badgeText: { fontSize: 10, fontWeight: "800", letterSpacing: 0.9 },
  heroTitle: {
    fontWeight: "800",
    color: "#FFFFFF",
    fontFamily: DISPLAY_SERIF_FONT,
  },
  heroSub: { fontSize: 15, lineHeight: 22, color: "#FCE7F3" },
  perksBox: { marginTop: 6, gap: 10 },
  perkCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 16,
    backgroundColor: "rgba(255,255,255,0.09)",
    borderWidth: 1,
    borderColor: "rgba(252,211,77,0.24)",
  },
  perkIcon: {
    width: 38,
    height: 38,
    borderRadius: 11,
    borderWidth: 1,
    backgroundColor: "rgba(255,255,255,0.1)",
    alignItems: "center",
    justifyContent: "center",
  },
  perkTitle: { fontSize: 14, fontWeight: "800", color: "#FFFFFF" },
  perkDesc: { fontSize: 12, lineHeight: 17, color: "#FDE7F0", marginTop: 2 },
  authCard: {
    width: "100%",
    backgroundColor: "#FFFDF9",
    borderRadius: 24,
    padding: 22,
    borderWidth: 1.5,
    borderColor: "#F3E4DF",
    shadowColor: "#14040C",
    shadowOpacity: 0.32,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 8,
    overflow: "hidden",
    minWidth: 0,
    flexShrink: 1,
  },
  authCardWide: { flex: 0.95, maxWidth: 440 },
  cardTopAccent: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    height: 4,
  },
  tabBar: {
    flexDirection: "row",
    backgroundColor: "#F5EBE7",
    borderRadius: 14,
    padding: 4,
    marginTop: 4,
    marginBottom: 16,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 10,
    alignItems: "center",
  },
  tabText: { fontSize: 13, fontWeight: "700", color: "#6B5661" },
  tabTextActive: { color: "#FFFFFF" },
  cardHeading: {
    fontSize: 22,
    fontWeight: "800",
    color: "#1F1218",
    fontFamily: DISPLAY_SERIF_FONT,
  },
  cardSub: { fontSize: 13, color: "#6B5661", marginTop: 4, marginBottom: 16 },
  googleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    backgroundColor: "#FFFFFF",
    borderWidth: 1.5,
    borderColor: "#E5D5CF",
    borderRadius: 14,
    paddingVertical: 13,
  },
  googleBtnText: { fontSize: 14, fontWeight: "800", color: "#1F1218" },
  googleHint: { fontSize: 11, color: "#9CA3AF", textAlign: "center", marginTop: 6 },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 15,
  },
  dividerLine: { flex: 1, height: 1, backgroundColor: "#E7DBD6" },
  dividerText: { fontSize: 10, fontWeight: "800", color: "#9CA3AF", letterSpacing: 1 },
  fieldGroup: { marginBottom: 12 },
  fieldLabel: { fontSize: 12, fontWeight: "700", color: "#4A343E", marginBottom: 6 },
  input: {
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#DFCFC9",
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 11,
    fontSize: 14,
    color: "#1F1218",
  },
  pwWrap: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#FFFFFF",
    borderWidth: 1,
    borderColor: "#DFCFC9",
    borderRadius: 12,
    paddingHorizontal: 14,
    gap: 8,
  },
  pwInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 11,
    fontSize: 14,
    color: "#1F1218",
  },
  errBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    backgroundColor: "#FEF2F2",
    borderWidth: 1,
    borderColor: "#FECACA",
    borderRadius: 12,
    padding: 10,
    marginBottom: 12,
  },
  errText: { flex: 1, fontSize: 12, fontWeight: "600", color: "#B91C1C" },
  submitBtn: {
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: "center",
    marginTop: 4,
  },
  submitBtnText: { fontSize: 15, fontWeight: "800", color: "#FFFFFF" },
  footerActions: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginTop: 14,
    gap: 8,
    flexWrap: "wrap",
  },
  guestLink: { fontSize: 13, fontWeight: "800" },
  serverToggle: { fontSize: 12, fontWeight: "600", color: "#6B5661" },
  serverBox: { marginTop: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: "#EFE2DD" },
});
