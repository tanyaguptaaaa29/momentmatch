import React, { useEffect, useState } from "react";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { defaultBackendUrl, fetchServerHealth, getScanStatus, startScan } from "./src/api/client";
import { GalleryScreen } from "./src/screens/GalleryScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ScanProgressScreen } from "./src/screens/ScanProgressScreen";
import { EVENT_THEMES, EventThemeId } from "./src/theme/eventThemes";
import { ScanStatusResponse, SelfieAsset, SensitivityMode } from "./src/types";

export default function App() {
  const [themeId, setThemeId] = useState<EventThemeId>("wedding");
  const [backendUrl, setBackendUrl] = useState<string>(defaultBackendUrl);
  const [oauthToken, setOauthToken] = useState<string>("");
  const [googleClientId, setGoogleClientId] = useState<string>("");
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
    return () => {
      cancelled = true;
    };
  }, [backendUrl]);

  const theme = EVENT_THEMES[themeId];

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
        {!activeJob && (
          <HomeScreen
            theme={theme}
            onSelectTheme={setThemeId}
            backendUrl={backendUrl}
            onChangeBackendUrl={setBackendUrl}
            oauthToken={oauthToken}
            onChangeOauthToken={setOauthToken}
            googleClientId={googleClientId}
            onChangeGoogleClientId={setGoogleClientId}
            onSubmitScan={handleSubmitScan}
            onOpenRecentJob={handleOpenRecentJob}
          />
        )}
        {activeJob && !showGallery && (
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
        {activeJob && showGallery && (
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
