import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
  defaultBackendUrl,
  fetchCurrentUser,
  fetchServerHealth,
  getScanStatus,
  logoutUser,
  setApiAuthToken,
  startScan,
} from "./src/api/client";
import { EventBackdrop } from "./src/components/EventBackdrop";
import { AuthScreen } from "./src/screens/AuthScreen";
import { GalleryScreen } from "./src/screens/GalleryScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ScanProgressScreen } from "./src/screens/ScanProgressScreen";
import { EVENT_THEMES, EventThemeId } from "./src/theme/eventThemes";
import { AuthUser, ScanStatusResponse, SelfieAsset, SensitivityMode } from "./src/types";
import { getStoredAuthToken, setStoredAuthToken } from "./src/utils/storage";

export default function App() {
  const [themeId, setThemeId] = useState<EventThemeId>("wedding");
  const [backendUrl, setBackendUrl] = useState<string>(defaultBackendUrl);
  const [oauthToken, setOauthToken] = useState<string>("");
  const [googleClientId, setGoogleClientId] = useState<string>("");
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [authChecked, setAuthChecked] = useState<boolean>(false);
  const [guestMode, setGuestMode] = useState<boolean>(false);
  const [activeJob, setActiveJob] = useState<ScanStatusResponse | null>(null);
  const [viewingLiveGallery, setViewingLiveGallery] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    fetchServerHealth(backendUrl)
      .then((info) => {
        if (!cancelled && info.google_oauth_client_id && !googleClientId) {
          setGoogleClientId(info.google_oauth_client_id);
        }
      })
      .catch(() => {});

    const stored = getStoredAuthToken();
    if (!stored) {
      setApiAuthToken(null);
      setAuthChecked(true);
      return () => {
        cancelled = true;
      };
    }

    setApiAuthToken(stored);
    fetchCurrentUser(backendUrl)
      .then((user) => {
        if (!cancelled) {
          setAuthUser(user);
          setGuestMode(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStoredAuthToken(null);
          setApiAuthToken(null);
          setAuthUser(null);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setAuthChecked(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [backendUrl]);

  const theme = EVENT_THEMES[themeId];

  const handleAuthSuccess = (payload: {
    token: string;
    user: AuthUser;
    googleAccessToken?: string;
  }) => {
    setStoredAuthToken(payload.token);
    setApiAuthToken(payload.token);
    setAuthUser(payload.user);
    setGuestMode(false);
    if (payload.googleAccessToken) {
      setOauthToken(payload.googleAccessToken);
    }
  };

  const handleLogout = async () => {
    await logoutUser(backendUrl);
    setStoredAuthToken(null);
    setApiAuthToken(null);
    setAuthUser(null);
    setGuestMode(false);
    setActiveJob(null);
    setViewingLiveGallery(false);
  };

  const handleSubmitScan = async (payload: {
    driveUrl: string;
    sensitivity: SensitivityMode;
    useSavedSelfie: boolean;
    profileId?: string;
    profileName?: string;
    selfies: SelfieAsset[];
  }) => {
    const job = await startScan({
      backendUrl,
      driveUrl: payload.driveUrl,
      sensitivity: payload.sensitivity,
      oauthToken,
      useSavedSelfie: payload.useSavedSelfie,
      profileId: payload.profileId,
      profileName: payload.profileName,
      selfies: payload.selfies,
    });
    setViewingLiveGallery(job.status === "completed");
    setActiveJob(job);
  };

  const handleOpenRecentJob = async (jobId: string) => {
    const job = await getScanStatus(backendUrl, jobId);
    setViewingLiveGallery(true);
    setActiveJob(job);
  };

  const handleReset = () => {
    setActiveJob(null);
    setViewingLiveGallery(false);
  };

  const showGallery =
    activeJob !== null && (activeJob.status === "completed" || viewingLiveGallery);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: theme.canopyBg }} edges={["top", "bottom"]}>
        <StatusBar style="light" />
        {!authChecked && (
          <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
            <EventBackdrop theme={theme} />
            <ActivityIndicator size="large" color={theme.gold} />
          </View>
        )}
        {authChecked && !authUser && !guestMode && (
          <AuthScreen
            theme={theme}
            backendUrl={backendUrl}
            onChangeBackendUrl={setBackendUrl}
            googleClientId={googleClientId}
            onAuthSuccess={handleAuthSuccess}
            onContinueAsGuest={() => setGuestMode(true)}
          />
        )}
        {authChecked && (authUser || guestMode) && !activeJob && (
          <HomeScreen
            theme={theme}
            onSelectTheme={setThemeId}
            backendUrl={backendUrl}
            onChangeBackendUrl={setBackendUrl}
            oauthToken={oauthToken}
            onChangeOauthToken={setOauthToken}
            googleClientId={googleClientId}
            onChangeGoogleClientId={setGoogleClientId}
            authUser={authUser}
            onOpenAuth={() => setGuestMode(false)}
            onLogout={handleLogout}
            onSubmitScan={handleSubmitScan}
            onOpenRecentJob={handleOpenRecentJob}
          />
        )}
        {authChecked && (authUser || guestMode) && activeJob && !showGallery && (
          <ScanProgressScreen
            theme={theme}
            backendUrl={backendUrl}
            oauthToken={oauthToken}
            job={activeJob}
            onUpdate={setActiveJob}
            onOpenLiveGallery={() => setViewingLiveGallery(true)}
            onCancel={handleReset}
          />
        )}
        {authChecked && (authUser || guestMode) && activeJob && showGallery && (
          <GalleryScreen
            theme={theme}
            backendUrl={backendUrl}
            oauthToken={oauthToken}
            onChangeOauthToken={setOauthToken}
            googleClientId={googleClientId}
            job={activeJob}
            onUpdateJob={setActiveJob}
            onNewScan={handleReset}
          />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
