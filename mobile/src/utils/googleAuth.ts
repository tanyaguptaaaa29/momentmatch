import { Platform } from "react-native";

const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const GOOGLE_AUTH_AND_DRIVE_SCOPE =
  "https://www.googleapis.com/auth/drive openid email profile";

let gsiLoadPromise: Promise<void> | null = null;

function loadGoogleIdentityScript(): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Google sign-in is only supported in a browser."));
  }
  const w = window as any;
  if (w.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (!gsiLoadPromise) {
    gsiLoadPromise = new Promise<void>((resolve, reject) => {
      const existing = document.querySelector(`script[src="${GIS_SCRIPT_URL}"]`);
      if (existing) {
        existing.addEventListener("load", () => resolve());
        existing.addEventListener("error", () => reject(new Error("Failed to load Google Sign-In script.")));
        return;
      }
      const script = document.createElement("script");
      script.src = GIS_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () => {
        gsiLoadPromise = null;
        reject(new Error("Could not load Google Sign-In. Check internet connection."));
      };
      document.head.appendChild(script);
    });
  }
  return gsiLoadPromise;
}

/** Trigger a 1-click Google OAuth popup on Web and return a Drive access token. */
export async function requestGoogleDriveAccessToken(clientId: string): Promise<string> {
  const cleanId = clientId.trim();
  if (!cleanId) {
    throw new Error(
      "Google OAuth Client ID is not configured yet. Add GOOGLE_OAUTH_CLIENT_ID in backend/.env or Server Settings."
    );
  }
  if (Platform.OS !== "web") {
    throw new Error(
      "1-click Google Sign-In works in the web app (http://localhost:8081), or paste an OAuth token in Settings."
    );
  }

  await loadGoogleIdentityScript();
  const w = window as any;
  if (!w.google?.accounts?.oauth2?.initTokenClient) {
    throw new Error("Google OAuth client failed to initialize.");
  }

  return new Promise<string>((resolve, reject) => {
    const tokenClient = w.google.accounts.oauth2.initTokenClient({
      client_id: cleanId,
      scope: GOOGLE_AUTH_AND_DRIVE_SCOPE,
      callback: (resp: any) => {
        if (resp?.error) {
          reject(new Error(resp.error_description || resp.error || "Google Sign-In was cancelled."));
          return;
        }
        if (!resp?.access_token) {
          reject(new Error("Google did not return an access token."));
          return;
        }
        resolve(resp.access_token as string);
      },
      error_callback: (err: any) => {
        reject(new Error(err?.message || "Google sign-in popup was closed or blocked."));
      },
    });
    tokenClient.requestAccessToken({ prompt: "consent" });
  });
}
